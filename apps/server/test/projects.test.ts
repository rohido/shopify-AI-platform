import type { ApiErrorBody, ProjectDto, ProjectOverviewDto } from '@qa/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, resetState, type TestApp } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

describe('projects', () => {
  let t: TestApp;
  let user: TestUser;
  const org = () => ({ 'x-organization-id': user.orgId });

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    user = await registerUser(t.http);
  });

  it('normalizes the store URL and resolves default configuration', async () => {
    const project = await createProject(user, 'WWW.My-Store.com/collections/sale?x=1');
    expect(project.websiteUrl).toBe('https://www.my-store.com');
    expect(project.normalizedDomain).toBe('my-store.com');
    expect(project.configuration.maxPages).toBe(200);
    expect(project.configuration.viewports).toHaveLength(3);
    expect(project.lastRun).toBeNull();
  });

  it('rejects private and malformed addresses with a field error', async () => {
    for (const websiteUrl of [
      'http://localhost',
      '10.0.0.1',
      'ftp://shop.com',
      'https://shop.com:8080',
    ]) {
      const response = await user.agent
        .post(`${API}/projects`)
        .set(org())
        .send({ name: 'Bad', websiteUrl })
        .expect(400);
      expect((response.body as ApiErrorBody).details?.[0]?.path).toBe('websiteUrl');
    }
  });

  it('prevents duplicate projects for the same domain and environment', async () => {
    await createProject(user, 'https://shop.example.com');
    const response = await user.agent
      .post(`${API}/projects`)
      .set(org())
      .send({ name: 'Again', websiteUrl: 'www.shop.example.com' })
      .expect(409);
    expect((response.body as ApiErrorBody).errorCode).toBe('PROJECT_EXISTS');
    await user.agent
      .post(`${API}/projects`)
      .set(org())
      .send({ name: 'Staging', websiteUrl: 'shop.example.com', environment: 'STAGING' })
      .expect(201);
  });

  it('merges configuration updates', async () => {
    const project = await createProject(user);
    const response = await user.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({ name: 'Renamed', configuration: { maxPages: 50 } })
      .expect(200);
    const updated = response.body as ProjectDto;
    expect(updated.name).toBe('Renamed');
    expect(updated.configuration.maxPages).toBe(50);
    expect(updated.configuration.maxDepth).toBe(5);
    const second = await user.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({ configuration: { maxDepth: 2 } })
      .expect(200);
    expect((second.body as ProjectDto).configuration).toMatchObject({ maxPages: 50, maxDepth: 2 });

    // A save that doesn't mention a setting leaves it alone: the AI switch, samples, check settings.
    const own = {
      enableAiAnalysis: false,
      samplesPerPageType: 4,
      rules: { 'ui.visual.changed': { enabled: false } },
    };
    const save = async (configuration: object) =>
      (
        await user.agent
          .patch(`${API}/projects/${project.id}`)
          .set(org())
          .send({ configuration })
          .expect(200)
      ).body as ProjectDto;
    await save(own);
    expect((await save({ maxPages: 60 })).configuration).toMatchObject({ ...own, maxPages: 60 });
  });

  it('keeps a crawler access signature encrypted, dated and bound to the domain (P9-09)', async () => {
    const project = await createProject(user);
    expect(project.crawlerAccess).toBeNull();
    const update = (body: object) =>
      user.agent.patch(`${API}/projects/${project.id}`).set(org()).send(body);
    const expires = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
    const signature = 'sig1=:c2VjcmV0LXNpZ25hdHVyZQ==:';
    const input = (until: number) =>
      `sig1=("@authority" "signature-agent");created=1796968800;expires=${until};keyid="secret-key"`;

    for (const [crawlerSignature, message] of [
      [{ signatureInput: 'sig1', signature }, /aren’t the values of one/],
      [{ signatureInput: input(1_700_000_000), signature }, /expired/],
    ] as const) {
      const refused = (await update({ crawlerSignature }).expect(400)).body as ApiErrorBody;
      expect(refused.details?.[0]).toMatchObject({ path: 'crawlerSignature' });
      expect(refused.message).toMatch(message);
      expect(JSON.stringify(refused)).not.toContain('secret');
    }

    const saved = await update({
      crawlerSignature: { signatureInput: input(expires), signature },
    }).expect(200);
    expect((saved.body as ProjectDto).crawlerAccess).toEqual({
      expiresAt: new Date(expires * 1000).toISOString(),
    });
    expect(JSON.stringify(saved.body)).not.toMatch(/sig1|secret-key/);
    const stored = () => t.prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect((await stored()).crawlerSignatureEncrypted).not.toMatch(/sig1|secret-key/);

    // Another domain needs its own signature.
    const moved = await update({ websiteUrl: 'https://other.example.com' }).expect(200);
    expect((moved.body as ProjectDto).crawlerAccess).toBeNull();
    expect((await stored()).crawlerSignatureEncrypted).toBeNull();
  });

  it('soft-deletes projects', async () => {
    const project = await createProject(user);
    await user.agent.delete(`${API}/projects/${project.id}`).set(org()).expect(204);
    await user.agent.get(`${API}/projects/${project.id}`).set(org()).expect(404);
    const row = await t.prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(row.deletedAt).not.toBeNull();
    await createProject(user); // same domain can be re-created after deletion
  });

  it('summarizes runs in the overview', async () => {
    const project = await createProject(user);
    await user.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['SEO'] })
      .expect(202);
    const response = await user.agent
      .get(`${API}/projects/${project.id}/overview`)
      .set(org())
      .expect(200);
    const overview = response.body as ProjectOverviewDto;
    expect(overview.runs).toMatchObject({ total: 1, active: 1, lastCompletedAt: null });
    expect(overview.recentRuns).toHaveLength(1);
    expect(overview.project.lastRun?.status).toBe('PENDING');
    expect(overview.scores.overall).toBeNull();
  });
});
