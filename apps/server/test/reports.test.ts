import type { INestApplicationContext } from '@nestjs/common';
import type { CreatedShareLinkDto, ReportDto, ShareLinkDto } from '@qa/core';
import { defineRule, type Rule, runRules } from '@qa/engine';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IssueRecorder } from '../src/modules/rule-engine/issue-recorder.service.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const EVIL = '<img src=x onerror="alert(1)">';

/** N pages, each failing three checks — an audit the size of a 200-page store. */
const rules: Rule<{ pages: number }>[] = ['title', 'description', 'canonical'].map((area, index) =>
  defineRule<{ pages: number }>({
    id: `seo.test.${area}`,
    module: 'SEO',
    category: 'SEO',
    severity: (['HIGH', 'MEDIUM', 'LOW'] as const)[index] ?? 'LOW',
    findingType: 'DEFECT',
    scope: 'PAGE',
    title: `Broken ${area}`,
    description: `Synthetic ${area} check.`,
    recommendation: `Fix the ${area}.`,
    evaluate: ({ pages }) => ({
      applicable: pages,
      findings: Array.from({ length: pages }, (_, i) => ({
        entityKey: `https://demo-store.com/p/${i}`,
        pageUrl: `https://demo-store.com/p/${i}`,
        detail: i === 0 ? EVIL : `page ${i}`,
        evidence: [],
      })),
    }),
  }),
);

describe('reports and share links (P6-02, P6-03, P6-06)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let runId: string;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    t = await createTestApp();
    worker = await createTestWorker();
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    const project = await createProject(owner);
    const run = await t.prisma.testRun.create({
      data: {
        organizationId: owner.orgId,
        projectId: project.id,
        modules: ['SEO'],
        configuration: {},
        status: 'COMPLETED',
        completedAt: new Date(),
      },
    });
    runId = run.id;
    await worker.get(IssueRecorder).record(
      {
        organizationId: owner.orgId,
        projectId: project.id,
        testRunId: run.id,
        module: 'SEO',
        ruleIds: rules.map((rule) => rule.id),
        complete: false,
      },
      runRules(rules, { pages: 200 }),
    );
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
  });

  async function generate(scope: string): Promise<ReportDto> {
    const created = (
      await owner.agent
        .post(`${API}/test-runs/${runId}/reports`)
        .set(org())
        .send({ scope })
        .expect(201)
    ).body as ReportDto;
    return waitFor(
      async () => {
        const list = (
          await owner.agent.get(`${API}/test-runs/${runId}/reports`).set(org()).expect(200)
        ).body as ReportDto[];
        const report = list.find((item) => item.id === created.id);
        if (report?.status === 'FAILED') {
          throw new Error(`Report failed: ${report.error}`);
        }
        return report?.status === 'COMPLETED' ? report : undefined;
      },
      { timeoutMs: 60_000 },
    );
  }

  it('prints executive and module reports of a 200-page audit to PDF within a minute', async () => {
    const started = Date.now();
    const report = await generate('SEO');
    expect(Date.now() - started).toBeLessThan(60_000);
    const pdf = await owner.agent
      .get(`${API}/reports/${report.id}/download`)
      .set(org())
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toMatch(
      /attachment; filename=".*-seo-report-\d{4}-\d{2}-\d{2}\.pdf"/,
    );
    const body = pdf.body as Buffer;
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    expect((body.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBeGreaterThan(1);
    expect((await generate('EXECUTIVE')).sizeBytes).toBeGreaterThan(1000);
  });

  it('previews the report as script-free HTML with every value escaped', async () => {
    const preview = await owner.agent
      .get(`${API}/test-runs/${runId}/report/preview?scope=SEO&organizationId=${owner.orgId}`)
      .expect(200);
    expect(preview.headers['content-type']).toContain('text/html');
    expect(preview.headers['content-security-policy']).toContain("default-src 'none'");
    expect(preview.headers['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(preview.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(preview.text).not.toContain(EVIL);
    expect(preview.text).toContain('Broken title');
    expect(preview.text).toContain('… and 175 more');
  });

  it('shares a read-only report through an expiring, revocable link', async () => {
    const created = (
      await owner.agent
        .post(`${API}/test-runs/${runId}/share-links`)
        .set(org())
        .send({ expiresInDays: 7 })
        .expect(201)
    ).body as CreatedShareLinkDto;
    const path = new URL(created.url).pathname;
    expect(path).toMatch(/^\/api\/v1\/share\/[A-Za-z0-9_-]{43}$/);

    const anonymous = request(t.http);
    const shared = await anonymous.get(path).expect(200);
    expect(shared.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(shared.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(shared.text).toContain('Store quality report');
    const links = (
      await owner.agent.get(`${API}/test-runs/${runId}/share-links`).set(org()).expect(200)
    ).body as ShareLinkDto[];
    expect(links[0]).toMatchObject({ active: true, viewCount: 1 });
    expect(JSON.stringify(links)).not.toContain(path.split('/').at(-1));

    await owner.agent.delete(`${API}/share-links/${created.id}`).set(org()).expect(204);
    expect((await anonymous.get(path).expect(404)).text).toContain('no longer available');

    const expiring = (
      await owner.agent
        .post(`${API}/test-runs/${runId}/share-links`)
        .set(org())
        .send({})
        .expect(201)
    ).body as CreatedShareLinkDto;
    await t.prisma.shareLink.update({
      where: { id: expiring.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await anonymous.get(new URL(expiring.url).pathname).expect(404);
    await anonymous.get(`${API}/share/${'A'.repeat(43)}`).expect(404);
    await anonymous.get(`${API}/share/not-a-token`).expect(400);
  });

  it('lets viewers read reports but not create them; other organizations see nothing', async () => {
    const viewer = await registerUser(t.http, 'Viewer');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: viewer.email, role: 'VIEWER' })
      .expect(201);
    await viewer.agent.get(`${API}/test-runs/${runId}/reports`).set(org()).expect(200);
    await viewer.agent.post(`${API}/test-runs/${runId}/reports`).set(org()).send({}).expect(403);
    await viewer.agent
      .post(`${API}/test-runs/${runId}/share-links`)
      .set(org())
      .send({})
      .expect(403);
    const stranger = await registerUser(t.http, 'Stranger');
    await stranger.agent
      .get(`${API}/test-runs/${runId}/report/preview`)
      .set({ 'x-organization-id': stranger.orgId })
      .expect(404);
  });
});
