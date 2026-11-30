import type { ApiErrorBody, ProjectDto, ProjectVerificationDto } from '@qa/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TXT_RESOLVER, type TxtResolver } from '../src/modules/projects/verification.service.js';
import { createTestApp, resetState, type TestApp } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

describe('domain verification', () => {
  let t: TestApp;
  let user: TestUser;
  const dns = new Map<string, string[][]>();
  const resolver: TxtResolver = async (hostname) => dns.get(hostname) ?? [];
  const org = () => ({ 'x-organization-id': user.orgId });

  beforeAll(async () => {
    t = await createTestApp([[TXT_RESOLVER, resolver]]);
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    dns.clear();
    user = await registerUser(t.http);
  });

  it('verifies a domain through its TXT record and resets when the domain changes', async () => {
    const project = await createProject(user, 'https://www.verify-store.com');
    expect(project.verificationStatus).toBe('UNVERIFIED');
    const info = (
      await user.agent.get(`${API}/projects/${project.id}/verification`).set(org()).expect(200)
    ).body as ProjectVerificationDto;
    expect(info.recordNames).toEqual(['_qa-verify.verify-store.com', 'verify-store.com']);
    expect(info.recordValue).toMatch(/^qa-verify=[0-9a-f]{32}$/);

    const missing = await user.agent
      .post(`${API}/projects/${project.id}/verification/check`)
      .set(org())
      .expect(409);
    expect((missing.body as ApiErrorBody).errorCode).toBe('VERIFICATION_FAILED');

    // TXT strings can be split into chunks; they're joined before comparing.
    dns.set('_qa-verify.verify-store.com', [
      ['unrelated'],
      [info.recordValue.slice(0, 10), info.recordValue.slice(10)],
    ]);
    const verified = (
      await user.agent
        .post(`${API}/projects/${project.id}/verification/check`)
        .set(org())
        .expect(200)
    ).body as ProjectVerificationDto;
    expect(verified).toMatchObject({ status: 'VERIFIED', method: 'DNS_TXT' });

    const moved = await user.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({ websiteUrl: 'https://another-store.com' })
      .expect(200);
    expect((moved.body as ProjectDto).verificationStatus).toBe('UNVERIFIED');
  });

  it('lets viewers read but not trigger verification', async () => {
    const project = await createProject(user, 'https://viewer-store.com');
    const viewer = await registerUser(t.http, 'Viewer');
    await user.agent
      .post(`${API}/organizations/${user.orgId}/members`)
      .send({ email: viewer.email, role: 'VIEWER' })
      .expect(201);
    const asViewer = { 'x-organization-id': user.orgId };
    await viewer.agent.get(`${API}/projects/${project.id}/verification`).set(asViewer).expect(200);
    await viewer.agent
      .post(`${API}/projects/${project.id}/verification/check`)
      .set(asViewer)
      .expect(403);
  });
});
