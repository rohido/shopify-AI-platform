import type {
  BulkUpdateResultDto,
  IssueCommentDto,
  IssueDetailDto,
  IssueDto,
  Paginated,
} from '@qa/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, type TestApp } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

describe('issues API', () => {
  let t: TestApp;
  let owner: TestUser;
  let other: TestUser;
  let runId: string;
  let issueIds: string[];
  const asOwner = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    other = await registerUser(t.http, 'Other');
    const project = await createProject(owner);
    const run = await t.prisma.testRun.create({
      data: {
        organizationId: owner.orgId,
        projectId: project.id,
        modules: ['SEO'],
        configuration: {},
        status: 'COMPLETED',
      },
    });
    runId = run.id;
    issueIds = [];
    for (const [index, severity] of (['HIGH', 'MEDIUM', 'LOW'] as const).entries()) {
      const issue = await t.prisma.issue.create({
        data: {
          organizationId: owner.orgId,
          projectId: project.id,
          fingerprint: `fp-${index}`,
          ruleId: 'seo.title.missing',
          module: 'SEO',
          category: 'SEO',
          severity,
          findingType: 'DEFECT',
          title: `Issue ${index}`,
          description: 'Why it matters',
          recommendation: 'What to do',
          entityType: 'PAGE',
          entityKey: `https://shop.example.com/p/${index}`,
          pageUrl: `https://shop.example.com/p/${index}`,
          firstSeenRunId: run.id,
          lastSeenRunId: run.id,
          occurrences: {
            create: {
              testRunId: run.id,
              severity,
              evidence: [{ kind: 'text', label: 'Title', value: '' }],
            },
          },
        },
      });
      issueIds.push(issue.id);
    }
  });

  async function addOther(role: 'VIEWER' | 'MEMBER') {
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: other.email, role })
      .expect(201);
  }

  it('changes status with history and resolution timestamps', async () => {
    const [id] = issueIds;
    const updated = (
      await owner.agent
        .patch(`${API}/issues/${id}`)
        .set(asOwner())
        .send({ status: 'FIXED' })
        .expect(200)
    ).body as IssueDto;
    expect(updated.status).toBe('FIXED');
    expect(updated.resolvedAt).not.toBeNull();

    const reopened = (
      await owner.agent
        .patch(`${API}/issues/${id}`)
        .set(asOwner())
        .send({ status: 'IN_PROGRESS' })
        .expect(200)
    ).body as IssueDto;
    expect(reopened.resolvedAt).toBeNull();

    const detail = (await owner.agent.get(`${API}/issues/${id}`).set(asOwner()).expect(200))
      .body as IssueDetailDto;
    expect(
      detail.history.map((h) => [h.fromStatus, h.toStatus, h.reason, h.changedBy?.id]),
    ).toEqual([
      ['OPEN', 'FIXED', 'USER', owner.me.user.id],
      ['FIXED', 'IN_PROGRESS', 'USER', owner.me.user.id],
    ]);
    expect(detail.occurrences[0]).toMatchObject({
      testRunId: runId,
      evidence: [{ kind: 'text', label: 'Title' }],
    });
  });

  it('assigns only organization members', async () => {
    const [id] = issueIds;
    const assigned = (
      await owner.agent
        .patch(`${API}/issues/${id}`)
        .set(asOwner())
        .send({ assigneeId: owner.me.user.id })
        .expect(200)
    ).body as IssueDto;
    expect(assigned.assignee?.id).toBe(owner.me.user.id);
    const rejected = await owner.agent
      .patch(`${API}/issues/${id}`)
      .set(asOwner())
      .send({ assigneeId: other.me.user.id })
      .expect(400);
    expect(rejected.body.errorCode).toBe('VALIDATION_FAILED');
    const cleared = (
      await owner.agent
        .patch(`${API}/issues/${id}`)
        .set(asOwner())
        .send({ assigneeId: null })
        .expect(200)
    ).body as IssueDto;
    expect(cleared.assignee).toBeNull();
    await owner.agent.patch(`${API}/issues/${id}`).set(asOwner()).send({}).expect(400);
  });

  it('adds comments and bulk-updates statuses', async () => {
    const comment = (
      await owner.agent
        .post(`${API}/issues/${issueIds[0]}/comments`)
        .set(asOwner())
        .send({ body: '  Looking into it ' })
        .expect(201)
    ).body as IssueCommentDto;
    expect(comment).toMatchObject({ body: 'Looking into it', author: { id: owner.me.user.id } });
    await owner.agent
      .post(`${API}/issues/${issueIds[0]}/comments`)
      .set(asOwner())
      .send({ body: '   ' })
      .expect(400);

    await owner.agent
      .patch(`${API}/issues/${issueIds[0]}`)
      .set(asOwner())
      .send({ status: 'IGNORED' })
      .expect(200);
    const bulk = (
      await owner.agent
        .post(`${API}/issues/bulk-status`)
        .set(asOwner())
        .send({ ids: issueIds, status: 'IGNORED' })
        .expect(200)
    ).body as BulkUpdateResultDto;
    expect(bulk.updated).toBe(2);
    const ignored = (
      await owner.agent.get(`${API}/issues?status=IGNORED`).set(asOwner()).expect(200)
    ).body as Paginated<IssueDto>;
    expect(ignored.total).toBe(3);
    const active = (await owner.agent.get(`${API}/issues?status=ACTIVE`).set(asOwner()).expect(200))
      .body as Paginated<IssueDto>;
    expect(active.total).toBe(0);
  });

  it('lets viewers read but not change issues', async () => {
    await addOther('VIEWER');
    const headers = { 'x-organization-id': owner.orgId };
    const list = (await other.agent.get(`${API}/issues`).set(headers).expect(200))
      .body as Paginated<IssueDto>;
    expect(list.total).toBe(3);
    await other.agent.get(`${API}/issues/${issueIds[0]}`).set(headers).expect(200);
    await other.agent
      .patch(`${API}/issues/${issueIds[0]}`)
      .set(headers)
      .send({ status: 'FIXED' })
      .expect(403);
    await other.agent
      .post(`${API}/issues/${issueIds[0]}/comments`)
      .set(headers)
      .send({ body: 'hi' })
      .expect(403);
    await other.agent
      .post(`${API}/issues/bulk-status`)
      .set(headers)
      .send({ ids: issueIds, status: 'FIXED' })
      .expect(403);
  });

  it('hides other tenants’ issues and results (404, never 403)', async () => {
    const headers = { 'x-organization-id': other.orgId };
    await other.agent.get(`${API}/issues/${issueIds[0]}`).set(headers).expect(404);
    await other.agent
      .patch(`${API}/issues/${issueIds[0]}`)
      .set(headers)
      .send({ status: 'FIXED' })
      .expect(404);
    await other.agent
      .post(`${API}/issues/${issueIds[0]}/comments`)
      .set(headers)
      .send({ body: 'x' })
      .expect(404);
    const bulk = (
      await other.agent
        .post(`${API}/issues/bulk-status`)
        .set(headers)
        .send({ ids: issueIds, status: 'FIXED' })
        .expect(200)
    ).body as BulkUpdateResultDto;
    expect(bulk.updated).toBe(0);
    const list = (await other.agent.get(`${API}/issues`).set(headers).expect(200))
      .body as Paginated<IssueDto>;
    expect(list.total).toBe(0);
    await other.agent.get(`${API}/test-runs/${runId}/results`).set(headers).expect(404);
    await other.agent.get(`${API}/test-runs/${runId}/results/SEO`).set(headers).expect(404);
    await owner.agent.get(`${API}/test-runs/${runId}/results/NOPE`).set(asOwner()).expect(400);
  });
});
