import type {
  AuditLogEntryDto,
  FigmaFileDto,
  Paginated,
  ProjectDesignDto,
  ProjectDto,
} from '@qa/core';
import { type MockFigma, renderFramePng } from '@qa/figma/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../src/common/storage/artifact-storage.js';
import { PlansService } from '../src/modules/plans/plans.service.js';
import {
  createFigmaApp,
  designOf,
  FIGMA_TOKEN,
  type FigmaApp,
  settledFile,
} from './helpers/figma-app.js';
import { resetState, type TestApp } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const picture = (width: number, height: number) =>
  renderFramePng({
    id: '1',
    name: 'Screen',
    page: 'Page',
    section: null,
    width,
    height,
    background: '#336699',
    nodes: [],
  });

describe('reference designs (P10-02)', () => {
  let stack: FigmaApp;
  let t: TestApp;
  let figma: MockFigma;
  let owner: TestUser;
  let project: ProjectDto;

  beforeAll(async () => {
    stack = await createFigmaApp();
    ({ t, figma } = stack);
  });
  afterAll(() => stack?.close());
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Olga Owner');
    project = await createProject(owner, 'https://store.example.com');
  });

  const org = () => ({ 'x-organization-id': owner.orgId });
  const at = (rest: string) => `${API}/projects/${project.id}/design/${rest}`;
  const design = () => designOf(owner, project.id);
  /** The mock's store design, read and ready. */
  const addDesign = async (): Promise<FigmaFileDto> => {
    await owner.agent
      .put(`${API}/organizations/${owner.orgId}/figma`)
      .send({ token: FIGMA_TOKEN })
      .expect(200);
    const { body } = await owner.agent
      .post(at('files'))
      .set(org())
      .send({ link: figma.fileLink })
      .expect(201);
    return settledFile(owner, project.id, (body as FigmaFileDto).id);
  };
  const upload = (place: string, body: Buffer | string, type = 'image/png') =>
    owner.agent
      .put(at(`references/${place}/screenshot?name=home.png`))
      .set(org())
      .set('content-type', type)
      .send(body);
  const placesOf = ({ references }: ProjectDesignDto) =>
    references.map(({ pageType, viewport, name }) => [pageType, viewport, name]).sort();

  it('suggests frames by name and width, and takes them all with one request for their pictures', async () => {
    const file = await addDesign();
    const before = await design();
    expect(before.references).toEqual([]);
    expect(before.viewports.map(({ name, width }) => [name, width])).toEqual([
      ['desktop', 1440],
      ['tablet', 768],
      ['mobile', 390],
    ]);
    const nameOf = (frameId: string) => file.frames.find(({ id }) => id === frameId)?.name;
    expect(
      before.suggestions.map(({ pageType, viewport, frameId }) => [
        pageType,
        viewport,
        nameOf(frameId),
      ]),
    ).toEqual([
      ['HOME', 'desktop', 'Home – Desktop'],
      ['HOME', 'mobile', 'Home – Mobile'],
      ['PRODUCT', 'desktop', 'Product – Desktop'],
    ]);

    const calls = figma.calls();
    const { body } = await owner.agent.post(at('references/suggestions')).set(org()).expect(200);
    const taken = body as ProjectDesignDto;
    expect(placesOf(taken)).toEqual([
      ['HOME', 'desktop', 'Home – Desktop'],
      ['HOME', 'mobile', 'Home – Mobile'],
      ['PRODUCT', 'desktop', 'Product – Desktop'],
    ]);
    expect(taken.suggestions).toEqual([]);
    expect(taken.references.every(({ hasImage }) => !hasImage)).toBe(true);
    expect(taken.files[0]?.status).toBe('PENDING');

    await settledFile(owner, project.id, file.id);
    const ready = await design();
    expect(ready.references.every(({ hasImage }) => hasImage)).toBe(true);
    expect(figma.calls().tier1 - calls.tier1).toBe(1);
    const [reference] = ready.references;
    const image = await owner.agent
      .get(at(`references/${reference?.id}/image/thumb`))
      .set(org())
      .expect(200);
    expect(image.headers['content-type']).toBe('image/webp');
  }, 90_000);

  it('compares with the frame chosen, which then stays chosen in its file', async () => {
    const file = await addDesign();
    const frame = file.frames.find(({ name }) => name === 'Old home');
    const put = (place: string, frameId = frame?.id) =>
      owner.agent
        .put(at(`references/${place}`))
        .set(org())
        .send({ frameId });
    const { body } = await put('SEARCH/tablet').expect(200);
    expect((body as ProjectDesignDto).references).toEqual([
      expect.objectContaining({
        pageType: 'SEARCH',
        viewport: 'tablet',
        source: { kind: 'FRAME', frameId: frame?.id },
        name: 'Old home',
        width: 1280,
        pageUrl: null,
      }),
    ]);
    await put('SEARCH/watch').expect(404);
    await put('PASSWORD/tablet').expect(400);
    await put('SEARCH/tablet', crypto.randomUUID()).expect(400);

    const { body: after } = await owner.agent
      .put(at(`files/${file.id}/frames`))
      .set(org())
      .send({ frameIds: [] })
      .expect(200);
    const selected = (after as FigmaFileDto).frames.filter((each) => each.selected);
    expect(selected.map(({ name }) => name)).toEqual(['Old home']);

    // The frame goes, and the reference with it.
    await owner.agent
      .delete(at(`files/${file.id}`))
      .set(org())
      .expect(204);
    expect((await design()).references).toEqual([]);
  });

  it('takes an uploaded screenshot instead, and only a picture', async () => {
    const storage = t.app.get<ArtifactStorage>(ARTIFACT_STORAGE);
    const { body } = await upload('HOME/desktop', picture(1440, 1800)).expect(200);
    const [reference] = (body as ProjectDesignDto).references;
    expect(reference).toMatchObject({
      source: { kind: 'SCREENSHOT' },
      name: 'home.png',
      width: 1440,
      height: 1800,
      hasImage: true,
    });
    await owner.agent
      .get(at(`references/${reference?.id}/image/full`))
      .set(org())
      .expect(200);
    const row = await t.prisma.designReference.findFirstOrThrow();
    expect(row.imageKey).toContain(project.id);

    const refusal = async (...args: Parameters<typeof upload>) =>
      (await upload(...args).expect(400)).body.details[0];
    expect(await refusal('HOME/mobile', 'not a picture')).toEqual({
      path: 'file',
      message: 'This file can’t be read as a picture',
    });
    expect((await refusal('HOME/mobile', picture(40, 40))).message).toContain('40 pixels wide');
    expect((await refusal('HOME/mobile', '{"a":1}', 'application/json')).message).toContain('PNG');
    // A small file, but it would unpack to a quarter of a gigabyte.
    expect((await refusal('HOME/mobile', picture(16_000, 4_000))).message).toContain(
      '64 million pixels',
    );
    const { designScreenshotMaxBytes } = t.app.get(APP_CONFIG);
    await upload('HOME/mobile', Buffer.alloc(designScreenshotMaxBytes + 1)).expect(413);

    await owner.agent.delete(at('references/HOME/desktop')).set(org()).expect(200);
    expect(await storage.get(row.imageKey ?? '')).toBeNull();
    await owner.agent.delete(at('references/HOME/desktop')).set(org()).expect(404);
    const log = (await owner.agent.get(`${API}/organizations/${owner.orgId}/audit-log`).expect(200))
      .body as Paginated<AuditLogEntryDto>;
    expect(log.items.slice(0, 2).map(({ action, detail }) => [action, detail])).toEqual([
      ['design.reference_removed', 'Store · home · desktop'],
      ['design.reference_set', 'Store · home · desktop · home.png'],
    ]);
  });

  it('remembers which page of a kind is compared', async () => {
    const page = (pageUrl: string | null, pageType = 'PRODUCT') =>
      owner.agent
        .put(at(`pages/${pageType}`))
        .set(org())
        .send({ pageUrl });
    const product = 'https://store.example.com/products/linen-shirt';
    expect((await page(product).expect(400)).body.details[0].message).toContain('Choose a design');
    await upload('PRODUCT/desktop', picture(1440, 900)).expect(200);
    await page('https://elsewhere.example.org/').expect(400);
    await page('javascript:alert(1)').expect(400);
    await page(product).expect(200);
    // It holds for every screen size, also one added later.
    await upload('PRODUCT/mobile', picture(390, 900)).expect(200);
    expect((await design()).references.map(({ pageUrl }) => pageUrl)).toEqual([product, product]);
    const { body } = await page(null).expect(200);
    expect((body as ProjectDesignDto).references.every(({ pageUrl }) => pageUrl === null)).toBe(
      true,
    );
  });

  it('is part of plans with design comparison, and open to members of the workspace only', async () => {
    await upload('HOME/desktop', picture(1440, 900)).expect(200);
    const viewer = await registerUser(t.http, 'Vera Viewer');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: viewer.email, role: 'VIEWER' })
      .expect(201);
    const { references } = (
      await viewer.agent.get(`${API}/projects/${project.id}/design`).set(org()).expect(200)
    ).body as ProjectDesignDto;
    await viewer.agent.delete(at('references/HOME/desktop')).set(org()).expect(403);
    const outsider = await registerUser(t.http, 'Otto Outsider');
    const foreign = { 'x-organization-id': outsider.orgId };
    const image = at(`references/${references[0]?.id}/image/thumb`);
    await outsider.agent.get(image).set(foreign).expect(404);
    await outsider.agent.delete(at('references/HOME/desktop')).set(foreign).expect(404);

    await t.app.get(PlansService).assign(owner.orgId, 'STARTER');
    expect((await upload('HOME/mobile', picture(390, 900)).expect(403)).body.errorCode).toBe(
      'PLAN_LIMIT',
    );
    // What is there stays, and can be removed.
    await owner.agent.delete(at('references/HOME/desktop')).set(org()).expect(200);
  });
});
