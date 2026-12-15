import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ApiErrorBody, AuditLogEntryDto, MeResponse, Paginated } from '@qa/core';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, type TestApp, waitFor } from './helpers/test-app.js';
import { API, createProject, PASSWORD, registerUser, type TestUser } from './helpers/users.js';

const NEW_PASSWORD = 'a different horse entirely';

describe('account (P13-11)', () => {
  let t: TestApp;
  let user: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    user = await registerUser(t.http, 'Ann Account');
  });

  const login = (password: string, email = user.email) =>
    request.agent(t.http).post(`${API}/auth/login`).send({ email, password });
  const errorOf = (response: { body: unknown }) => response.body as ApiErrorBody;

  /** The newest email of a kind to an address. */
  const emailOf = async (kind: string, to = user.email) => {
    const message = await waitFor(() =>
      t.prisma.emailMessage.findFirst({
        where: { kind, to: { has: to } },
        orderBy: { createdAt: 'desc' },
      }),
    );
    const file = join(t.config.mail.dir, `${message.providerMessageId}.json`);
    return JSON.parse(await readFile(file, 'utf8')) as { text: string; subject: string };
  };
  const askForLink = async () => {
    await t.prisma.emailMessage.deleteMany();
    await request(t.http)
      .post(`${API}/auth/password/forgot`)
      .send({ email: user.email })
      .expect(204);
    const { text } = await emailOf('PASSWORD_RESET');
    const [link = ''] = text.match(/http\S+/) ?? [];
    return new URL(link);
  };
  const reset = (token: string, password = NEW_PASSWORD) =>
    request(t.http).post(`${API}/auth/password/reset`).send({ token, password });

  it('changes the name', async () => {
    const { body } = await user.agent
      .patch(`${API}/auth/me`)
      .send({ name: '  Ann Other ' })
      .expect(200);
    expect((body as MeResponse).user.name).toBe('Ann Other');
    await user.agent.patch(`${API}/auth/me`).send({ name: ' ' }).expect(400);
  });

  it('changes the password and signs out everyone else who knew the old one', async () => {
    const elsewhere = request.agent(t.http);
    await elsewhere
      .post(`${API}/auth/login`)
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
    const change = (currentPassword: string, newPassword = NEW_PASSWORD) =>
      user.agent.post(`${API}/auth/password`).send({ currentPassword, newPassword });

    expect(errorOf(await change('not it').expect(400)).details).toEqual([
      { path: 'currentPassword', message: 'That isn’t your password' },
    ]);
    await change(PASSWORD, 'short').expect(400);
    await change(PASSWORD).expect(204);

    await user.agent.get(`${API}/auth/me`).expect(200);
    await elsewhere.get(`${API}/auth/me`).expect(401);
    await login(PASSWORD).expect(401);
    await login(NEW_PASSWORD).expect(200);
    const notice = await emailOf('PASSWORD_CHANGED');
    expect(notice.text).toContain(`${t.config.webOrigin}/forgot-password`);
    expect(JSON.stringify(notice)).not.toContain(NEW_PASSWORD);
  });

  it('stops guessing at the password of a session left open', async () => {
    const guess = () => user.agent.delete(`${API}/auth/me`).send({ password: 'guess' });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await guess().expect(400);
    }
    await guess().expect(429);
    await user.agent.delete(`${API}/auth/me`).send({ password: PASSWORD }).expect(429);
  });

  it('sets a new password through a link that works once, and signs out everywhere', async () => {
    const link = await askForLink();
    expect(link.origin + link.pathname).toBe(`${t.config.webOrigin}/reset-password`);
    // Nothing of the token is in the part of the address servers see.
    expect(link.search).toBe('');
    const token = link.hash.slice(1);
    const stored = await t.redis.client.get(`qa:password-reset:${user.me.user.id}`);
    expect(token).not.toContain(stored);

    await reset(token, 'short').expect(400);
    await reset(token).expect(204);
    await user.agent.get(`${API}/auth/me`).expect(401);
    await login(NEW_PASSWORD).expect(200);
    await reset(token, 'yet another password').expect(410);
    await login(NEW_PASSWORD).expect(200);
    await emailOf('PASSWORD_CHANGED');
  });

  it('keeps only the newest link, and takes no made-up one', async () => {
    const first = (await askForLink()).hash.slice(1);
    const second = (await askForLink()).hash.slice(1);
    await reset(first).expect(410);
    await reset(`${user.me.user.id}.guess`).expect(410);
    await reset('nonsense').expect(410);
    await reset(`${crypto.randomUUID()}.${second.split('.')[1]}`).expect(410);
    const [one, other] = await Promise.all([reset(second), reset(second)]);
    expect([one.status, other.status].sort()).toEqual([204, 410]);
  });

  it('doesn’t tell whether an address has an account, and sends only so many links', async () => {
    const ask = (email: string) =>
      request(t.http).post(`${API}/auth/password/forgot`).send({ email });
    const nobody = 'nobody@example.com';
    const [known, unknown] = [await ask(user.email), await ask(nobody)];
    expect([known.status, known.text]).toEqual([unknown.status, unknown.text]);
    await emailOf('PASSWORD_RESET');
    expect(await t.prisma.emailMessage.count({ where: { to: { has: nobody } } })).toBe(0);
    for (const email of [user.email, nobody]) {
      await ask(email).expect(204);
      await ask(email).expect(204);
      await ask(email).expect(429);
    }
  });

  it('keeps someone who alone owns a workspace', async () => {
    const remove = (password: string) => user.agent.delete(`${API}/auth/me`).send({ password });
    expect(errorOf(await remove('not it').expect(400)).details?.[0]?.path).toBe('password');
    const refused = errorOf(await remove(PASSWORD).expect(409));
    expect(refused).toMatchObject({ errorCode: 'LAST_OWNER' });
    expect(refused.message).toContain('Ann’s workspace'.replace('’', "'"));

    // Once the workspace is deleted nothing holds the account.
    const name = user.me.organizations[0]?.name;
    await user.agent.delete(`${API}/organizations/${user.orgId}`).send({ name }).expect(204);
    await remove(PASSWORD).expect(204);
    await user.agent.get(`${API}/auth/me`).expect(401);
  });

  it('erases the account and leaves the workspace what it did there', async () => {
    const owner = await registerUser(t.http, 'Olga Owner');
    const { body: invitation } = await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: user.email, role: 'ADMIN' })
      .expect(201);
    expect(invitation).toMatchObject({ role: 'ADMIN' });
    const project = await createProject(user, 'https://shop.example.com', owner.orgId);
    await user.agent
      .put(`${API}/projects/${project.id}/notifications`)
      .set('x-organization-id', owner.orgId)
      .send({ onCompletion: true, onNewCritical: true, emails: [user.email, owner.email] })
      .expect(200);
    await t.prisma.invitation.create({
      data: {
        organizationId: owner.orgId,
        email: user.email,
        role: 'ADMIN',
        tokenHash: 'x',
        expiresAt: new Date(),
        acceptedAt: new Date(),
      },
    });
    const name = user.me.organizations[0]?.name;
    await user.agent.delete(`${API}/organizations/${user.orgId}`).send({ name }).expect(204);

    const response = await user.agent
      .delete(`${API}/auth/me`)
      .send({ password: PASSWORD })
      .expect(204);
    expect(String(response.headers['set-cookie'])).toContain('qa_session=;');

    const { id } = user.me.user;
    expect(await t.prisma.user.count({ where: { id } })).toBe(0);
    expect(await t.prisma.session.count({ where: { userId: id } })).toBe(0);
    expect(await t.prisma.emailMessage.count({ where: { to: { equals: [user.email] } } })).toBe(0);
    expect(await t.prisma.invitation.count({ where: { email: user.email } })).toBe(0);
    expect(
      await t.prisma.auditLog.count({ where: { actorUserId: id, ipAddress: { not: null } } }),
    ).toBe(0);
    const { emails } = await t.prisma.projectNotification.findFirstOrThrow();
    expect(emails).toEqual([owner.email]);

    // What the person did stays readable, without the person.
    const { body } = await owner.agent
      .get(`${API}/organizations/${owner.orgId}/audit-log`)
      .expect(200);
    const entries = (body as Paginated<AuditLogEntryDto>).items;
    const left = entries.find(({ action }) => action === 'organization.member_removed');
    expect(left?.actor?.name).toBe('Deleted account');
    expect(JSON.stringify(entries)).not.toContain(user.email);

    // The address is free again.
    await login(PASSWORD).expect(401);
    await request(t.http)
      .post(`${API}/auth/register`)
      .send({ name: 'Ann Again', email: user.email, password: PASSWORD })
      .expect(201);
  });

  it('never leaves a workspace without an owner when both leave at once', async () => {
    const other = await registerUser(t.http, 'Otto Owner');
    await user.agent
      .post(`${API}/organizations/${user.orgId}/members`)
      .send({ email: other.email, role: 'OWNER' })
      .expect(201);
    // Only the shared workspace is left to each.
    await t.prisma.organization.delete({ where: { id: other.orgId } });
    const leave = ({ agent }: TestUser) =>
      agent.delete(`${API}/auth/me`).send({ password: PASSWORD });
    const answers = await Promise.all([leave(user), leave(other)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([204, 409]);
    expect(
      await t.prisma.organizationMember.count({
        where: { organizationId: user.orgId, role: 'OWNER' },
      }),
    ).toBe(1);
  });
});
