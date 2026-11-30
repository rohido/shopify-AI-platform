import type { INestApplicationContext } from '@nestjs/common';
import type { IssueStatus } from '@qa/core';
import { defineRule, type Rule, runRules } from '@qa/engine';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IssueRecorder } from '../src/modules/rule-engine/issue-recorder.service.js';
import { createTestApp, createTestWorker, resetState, type TestApp } from './helpers/test-app.js';
import { createProject, registerUser } from './helpers/users.js';

/** Pages the synthetic crawl "saw", and which of them are broken. */
interface FakeCrawl {
  checked: string[];
  broken: string[];
}

const brokenPageRule: Rule<FakeCrawl> = defineRule<FakeCrawl>({
  id: 'seo.test.broken_page',
  module: 'SEO',
  category: 'SEO',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'PAGE',
  title: 'Broken page',
  description: 'A synthetic rule for lifecycle tests.',
  recommendation: 'Fix the page.',
  evaluate: (crawl) => ({
    applicable: crawl.checked.length,
    checked: crawl.checked,
    findings: crawl.broken.map((url) => ({
      entityKey: url,
      pageUrl: url,
      evidence: [{ kind: 'url' as const, label: 'Page', url }],
    })),
  }),
});

/** The same rule failing at runtime (e.g. a bug in a new release). */
const crashingBrokenPageRule: Rule<FakeCrawl> = defineRule<FakeCrawl>({
  ...brokenPageRule,
  evaluate: () => {
    throw new Error('boom');
  },
});

describe('issue lifecycle across runs', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let recorder: IssueRecorder;
  let organizationId: string;
  let projectId: string;

  beforeAll(async () => {
    t = await createTestApp();
    worker = await createTestWorker();
    recorder = worker.get(IssueRecorder);
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    const user = await registerUser(t.http);
    organizationId = user.orgId;
    projectId = (await createProject(user)).id;
  });

  async function simulateRun(
    crawl: FakeCrawl,
    options: { crawlComplete?: boolean; rules?: Rule<FakeCrawl>[] } = {},
  ) {
    const run = await t.prisma.testRun.create({
      data: { organizationId, projectId, modules: ['SEO'], configuration: {}, status: 'RUNNING' },
    });
    const rules = options.rules ?? [brokenPageRule];
    const result = runRules(rules, crawl);
    const ctx = {
      organizationId,
      projectId,
      testRunId: run.id,
      module: 'SEO' as const,
      ruleIds: rules.map((rule) => rule.id),
      complete: options.crawlComplete ?? false,
    };
    const outcome = await recorder.record(ctx, result);
    return {
      runId: run.id,
      outcome,
      replay: () => recorder.record(ctx, result),
    };
  }

  async function statuses(): Promise<Record<string, IssueStatus>> {
    const issues = await t.prisma.issue.findMany({
      where: { projectId },
      select: { entityKey: true, status: true },
    });
    return Object.fromEntries(issues.map((issue) => [issue.entityKey, issue.status]));
  }

  it('opens, verifies, reopens and respects ignore across three runs', async () => {
    const run1 = await simulateRun({
      checked: ['/a', '/b', '/c', '/d'],
      broken: ['/a', '/b', '/c'],
    });
    expect(run1.outcome).toEqual({ created: 3, redetected: 0, reopened: 0, resolved: 0 });

    // The user works on the issues between runs.
    const ignored = await t.prisma.issue.findFirstOrThrow({
      where: { projectId, entityKey: '/c' },
    });
    await t.prisma.issue.update({ where: { id: ignored.id }, data: { status: 'IGNORED' } });

    // Run 2: /b fixed (re-checked, not flagged); /a still broken; /c broken but ignored.
    const run2 = await simulateRun({ checked: ['/a', '/b', '/c', '/d'], broken: ['/a', '/c'] });
    expect(run2.outcome).toEqual({ created: 0, redetected: 2, reopened: 0, resolved: 1 });
    expect(await statuses()).toEqual({ '/a': 'OPEN', '/b': 'VERIFIED', '/c': 'IGNORED' });

    // Run 3: /b regresses → REOPENED; /a fixed.
    const run3 = await simulateRun({ checked: ['/a', '/b', '/c', '/d'], broken: ['/b', '/c'] });
    expect(run3.outcome).toEqual({ created: 0, redetected: 2, reopened: 1, resolved: 1 });
    expect(await statuses()).toEqual({ '/a': 'VERIFIED', '/b': 'REOPENED', '/c': 'IGNORED' });

    const b = await t.prisma.issue.findFirstOrThrow({
      where: { projectId, entityKey: '/b' },
      include: { history: { orderBy: { createdAt: 'asc' } }, occurrences: true },
    });
    expect(b.occurrenceCount).toBe(2);
    expect(b.occurrences.map((o) => o.testRunId).sort()).toEqual([run1.runId, run3.runId].sort());
    expect(b.history.map((h) => [h.fromStatus, h.toStatus, h.reason])).toEqual([
      [null, 'OPEN', 'DETECTED'],
      ['OPEN', 'VERIFIED', 'AUTO_RESOLVED'],
      ['VERIFIED', 'REOPENED', 'AUTO_REOPENED'],
    ]);
  });

  it('never verifies an issue whose entity was not re-checked in a partial crawl', async () => {
    await simulateRun({ checked: ['/a', '/b'], broken: ['/a'] });
    // /a wasn't crawled this time (page cap): absence proves nothing.
    const partial = await simulateRun({ checked: ['/b'], broken: [] });
    expect(partial.outcome.resolved).toBe(0);
    expect(await statuses()).toEqual({ '/a': 'OPEN' });
    // A complete crawl that no longer finds the page at all closes it.
    const complete = await simulateRun({ checked: ['/b'], broken: [] }, { crawlComplete: true });
    expect(complete.outcome.resolved).toBe(1);
  });

  it('keeps issues of a rule that errored, and is idempotent when a run is re-recorded', async () => {
    const run1 = await simulateRun({ checked: ['/a'], broken: ['/a'] });
    const errored = await simulateRun(
      { checked: ['/a'], broken: [] },
      { rules: [crashingBrokenPageRule], crawlComplete: true },
    );
    expect(errored.outcome.resolved).toBe(0);
    expect(await statuses()).toEqual({ '/a': 'OPEN' });

    const again = await run1.replay();
    expect(again).toEqual({ created: 0, redetected: 0, reopened: 0, resolved: 0 });
    const issue = await t.prisma.issue.findFirstOrThrow({
      where: { projectId },
      include: { occurrences: true, history: true },
    });
    expect(issue.occurrenceCount).toBe(1);
    expect(issue.occurrences).toHaveLength(1);
    expect(issue.history).toHaveLength(1);
    expect(await t.prisma.ruleExecution.count({ where: { testRunId: run1.runId } })).toBe(1);
    expect(await t.prisma.moduleSummary.count({ where: { testRunId: run1.runId } })).toBe(1);
  });
});
