import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { InvitationDto, InvitationPreviewDto, MeResponse } from '@qa/core';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, TEST_MAIL_DIR, type TestApp } from './helpers/test-app.js';
import { API, PASSWORD, registerUser, type TestUser } from './helpers/users.js';

describe('organization invitations (P6-07)', () => {
  let t: TestApp;
  let owner: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Olivia Owner');
  });

  const invite = (as: TestUser, email: string, role = 'MEMBER', orgId = owner.orgId) =>
    as.agent.post(`${API}/organizations/${orgId}/invitations`).send({ email, role });

  /** The token from the newest invitation email sent to `email`. */
  async function tokenSentTo(email: string): Promise<string> {
    const message = await t.prisma.emailMessage.findFirstOrThrow({
      where: { kind: 'INVITATION', to: { has: email } },
      orderBy: { createdAt: 'desc' },
    });
    const stored = JSON.parse(
      await readFile(path.join(TEST_MAIL_DIR, `${message.providerMessageId}.json`), 'utf8'),
    ) as { text: string; html: string };
    const match = /\/invite\/([A-Za-z0-9_-]{43})/.exec(stored.text);
    expect(stored.html).toContain(match?.[0]);
    return match?.[1] ?? '';
  }

  async function registerAs(email: string, name = 'Ivy Invitee') {
    const agent = request.agent(t.http);
    await agent.post(`${API}/auth/register`).send({ name, email, password: PASSWORD }).expect(201);
    return agent;
  }

  it('invites by email; the invitee previews, signs up and joins with the invited role', async () => {
    const created = (await invite(owner, 'Ivy@Example.com', 'ADMIN').expect(201))
      .body as InvitationDto;
    expect(created).toMatchObject({
      email: 'ivy@example.com',
      role: 'ADMIN',
      invitedBy: 'Olivia Owner',
    });
    const token = await tokenSentTo('ivy@example.com');

    const listed = (
      await owner.agent.get(`${API}/organizations/${owner.orgId}/invitations`).expect(200)
    ).body as InvitationDto[];
    expect(listed.map((item) => item.id)).toEqual([created.id]);

    // Public preview: no session needed, no secrets in it.
    const preview = (await request(t.http).get(`${API}/invitations/${token}`).expect(200))
      .body as InvitationPreviewDto;
    expect(preview).toEqual({
      organizationName: owner.me.organizations[0]?.name,
      email: 'ivy@example.com',
      role: 'ADMIN',
      expired: false,
    });
    await request(t.http).post(`${API}/invitations/${token}/accept`).expect(401);

    // Signed in with another address: refused, invitation stays usable.
    const other = await registerAs('someone-else@example.com');
    await other.post(`${API}/invitations/${token}/accept`).expect(403);

    const ivy = await registerAs('ivy@example.com');
    const accepted = await ivy.post(`${API}/invitations/${token}/accept`).expect(200);
    expect(accepted.body).toEqual({ organizationId: owner.orgId });
    const me = (await ivy.get(`${API}/auth/me`).expect(200)).body as MeResponse;
    expect(me.organizations).toContainEqual(
      expect.objectContaining({ id: owner.orgId, role: 'ADMIN' }),
    );

    // Single use; gone from the pending list.
    await ivy.post(`${API}/invitations/${token}/accept`).expect(404);
    await request(t.http).get(`${API}/invitations/${token}`).expect(404);
    expect((await owner.agent.get(`${API}/organizations/${owner.orgId}/invitations`)).body).toEqual(
      [],
    );
    // Members can't be invited again.
    await invite(owner, 'ivy@example.com').expect(409);
  });

  it('replaces, revokes and expires invitations', async () => {
    await invite(owner, 'sam@example.com').expect(201);
    const first = await tokenSentTo('sam@example.com');
    const second = (await invite(owner, 'sam@example.com', 'VIEWER').expect(201))
      .body as InvitationDto;
    const replacement = await tokenSentTo('sam@example.com');
    expect(replacement).not.toBe(first);
    await request(t.http).get(`${API}/invitations/${first}`).expect(404);

    await owner.agent
      .delete(`${API}/organizations/${owner.orgId}/invitations/${second.id}`)
      .expect(204);
    await request(t.http).get(`${API}/invitations/${replacement}`).expect(404);
    await owner.agent
      .delete(`${API}/organizations/${owner.orgId}/invitations/${second.id}`)
      .expect(404);

    const late = (await invite(owner, 'late@example.com').expect(201)).body as InvitationDto;
    const lateToken = await tokenSentTo('late@example.com');
    await t.prisma.invitation.update({
      where: { id: late.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      (await request(t.http).get(`${API}/invitations/${lateToken}`).expect(200)).body,
    ).toMatchObject({
      expired: true,
    });
    const lateUser = await registerAs('late@example.com');
    await lateUser.post(`${API}/invitations/${lateToken}/accept`).expect(410);
    await request(t.http).get(`${API}/invitations/not-a-token`).expect(400);
    await request(t.http)
      .get(`${API}/invitations/${'A'.repeat(43)}`)
      .expect(404);
  });

  it('lets only admins invite, and only within their organization', async () => {
    const member = await registerUser(t.http, 'Mia Member');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: member.email, role: 'MEMBER' })
      .expect(201);
    await invite(member, 'x@example.com').expect(403);
    await member.agent.get(`${API}/organizations/${owner.orgId}/invitations`).expect(403);
    await invite(owner, 'boss@example.com', 'OWNER').expect(400);

    const pending = (await invite(owner, 'pat@example.com').expect(201)).body as InvitationDto;
    const stranger = await registerUser(t.http, 'Stranger');
    // Someone else's organization: not a member (403); someone else's invitation: not found.
    await stranger.agent.get(`${API}/organizations/${owner.orgId}/invitations`).expect(403);
    await invite(stranger, 'y@example.com', 'MEMBER', owner.orgId).expect(403);
    await stranger.agent
      .delete(`${API}/organizations/${stranger.orgId}/invitations/${pending.id}`)
      .expect(404);
    expect(await t.prisma.invitation.count({ where: { id: pending.id, revokedAt: null } })).toBe(1);

    const audit = await t.prisma.auditLog.findMany({
      where: { organizationId: owner.orgId, action: { startsWith: 'invitation.' } },
      select: { action: true, metadata: true },
    });
    expect(audit.map((entry) => entry.action)).toEqual(['invitation.created']);
    expect(JSON.stringify(audit)).not.toContain('pat@example.com');
  });
});
