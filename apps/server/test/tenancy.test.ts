import type { ApiErrorBody, ProjectDto } from '@qa/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, type TestApp } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

/**
 * Cross-tenant isolation (PRD §18.1): a user must never read or change another organization's
 * resources — not with their own org header, and not by sending the victim's org id.
 */
describe('tenant isolation', () => {
  let t: TestApp;
  let alice: TestUser;
  let bob: TestUser;
  let aliceProject: ProjectDto;
  let aliceRunId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    alice = await registerUser(t.http, 'Alice');
    bob = await registerUser(t.http, 'Bob');
    aliceProject = await createProject(alice, 'https://alice-store.com');
    const run = await alice.agent
      .post(`${API}/projects/${aliceProject.id}/test-runs`)
      .set('x-organization-id', alice.orgId)
      .send({ modules: ['SEO'] })
      .expect(202);
    aliceRunId = run.body.id;
  });

  it("hides another organization's project behind 404 when using your own org", async () => {
    const asBob = (path: string) =>
      bob.agent.get(`${API}${path}`).set('x-organization-id', bob.orgId);
    await asBob(`/projects/${aliceProject.id}`).expect(404);
    await asBob(`/projects/${aliceProject.id}/overview`).expect(404);
    await asBob(`/projects/${aliceProject.id}/test-runs`)
      .expect(200)
      .expect(({ body }) => {
        expect(body.items).toHaveLength(0);
      });
    await asBob(`/test-runs/${aliceRunId}`).expect(404);
    await asBob(`/test-runs/${aliceRunId}/progress`).expect(404);
    const list = await asBob('/projects').expect(200);
    expect(list.body).toHaveLength(0);
  });

  it("forbids using another organization's id", async () => {
    const response = await bob.agent
      .get(`${API}/projects`)
      .set('x-organization-id', alice.orgId)
      .expect(403);
    expect((response.body as ApiErrorBody).errorCode).toBe('NOT_A_MEMBER');
    await bob.agent.get(`${API}/organizations/${alice.orgId}/members`).expect(403);
  });

  it("can't modify another organization's resources", async () => {
    const withBobOrg = { 'x-organization-id': bob.orgId };
    await bob.agent
      .patch(`${API}/projects/${aliceProject.id}`)
      .set(withBobOrg)
      .send({ name: 'pwned' })
      .expect(404);
    await bob.agent.delete(`${API}/projects/${aliceProject.id}`).set(withBobOrg).expect(404);
    await bob.agent
      .post(`${API}/projects/${aliceProject.id}/test-runs`)
      .set(withBobOrg)
      .send({ modules: ['SEO'] })
      .expect(404);
    await bob.agent.post(`${API}/test-runs/${aliceRunId}/cancel`).set(withBobOrg).expect(404);
    const project = await t.prisma.project.findUniqueOrThrow({ where: { id: aliceProject.id } });
    expect(project.name).toBe('Store');
    expect(project.deletedAt).toBeNull();
  });

  it('requires an organization context for tenant routes', async () => {
    const response = await alice.agent.get(`${API}/projects`).expect(400);
    expect((response.body as ApiErrorBody).errorCode).toBe('ORGANIZATION_REQUIRED');
  });
});
