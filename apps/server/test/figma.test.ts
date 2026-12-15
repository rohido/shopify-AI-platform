import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { FigmaConnectionDto, FigmaFileDto, ProjectDesignDto } from '@qa/core';
import { type MockFigma, startMockFigma } from '@qa/figma/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import { SecretBoxService } from '../src/common/crypto/secret-box.js';
import { designKey } from '../src/common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../src/common/storage/artifact-storage.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const TOKEN = 'figd_server_test_token_0001';
/** Reserved for tests: connect overrides send it to the mock Figma API. */
const FIGMA_HOST = 'figma.test';

describe('Figma designs (P10-01)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let figma: MockFigma;
  let owner: TestUser;
  const org = () => ({ 'x-organization-id': owner.orgId });
  const connection = () => `${API}/organizations/${owner.orgId}/figma`;
  const files = (projectId: string) => `${API}/projects/${projectId}/design/files`;

  beforeAll(async () => {
    figma = await startMockFigma({ token: TOKEN, publicHost: FIGMA_HOST });
    const config = testConfig();
    const overrides = [
      [APP_CONFIG, { ...config, figma: { ...config.figma, apiUrl: figma.origin } }],
      [
        CRAWLER_NETWORK_OPTIONS,
        { connectOverrides: { [FIGMA_HOST]: { host: figma.address, port: figma.port } } },
      ],
    ] as const;
    t = await createTestApp(overrides);
    await resetState(t);
    worker = await createTestWorker(overrides);
    owner = await registerUser(t.http, 'Owner');
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await figma?.close();
  });

  const design = async (projectId: string, user = owner) =>
    (await user.agent.get(`${API}/projects/${projectId}/design`).set(org()).expect(200))
      .body as ProjectDesignDto;
  /** The file once its sync is over (READY or FAILED). */
  const settled = (projectId: string, fileId: string) =>
    waitFor(
      async () => {
        const file = (await design(projectId)).files.find((candidate) => candidate.id === fileId);
        return file && (file.status === 'READY' || file.status === 'FAILED') ? file : undefined;
      },
      { timeoutMs: 30_000 },
    );
  const used = (before: ReturnType<MockFigma['calls']>) => {
    const now = figma.calls();
    return {
      tier1: now.tier1 - before.tier1,
      tier3: now.tier3 - before.tier3,
      downloads: now.downloads - before.downloads,
    };
  };
  let stores = 0;
  /** A project of its own per test: one store domain per workspace. */
  const newProject = () => {
    stores += 1;
    return createProject(owner, `https://store-${stores}.example.com`);
  };
  const addFile = async (projectId: string) => {
    const added = (
      await owner.agent.post(files(projectId)).set(org()).send({ link: figma.fileLink }).expect(201)
    ).body as FigmaFileDto;
    return settled(projectId, added.id);
  };

  it('connects the workspace with a token Figma accepts, and never shows the token again', async () => {
    const refused = await owner.agent
      .put(connection())
      .send({ token: 'figd_wrong_token_0000000' })
      .expect(400);
    expect(refused.body.details).toEqual([
      { path: 'token', message: expect.stringContaining('Figma refused the access token') },
    ]);
    const connected = (await owner.agent.put(connection()).send({ token: TOKEN }).expect(200))
      .body as FigmaConnectionDto;
    expect(connected).toMatchObject({
      status: 'ACTIVE',
      statusMessage: null,
      handle: 'Store Designer',
    });
    expect(JSON.stringify(connected)).not.toContain(TOKEN);
    const stored = await t.prisma.figmaConnection.findUniqueOrThrow({
      where: { organizationId: owner.orgId },
    });
    expect(stored.tokenEncrypted).not.toContain(TOKEN);
    expect((await owner.agent.get(connection()).expect(200)).body).toEqual(connected);
  });

  it('reads a file once per version and renders only the frames chosen', async () => {
    const project = await newProject();
    await owner.agent
      .post(files(project.id))
      .set(org())
      .send({ link: 'https://shop.example.com/design/AbCdEfGhIj123/Store' })
      .expect(400);
    const unknown = await owner.agent
      .post(files(project.id))
      .set(org())
      .send({ link: figma.fileLink.replace(figma.fileKey, 'UnknownFileKey123') })
      .expect(400);
    expect(unknown.body.details[0]).toMatchObject({ path: 'link' });

    let before = figma.calls();
    const read = await addFile(project.id);
    expect(read).toMatchObject({ name: 'Demo store', status: 'READY', error: null, version: '1' });
    expect(read.frames.map((frame) => [frame.page, frame.name, frame.width, frame.height])).toEqual(
      [
        ['Archive', 'Old home', 1280, 900],
        ['Desktop', 'Home – Desktop', 1440, 2000],
        ['Desktop', 'Product – Desktop', 1440, 1600],
        ['Mobile', 'Home – Mobile', 390, 2400],
      ],
    );
    expect(read.frames.find((frame) => frame.name === 'Home – Desktop')?.layers).toBe(10);
    expect(read.frames.every((frame) => !frame.selected && frame.image === null)).toBe(true);
    // Metadata to check the link and again in the sync; the document once; nothing rendered.
    expect(used(before)).toEqual({ tier1: 1, tier3: 2, downloads: 0 });
    await owner.agent.post(files(project.id)).set(org()).send({ link: figma.fileLink }).expect(409);

    const desktop = read.frames.find((frame) => frame.name === 'Home – Desktop');
    const phone = read.frames.find((frame) => frame.name === 'Home – Mobile');
    before = figma.calls();
    const chosen = (
      await owner.agent
        .put(`${files(project.id)}/${read.id}/frames`)
        .set(org())
        .send({ frameIds: [desktop?.id, phone?.id] })
        .expect(200)
    ).body as FigmaFileDto;
    expect(chosen.status).toBe('PENDING');
    const rendered = await settled(project.id, read.id);
    expect(
      rendered.frames.filter((frame) => frame.selected).map((frame) => [frame.name, frame.image]),
    ).toEqual([
      ['Home – Desktop', { width: 1440, height: 2000, current: true }],
      ['Home – Mobile', { width: 390, height: 2400, current: true }],
    ]);
    // One render request for both frames, and no second read of the document.
    expect(used(before)).toEqual({ tier1: 1, tier3: 1, downloads: 2 });
    for (const variant of ['full', 'thumb']) {
      const image = await owner.agent
        .get(`${API}/projects/${project.id}/design/frames/${desktop?.id}/image/${variant}`)
        .set(org())
        .expect(200);
      expect(image.headers['content-type']).toBe('image/webp');
    }

    // Nothing changed in Figma: no tier-1 request at all.
    before = figma.calls();
    await owner.agent
      .post(`${files(project.id)}/${read.id}/sync`)
      .set(org())
      .expect(202);
    expect((await settled(project.id, read.id)).status).toBe('READY');
    expect(used(before)).toEqual({ tier1: 0, tier3: 1, downloads: 0 });

    // A new version: the document again, and fresh renders of the chosen frames.
    figma.publishVersion();
    before = figma.calls();
    await owner.agent
      .post(`${files(project.id)}/${read.id}/sync`)
      .set(org())
      .expect(202);
    const updated = await settled(project.id, read.id);
    expect(updated.version).toBe('2');
    expect(updated.frames.map((frame) => frame.name)).toContain('Old home (v2)');
    expect(
      updated.frames.filter((frame) => frame.selected).every((frame) => frame.image?.current),
    ).toBe(true);
    expect(used(before)).toEqual({ tier1: 2, tier3: 1, downloads: 2 });
  });

  it('stops at Figma’s limit, says until when, and doesn’t try again before', async () => {
    const project = await newProject();
    const file = await addFile(project.id);
    figma.setFaults({ rateLimit: true });
    figma.publishVersion();
    try {
      const before = figma.calls();
      await owner.agent
        .post(`${files(project.id)}/${file.id}/sync`)
        .set(org())
        .expect(202);
      const limited = await settled(project.id, file.id);
      expect(limited.status).toBe('FAILED');
      expect(limited.error).toContain('request limit');
      expect(limited.error).toContain('Full or Dev seat');
      const waitMs = new Date(limited.retryAt ?? 0).getTime() - Date.now();
      expect(waitMs).toBeGreaterThan(3_500_000);
      expect(used(before).tier1).toBe(1);
      await owner.agent
        .post(`${files(project.id)}/${file.id}/sync`)
        .set(org())
        .expect(429);
    } finally {
      figma.setFaults({ rateLimit: false });
    }
  });

  it('asks for a new token once Figma refuses it, and keeps what it read', async () => {
    const project = await newProject();
    const file = await addFile(project.id);
    const secrets = t.app.get(SecretBoxService);
    await t.prisma.figmaConnection.update({
      where: { organizationId: owner.orgId },
      data: { tokenEncrypted: secrets.encrypt('figd_revoked_token_00001') },
    });
    figma.publishVersion();
    await owner.agent
      .post(`${files(project.id)}/${file.id}/sync`)
      .set(org())
      .expect(202);
    const refused = await settled(project.id, file.id);
    expect(refused).toMatchObject({ status: 'FAILED', retryAt: null });
    expect(refused.frames).toHaveLength(4);
    const overview = await design(project.id);
    expect(overview.connection).toMatchObject({
      status: 'INVALID',
      statusMessage: expect.stringContaining('Connect Figma again'),
    });
    await owner.agent
      .post(`${files(project.id)}/${file.id}/sync`)
      .set(org())
      .expect(409);
    await owner.agent.put(connection()).send({ token: TOKEN }).expect(200);
    await owner.agent
      .post(`${files(project.id)}/${file.id}/sync`)
      .set(org())
      .expect(202);
    expect((await settled(project.id, file.id)).status).toBe('READY');
  });

  it('keeps designs within their workspace and roles', async () => {
    const project = await newProject();
    const file = await addFile(project.id);
    const frame = file.frames[0];
    const outsider = await registerUser(t.http, 'Outsider');
    // Someone else's workspace in the header or path: 403; a foreign id in one's own: 404.
    await outsider.agent.get(`${API}/projects/${project.id}/design`).set(org()).expect(403);
    await outsider.agent.get(connection()).expect(403);
    await outsider.agent
      .get(`${API}/projects/${project.id}/design`)
      .set('x-organization-id', outsider.orgId)
      .expect(404);
    await outsider.agent
      .get(`${API}/projects/${project.id}/design/frames/${frame?.id}/image/thumb`)
      .set('x-organization-id', outsider.orgId)
      .expect(404);

    const member = await registerUser(t.http, 'Member');
    const viewer = await registerUser(t.http, 'Viewer');
    for (const [user, role] of [
      [member, 'MEMBER'],
      [viewer, 'VIEWER'],
    ] as const) {
      await owner.agent
        .post(`${API}/organizations/${owner.orgId}/members`)
        .send({ email: user.email, role })
        .expect(201);
    }
    await viewer.agent.get(`${API}/projects/${project.id}/design`).set(org()).expect(200);
    await viewer.agent
      .post(`${files(project.id)}/${file.id}/sync`)
      .set(org())
      .expect(403);
    await member.agent
      .post(`${files(project.id)}/${file.id}/sync`)
      .set(org())
      .expect(202);
    await settled(project.id, file.id);
    await member.agent
      .put(`${files(project.id)}/${file.id}/frames`)
      .set(org())
      .send({ frameIds: [] })
      .expect(200);
    await member.agent
      .post(files(project.id))
      .set(org())
      .send({ link: figma.fileLink })
      .expect(403);
    await member.agent
      .delete(`${files(project.id)}/${file.id}`)
      .set(org())
      .expect(403);
    await member.agent.put(connection()).send({ token: TOKEN }).expect(403);
    await member.agent.delete(connection()).expect(403);
  });

  it('refuses more frames than allowed, and frames of another file', async () => {
    const project = await newProject();
    const file = await addFile(project.id);
    const max = (await design(project.id)).maxSelectedFrames;
    const tooMany = await owner.agent
      .put(`${files(project.id)}/${file.id}/frames`)
      .set(org())
      .send({ frameIds: Array.from({ length: max + 1 }, () => randomUUID()) })
      .expect(400);
    expect(tooMany.body.details[0]).toEqual({
      path: 'frameIds',
      message: `Choose at most ${max} frames`,
    });
    const other = await newProject();
    const foreign = (await addFile(other.id)).frames[0];
    const notHere = await owner.agent
      .put(`${files(project.id)}/${file.id}/frames`)
      .set(org())
      .send({ frameIds: [foreign?.id] })
      .expect(400);
    expect(notHere.body.details[0]).toMatchObject({ path: 'frameIds' });
  });

  it('removes a file with its frames and their stored renders', async () => {
    const project = await newProject();
    const file = await addFile(project.id);
    const storage = t.app.get<ArtifactStorage>(ARTIFACT_STORAGE);
    const render = designKey(project.id, file.id, randomUUID(), 'full');
    await storage.put(render, Buffer.from('render'), 'image/webp');
    await owner.agent
      .delete(`${files(project.id)}/${file.id}`)
      .set(org())
      .expect(204);
    expect(await t.prisma.figmaFrame.count({ where: { figmaFileId: file.id } })).toBe(0);
    expect((await design(project.id)).files).toEqual([]);
    expect(await storage.get(render)).toBeNull();
    await owner.agent
      .delete(`${files(project.id)}/${file.id}`)
      .set(org())
      .expect(404);
  });
});
