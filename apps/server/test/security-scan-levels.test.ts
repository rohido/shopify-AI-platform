import { ACTIVE_SCAN_CONSENT, type ProjectDto, type TestRunDetailDto } from '@qa/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, type TestApp } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

/** P11-01, D-057: which security scan level an audit runs at, and who may allow active tests. */
describe('security scan levels', () => {
  let t: TestApp;
  let owner: TestUser;
  let project: ProjectDto;
  const org = () => ({ 'x-organization-id': owner.orgId });
  const runs = () => `${API}/projects/${project.id}/test-runs`;

  const start = (body: Record<string, unknown>, user = owner) =>
    user.agent
      .post(runs())
      .set(org())
      .send({ modules: ['SECURITY'], ...body });
  /** The level a started audit runs at; the audit is then cancelled so the next one can start. */
  const levelOf = async (id: string) => {
    const run = (await owner.agent.get(`${API}/test-runs/${id}`).set(org()).expect(200))
      .body as TestRunDetailDto;
    await t.prisma.testRun.update({ where: { id }, data: { status: 'CANCELLED' } });
    return run.configuration.securityScanLevel;
  };
  const verify = () =>
    t.prisma.project.update({
      where: { id: project.id },
      data: {
        verificationStatus: 'VERIFIED',
        verificationMethod: 'DNS_TXT',
        verifiedAt: new Date(),
      },
    });

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    project = await createProject(owner);
  });

  it('runs passive checks on a domain nobody has verified, and refuses more', async () => {
    expect(await levelOf((await start({}).expect(202)).body.id)).toBe('PASSIVE');
    for (const securityScanLevel of ['STANDARD', 'AUTHORIZED_ACTIVE']) {
      const refused = await start({
        configuration: { securityScanLevel },
        activeScanConsent: true,
      }).expect(400);
      expect(refused.body.details).toEqual([
        {
          path: 'configuration.securityScanLevel',
          message: expect.stringContaining('Verify the domain first'),
        },
      ]);
    }
    // A project default the domain no longer allows is lowered, not refused.
    await owner.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({ configuration: { securityScanLevel: 'STANDARD' } })
      .expect(200);
    expect(await levelOf((await start({}).expect(202)).body.id)).toBe('PASSIVE');
  });

  it('lets an admin authorize active tests for one audit, on the record', async () => {
    await verify();
    expect(
      await levelOf(
        (await start({ configuration: { securityScanLevel: 'STANDARD' } }).expect(202)).body.id,
      ),
    ).toBe('STANDARD');
    const unconfirmed = await start({
      configuration: { securityScanLevel: 'AUTHORIZED_ACTIVE' },
    }).expect(400);
    expect(unconfirmed.body.message).toContain('authorized to test');

    const active = (
      await start({
        configuration: { securityScanLevel: 'AUTHORIZED_ACTIVE' },
        activeScanConsent: true,
      }).expect(202)
    ).body.id as string;
    const consent = await t.prisma.auditLog.findFirstOrThrow({
      where: { action: 'security.active_scan_authorized', resourceId: active },
    });
    expect(consent).toMatchObject({
      organizationId: owner.orgId,
      actorUserId: owner.me.user.id,
      metadata: { projectId: project.id, consent: ACTIVE_SCAN_CONSENT },
    });
    expect(consent.ipAddress).not.toBeNull();
    expect(await levelOf(active)).toBe('AUTHORIZED_ACTIVE');

    // A retry asks again for everything but active tests, whose consent covered that audit only.
    const retried = (
      await owner.agent.post(`${API}/test-runs/${active}/retry`).set(org()).expect(202)
    ).body.id as string;
    expect(await levelOf(retried)).toBe('STANDARD');
    expect(
      await t.prisma.auditLog.count({ where: { action: 'security.active_scan_authorized' } }),
    ).toBe(1);
  });

  it('keeps active tests to admins, and out of project defaults', async () => {
    await verify();
    const member = await registerUser(t.http, 'Member');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: member.email, role: 'MEMBER' })
      .expect(201);
    const refused = await start(
      { configuration: { securityScanLevel: 'AUTHORIZED_ACTIVE' }, activeScanConsent: true },
      member,
    ).expect(400);
    expect(refused.body.message).toContain('Only workspace admins');
    expect(
      await levelOf(
        (await start({ configuration: { securityScanLevel: 'STANDARD' } }, member).expect(202)).body
          .id,
      ),
    ).toBe('STANDARD');

    const defaulted = await owner.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({ configuration: { securityScanLevel: 'AUTHORIZED_ACTIVE' } })
      .expect(400);
    expect(defaulted.body.details[0]).toMatchObject({ path: 'configuration.securityScanLevel' });
    await owner.agent
      .post(`${API}/projects`)
      .set(org())
      .send({
        name: 'Other store',
        websiteUrl: 'https://other-store.example.com',
        configuration: { securityScanLevel: 'AUTHORIZED_ACTIVE' },
      })
      .expect(400);
  });
});
