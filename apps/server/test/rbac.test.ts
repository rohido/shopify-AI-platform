import type { ApiErrorBody, MemberDto } from '@qa/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, type TestApp } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

describe('roles and membership', () => {
  let t: TestApp;
  let owner: TestUser;
  let other: TestUser;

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
  });

  async function addMember(role: string): Promise<MemberDto> {
    const response = await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: other.email, role })
      .expect(201);
    return response.body as MemberDto;
  }

  it('lets a viewer read but not change anything', async () => {
    const project = await createProject(owner);
    await addMember('VIEWER');
    const asViewer = { 'x-organization-id': owner.orgId };
    await other.agent.get(`${API}/projects`).set(asViewer).expect(200);
    await other.agent.get(`${API}/projects/${project.id}`).set(asViewer).expect(200);
    await other.agent
      .post(`${API}/projects`)
      .set(asViewer)
      .send({ name: 'X', websiteUrl: 'other.example.com' })
      .expect(403);
    await other.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(asViewer)
      .send({ modules: ['SEO'] })
      .expect(403);
    await other.agent.delete(`${API}/projects/${project.id}`).set(asViewer).expect(403);
  });

  it('lets a member create projects and runs but not delete projects', async () => {
    await addMember('MEMBER');
    const asMember = { 'x-organization-id': owner.orgId };
    const created = await other.agent
      .post(`${API}/projects`)
      .set(asMember)
      .send({ name: 'Member store', websiteUrl: 'member.example.com' })
      .expect(201);
    await other.agent
      .post(`${API}/projects/${created.body.id}/test-runs`)
      .set(asMember)
      .send({ modules: ['SEO'] })
      .expect(202);
    await other.agent.delete(`${API}/projects/${created.body.id}`).set(asMember).expect(403);
    await other.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: 'x@example.com', role: 'VIEWER' })
      .expect(403);
  });

  it('prevents admins from granting or touching the owner role', async () => {
    const member = await addMember('ADMIN');
    expect(member.role).toBe('ADMIN');
    const ownerMember = (
      await owner.agent.get(`${API}/organizations/${owner.orgId}/members`).expect(200)
    ).body.find((m: MemberDto) => m.role === 'OWNER') as MemberDto;
    await other.agent
      .patch(`${API}/organizations/${owner.orgId}/members/${member.id}`)
      .send({ role: 'OWNER' })
      .expect(403);
    await other.agent
      .delete(`${API}/organizations/${owner.orgId}/members/${ownerMember.id}`)
      .expect(403);
  });

  it('keeps at least one owner', async () => {
    const members = await owner.agent
      .get(`${API}/organizations/${owner.orgId}/members`)
      .expect(200);
    const self = members.body[0] as MemberDto;
    const response = await owner.agent
      .patch(`${API}/organizations/${owner.orgId}/members/${self.id}`)
      .send({ role: 'ADMIN' })
      .expect(409);
    expect((response.body as ApiErrorBody).errorCode).toBe('LAST_OWNER');
  });

  it('reports unknown users and duplicates clearly', async () => {
    const unknown = await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: 'ghost@example.com', role: 'VIEWER' })
      .expect(404);
    expect((unknown.body as ApiErrorBody).errorCode).toBe('USER_NOT_FOUND');
    await addMember('VIEWER');
    const duplicate = await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: other.email, role: 'VIEWER' })
      .expect(409);
    expect((duplicate.body as ApiErrorBody).errorCode).toBe('ALREADY_MEMBER');
  });

  it('records sensitive actions in the audit log', async () => {
    await addMember('VIEWER');
    const actions = (await t.prisma.auditLog.findMany()).map((entry) => entry.action);
    expect(actions).toEqual(
      expect.arrayContaining(['auth.registered', 'organization.member_added']),
    );
  });
});
