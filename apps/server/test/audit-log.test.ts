import type { ApiErrorBody, AuditLogEntryDto, MemberDto, MeResponse, Paginated } from '@qa/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, type TestApp } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

describe('workspace settings and audit log (P13-03)', () => {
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
    owner = await registerUser(t.http, 'Olive Owner');
    other = await registerUser(t.http, 'Oscar Other');
  });

  const join = async (role: string): Promise<MemberDto> =>
    (
      await owner.agent
        .post(`${API}/organizations/${owner.orgId}/members`)
        .send({ email: other.email, role })
        .expect(201)
    ).body as MemberDto;

  const rename = (user: TestUser, name: string) =>
    user.agent.patch(`${API}/organizations/${owner.orgId}`).send({ name });

  async function log(query = '', user = owner): Promise<Paginated<AuditLogEntryDto>> {
    const response = await user.agent
      .get(`${API}/organizations/${owner.orgId}/audit-log${query}`)
      .expect(200);
    return response.body as Paginated<AuditLogEntryDto>;
  }

  it('lets admins rename the workspace, and records it once', async () => {
    const before = owner.me.organizations[0];
    const renamed = await rename(owner, '  Olive & Co ').expect(200);
    expect(renamed.body).toEqual({ ...before, name: 'Olive & Co' });
    const me = (await owner.agent.get(`${API}/auth/me`).expect(200)).body as MeResponse;
    expect(me.organizations[0]?.name).toBe('Olive & Co');

    // Saving the same name again changes nothing, so there is nothing to record.
    await rename(owner, 'Olive & Co').expect(200);
    const { items, total } = await log();
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({
      action: 'organization.updated',
      area: 'WORKSPACE',
      title: 'Renamed the workspace',
      detail: `${before?.name} → Olive & Co`,
      actor: { name: 'Olive Owner', email: owner.email },
    });

    await rename(owner, '   ').expect(400);
    await rename(other, 'Mine now').expect(403);
    await join('MEMBER');
    await rename(other, 'Mine now').expect(403);
  });

  it('tells admins who did what, without ids or raw metadata', async () => {
    const project = await createProject(owner);
    await join('ADMIN');
    await other.agent
      .patch(`${API}/projects/${project.id}`)
      .set('x-organization-id', owner.orgId)
      .send({ storefrontPassword: 'let-me-in' })
      .expect(200);
    const run = await other.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set('x-organization-id', owner.orgId)
      .send({ modules: ['SEO', 'UX'] })
      .expect(202);

    const page = await log();
    expect(page.items.map(({ title, detail, actor }) => [actor?.name, title, detail])).toEqual([
      ['Oscar Other', 'Started an audit', 'Store · SEO, UX'],
      ['Oscar Other', 'Changed project settings', 'Store · storefront password'],
      ['Olive Owner', 'Added a member', 'Oscar Other · admin'],
      ['Olive Owner', 'Added a project', 'Store'],
    ]);
    const sent = JSON.stringify(page);
    for (const hidden of ['let-me-in', project.id, run.body.id as string, 'metadata']) {
      expect(sent).not.toContain(hidden);
    }
  });

  it('still names people who left and projects that were deleted', async () => {
    const project = await createProject(owner);
    const member = await join('VIEWER');
    await owner.agent
      .delete(`${API}/organizations/${owner.orgId}/members/${member.id}`)
      .expect(204);
    await owner.agent
      .delete(`${API}/projects/${project.id}`)
      .set('x-organization-id', owner.orgId)
      .expect(204);
    const { items } = await log();
    expect(items.map(({ title, detail }) => [title, detail])).toEqual([
      ['Deleted a project', 'Store'],
      ['Removed a member', 'Oscar Other · viewer'],
      ['Added a member', 'Oscar Other · viewer'],
      ['Added a project', 'Store'],
    ]);
    // Someone who left can still be picked out of the log.
    const people = await owner.agent
      .get(`${API}/organizations/${owner.orgId}/audit-log/people`)
      .expect(200);
    expect(people.body).toEqual([
      { id: owner.me.user.id, name: 'Olive Owner', email: owner.email },
    ]);
  });

  it('filters by section, person and period, page by page', async () => {
    await createProject(owner);
    await join('ADMIN');
    await rename(other, 'Renamed').expect(200);
    await t.prisma.auditLog.create({
      data: {
        organizationId: owner.orgId,
        action: 'organization.plan_changed',
        metadata: { from: null, to: 'PRO' },
        createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
      },
    });
    await t.prisma.auditLog.create({
      data: { organizationId: owner.orgId, action: 'retired.action', metadata: { a: 1 } },
    });

    const actions = async (query: string) => (await log(query)).items.map((item) => item.action);
    expect(await actions('?area=PROJECTS')).toEqual(['project.created']);
    expect(await actions(`?actor=${other.me.user.id}`)).toEqual(['organization.updated']);
    expect(await actions('?actor=system&area=WORKSPACE')).toEqual(['organization.plan_changed']);
    expect(await actions('?days=7&area=WORKSPACE')).toEqual([
      'organization.updated',
      'organization.member_added',
    ]);

    const second = await log('?page=2&pageSize=2');
    expect(second).toMatchObject({ total: 5, page: 2, pageSize: 2 });
    expect(second.items).toHaveLength(2);
    const last = await log('?page=3&pageSize=2');
    expect(last.items[0]).toMatchObject({ detail: 'the default → Pro', actor: null });

    // An action this version doesn't know is still shown, by its id.
    const retired = (await log()).items.find((item) => item.action === 'retired.action');
    expect(retired).toMatchObject({ title: 'retired.action', area: null, detail: null });

    for (const query of ['?area=WAT', '?actor=me', '?days=0']) {
      await owner.agent.get(`${API}/organizations/${owner.orgId}/audit-log${query}`).expect(400);
    }
  });

  it('keeps sign-ins and other workspaces out', async () => {
    await owner.agent.post(`${API}/auth/logout`).expect(204);
    await createProject(other);
    await other.agent.patch(`${API}/organizations/${other.orgId}`).send({ name: 'Other' });
    const recorded = await t.prisma.auditLog.findMany({ select: { action: true } });
    expect(recorded.map(({ action }) => action)).toEqual(
      expect.arrayContaining(['auth.registered', 'auth.logout', 'project.created']),
    );
    const own = await other.agent.get(`${API}/organizations/${other.orgId}/audit-log`).expect(200);
    expect((own.body as Paginated<AuditLogEntryDto>).items.map((item) => item.action)).toEqual([
      'organization.updated',
      'project.created',
    ]);
  });

  it('is for admins of that workspace only', async () => {
    const denied = await other.agent
      .get(`${API}/organizations/${owner.orgId}/audit-log`)
      .expect(403);
    expect((denied.body as ApiErrorBody).errorCode).toBe('NOT_A_MEMBER');
    const { id } = await join('MEMBER');
    await other.agent.get(`${API}/organizations/${owner.orgId}/audit-log`).expect(403);
    await other.agent.get(`${API}/organizations/${owner.orgId}/audit-log/export`).expect(403);
    await other.agent.get(`${API}/organizations/${owner.orgId}/audit-log/people`).expect(403);
    await owner.agent
      .patch(`${API}/organizations/${owner.orgId}/members/${id}`)
      .send({ role: 'ADMIN' })
      .expect(200);
    await other.agent.get(`${API}/organizations/${owner.orgId}/audit-log`).expect(200);
  });

  it('exports the filtered log as CSV, safe to open in a spreadsheet', async () => {
    await rename(owner, '=HYPERLINK("x")').expect(200);
    await createProject(owner);
    const response = await owner.agent
      .get(`${API}/organizations/${owner.orgId}/audit-log/export?area=WORKSPACE`)
      .expect(200)
      .expect('content-type', /text\/csv/)
      .expect('content-disposition', /audit-log\.csv/);
    const [header, row, ...rest] = response.text.trim().split('\r\n');
    expect(header).toBe('at,actor,actor_email,area,action,title,detail');
    expect(row).toContain(`Olive Owner,${owner.email},WORKSPACE,organization.updated`);
    expect(row).toContain('HYPERLINK(""x"")');
    expect(rest).toEqual([]);
  });
});
