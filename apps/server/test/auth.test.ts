import type { ApiErrorBody } from '@qa/core';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, type TestApp } from './helpers/test-app.js';
import { API, PASSWORD, registerUser } from './helpers/users.js';

/** "name=value" of the first Set-Cookie header. */
function cookiePair(header: unknown): string {
  const first = Array.isArray(header) ? header[0] : header;
  return String(first).split(';')[0] ?? '';
}

describe('auth', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
  });

  it('registers a user with a personal workspace and an httpOnly session cookie', async () => {
    const response = await request(t.http)
      .post(`${API}/auth/register`)
      .send({ name: 'Aditya Sharma', email: ' Aditya@Example.com ', password: PASSWORD })
      .expect(201);
    expect(response.body.user.email).toBe('aditya@example.com');
    expect(response.body.organizations).toHaveLength(1);
    expect(response.body.organizations[0]).toMatchObject({
      name: "Aditya's workspace",
      role: 'OWNER',
    });
    const cookie = response.headers['set-cookie']?.[0] ?? '';
    expect(cookie).toMatch(/^qa_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const stored = await t.prisma.session.findFirstOrThrow();
    expect(cookie).not.toContain(stored.tokenHash);
  });

  it('rejects a duplicate email', async () => {
    const user = await registerUser(t.http);
    const response = await request(t.http)
      .post(`${API}/auth/register`)
      .send({ name: 'Other', email: user.email, password: PASSWORD })
      .expect(409);
    expect((response.body as ApiErrorBody).errorCode).toBe('EMAIL_TAKEN');
  });

  it('returns field errors for invalid input', async () => {
    const response = await request(t.http)
      .post(`${API}/auth/register`)
      .send({ name: '', email: 'nope', password: 'short' })
      .expect(400);
    const body = response.body as ApiErrorBody;
    expect(body.errorCode).toBe('VALIDATION_FAILED');
    expect(body.details?.map((detail) => detail.path).sort()).toEqual([
      'email',
      'name',
      'password',
    ]);
  });

  it('logs in with the right password and rejects the wrong one generically', async () => {
    const user = await registerUser(t.http);
    const wrong = await request(t.http)
      .post(`${API}/auth/login`)
      .send({ email: user.email, password: 'wrong password!!' })
      .expect(401);
    expect((wrong.body as ApiErrorBody).errorCode).toBe('INVALID_CREDENTIALS');
    const unknown = await request(t.http)
      .post(`${API}/auth/login`)
      .send({ email: 'nobody@example.com', password: PASSWORD })
      .expect(401);
    expect((unknown.body as ApiErrorBody).message).toBe((wrong.body as ApiErrorBody).message);

    const agent = request.agent(t.http);
    await agent
      .post(`${API}/auth/login`)
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
    const me = await agent.get(`${API}/auth/me`).expect(200);
    expect(me.body.user.email).toBe(user.email);
  });

  it('requires a session for protected routes', async () => {
    const response = await request(t.http).get(`${API}/auth/me`).expect(401);
    expect((response.body as ApiErrorBody).errorCode).toBe('UNAUTHENTICATED');
  });

  it('revokes the session on logout', async () => {
    const user = await registerUser(t.http);
    await user.agent.post(`${API}/auth/logout`).expect(204);
    await user.agent.get(`${API}/auth/me`).expect(401);
    const session = await t.prisma.session.findFirstOrThrow();
    expect(session.revokedAt).not.toBeNull();
  });

  it('rotates the token on refresh so the old cookie stops working', async () => {
    const registered = await request(t.http)
      .post(`${API}/auth/register`)
      .send({ name: 'Rotate', email: 'rotate@example.com', password: PASSWORD })
      .expect(201);
    const oldCookie = cookiePair(registered.headers['set-cookie']);
    const refreshed = await request(t.http)
      .post(`${API}/auth/refresh`)
      .set('Cookie', oldCookie)
      .expect(200);
    const newCookie = cookiePair(refreshed.headers['set-cookie']);
    expect(newCookie).not.toBe(oldCookie);
    await request(t.http).get(`${API}/auth/me`).set('Cookie', oldCookie).expect(401);
    await request(t.http).get(`${API}/auth/me`).set('Cookie', newCookie).expect(200);
  });

  it('rate limits repeated failed logins for one email', async () => {
    const user = await registerUser(t.http);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request(t.http)
        .post(`${API}/auth/login`)
        .send({ email: user.email, password: 'wrong password!!' })
        .expect(401);
    }
    const blocked = await request(t.http)
      .post(`${API}/auth/login`)
      .send({ email: user.email, password: PASSWORD })
      .expect(429);
    expect((blocked.body as ApiErrorBody).errorCode).toBe('RATE_LIMITED');
  });

  it('blocks state-changing requests from a foreign origin', async () => {
    const user = await registerUser(t.http);
    const response = await user.agent
      .post(`${API}/projects`)
      .set('Origin', 'https://evil.example')
      .set('x-organization-id', user.orgId)
      .send({ name: 'X', websiteUrl: 'shop.example.com' })
      .expect(403);
    expect((response.body as ApiErrorBody).errorCode).toBe('FORBIDDEN');
    await user.agent
      .post(`${API}/projects`)
      .set('Origin', 'http://localhost:3000')
      .set('x-organization-id', user.orgId)
      .send({ name: 'X', websiteUrl: 'shop.example.com' })
      .expect(201);
  });
});
