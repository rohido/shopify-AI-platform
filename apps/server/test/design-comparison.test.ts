import { type FixtureShop, startFixtureShop } from '@qa/browser/testing';
import type {
  DesignComparison,
  EvidenceItem,
  FigmaFileDto,
  ModuleResultsDto,
  ProjectDto,
  TestRunDetailDto,
  UiCaptureDetailDto,
  UiCaptureDto,
} from '@qa/core';
import { renderFramePng } from '@qa/figma/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFigmaApp, FIGMA_TOKEN, type FigmaApp, settledFile } from './helpers/figma-app.js';
import { type TestApp, waitFor } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const SITE = 'designed-store.com';
const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

/** Each difference in one line: elements, then what changed. */
const lines = (comparison: DesignComparison | null | undefined, aspect: string) =>
  (comparison?.differences ?? [])
    .filter((difference) => difference.aspect === aspect)
    .map(
      ({ elements, changes }) =>
        `${elements.map(({ label }) => label).join(', ')}: ${changes
          .map(({ property, design, page }) => `${property} ${design} → ${page}`)
          .join('; ')}`,
    );

describe('a store next to its design (P10-03)', () => {
  let shop: FixtureShop;
  let stack: FigmaApp;
  let t: TestApp;
  let owner: TestUser;
  let project: ProjectDto;
  let runs: string[] = [];

  const org = () => ({ 'x-organization-id': owner.orgId });
  const at = (rest: string) => `${API}/projects/${project.id}/design/${rest}`;
  const audit = async (configuration: Record<string, unknown> = {}): Promise<string> => {
    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({
        modules: ['UI'],
        configuration: {
          samplesPerPageType: 1,
          maxSampledPages: 4,
          includeExternalLinks: false,
          viewports: VIEWPORTS,
          ...configuration,
        },
      })
      .expect(202);
    const { id } = started.body as { id: string };
    const run = await waitFor(
      async () => {
        const { body } = await owner.agent.get(`${API}/test-runs/${id}`).set(org());
        const detail = body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(detail.status) ? detail : undefined;
      },
      { timeoutMs: 120_000 },
    );
    expect(run.status).toBe('COMPLETED');
    runs = [...runs, id];
    return id;
  };
  const capturesOf = async (runId: string) =>
    (await owner.agent.get(`${API}/test-runs/${runId}/ui-captures`).set(org()).expect(200))
      .body as UiCaptureDto[];
  const find = (captures: UiCaptureDto[], path: string, viewport: string) =>
    captures.find(
      (capture) => new URL(capture.pageUrl).pathname === path && capture.viewport === viewport,
    );
  const detailOf = async (runId: string, captureId: string | undefined) =>
    (
      await owner.agent
        .get(`${API}/test-runs/${runId}/ui-captures/${captureId}`)
        .set(org())
        .expect(200)
    ).body as UiCaptureDetailDto;
  /** Design issues by page, screen and rule, with their status. */
  const issues = async () =>
    new Map(
      (
        await t.prisma.issue.findMany({
          where: { projectId: project.id, ruleId: { startsWith: 'ui.design.' } },
          select: { ruleId: true, entityKey: true, status: true },
        })
      ).map(({ ruleId, entityKey, status }) => [
        `${entityKey.replace(`http://${SITE}`, '')} ${ruleId.replace('ui.design.', '')}`,
        status,
      ]),
    );

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: SITE });
    stack = await createFigmaApp({ [SITE]: { host: shop.address, port: shop.port } });
    t = stack.t;
    owner = await registerUser(t.http, 'Olga Owner');
    project = await createProject(owner, `http://${SITE}`);
    await owner.agent
      .put(`${API}/organizations/${owner.orgId}/figma`)
      .send({ token: FIGMA_TOKEN })
      .expect(200);
    const { body } = await owner.agent
      .post(at('files'))
      .set(org())
      .send({ link: stack.figma.shopFileLink })
      .expect(201);
    const { id } = body as FigmaFileDto;
    await settledFile(owner, project.id, id);
    await owner.agent.post(at('references/suggestions')).set(org()).expect(200);
    await owner.agent
      .put(at('pages/PRODUCT'))
      .set(org())
      .send({ pageUrl: `http://${SITE}/products/linen-shirt` })
      .expect(200);
    // The cart has no frame: somebody uploaded a picture of another page.
    await owner.agent
      .put(at('references/CART/desktop/screenshot?name=cart.png'))
      .set(org())
      .set('content-type', 'image/png')
      .send(
        renderFramePng({
          id: '1',
          name: 'Cart',
          page: 'Page',
          section: null,
          width: 1440,
          height: 900,
          background: '#336699',
          nodes: [],
        }),
      )
      .expect(200);
    await settledFile(owner, project.id, id);
  }, 120_000);
  afterAll(async () => {
    await stack?.close();
    await shop?.close();
  });

  it('shows where each page differs from its frame, without asking Figma for anything', async () => {
    const calls = stack.figma.calls();
    const runId = await audit();
    expect(stack.figma.calls()).toEqual(calls);
    const captures = await capturesOf(runId);

    const home = find(captures, '/', 'desktop');
    expect(home?.design).toMatchObject({
      name: 'Home – Desktop',
      problem: null,
      alike: true,
      hasPicture: true,
    });
    const { design, findings } = await detailOf(runId, home?.id);
    expect(design).toMatchObject({
      reference: { kind: 'FRAME', pageType: 'HOME', width: 1440 },
      texts: { found: 16, of: 18 },
    });
    expect(lines(design, 'MISSING')).toEqual([
      '“Free shipping on orders over $100”: Text shown → missing',
      '“View all products”: Button shown → missing',
    ]);
    expect(lines(design, 'TYPOGRAPHY')).toEqual(
      expect.arrayContaining([
        '“Shop”, “Help”, “About”, “Cart”: Weight 500 → 400',
        '“Fixture Shop”: Size 40 px → 32 px',
      ]),
    );
    expect(lines(design, 'COLORS')).toContainEqual(
      expect.stringContaining('Text color #666666 → #1a1a1a'),
    );
    expect(lines(design, 'BOXES')).toEqual(['“Sign up”: Corners fully round → 6 px']);
    expect(lines(design, 'PICTURES')).toEqual([
      'Picture “Product photo”, Picture “Product photo”, Picture “Product photo”: Size 222 × 296 px → 222 × 222 px',
    ]);
    expect(lines(design, 'ADDITIONAL')).toEqual(['“Cart”: Button not there → shown']);

    // The same as findings, each with its boxes and a table of design and page.
    const missing = findings.find(({ ruleId }) => ruleId === 'ui.design.missing');
    expect(missing).toMatchObject({ detail: '2 elements: text, button' });
    expect(missing?.boxes).toHaveLength(2);
    const { evidence } = await t.prisma.issueOccurrence.findFirstOrThrow({
      where: { issueId: missing?.issueId ?? '' },
    });
    expect((evidence as unknown as EvidenceItem[]).map(({ kind }) => kind)).toEqual([
      'screenshot',
      'table',
      'design_diff',
    ]);

    // Phones have a frame of their own, drawn 375 px wide: so wide is the screen it is compared with.
    const phone = await detailOf(runId, find(captures, '/', 'mobile')?.id);
    expect(phone.capture).toMatchObject({ width: 375, height: 844 });
    expect(lines(phone.design, 'PICTURES')).toEqual([]);
    expect(find(captures, '/products/linen-shirt', 'mobile')).toMatchObject({ width: 390 });
    expect(lines(phone.design, 'TYPOGRAPHY')).toContainEqual(
      '“Fixture Shop”: Size 28 px → 32 px; Line height 36 px → 48 px',
    );
    // A design may name the page that shows it.
    const product = await detailOf(runId, find(captures, '/products/linen-shirt', 'desktop')?.id);
    expect(lines(product.design, 'BOXES')).toEqual(['“Add to cart”: Width 240 px → 117 px']);
    expect(find(captures, '/products/linen-shirt', 'mobile')?.design).toBeNull();

    // A picture is judged as a whole.
    const cart = await detailOf(runId, find(captures, '/cart', 'desktop')?.id);
    expect(cart.design).toMatchObject({
      reference: { kind: 'SCREENSHOT', name: 'cart.png' },
      texts: null,
      differences: [{ aspect: 'SCREENSHOT' }],
    });
    expect(cart.findings.map(({ ruleId }) => ruleId)).toEqual(['ui.design.screenshot']);

    const results = (
      await owner.agent.get(`${API}/test-runs/${runId}/results/UI`).set(org()).expect(200)
    ).body as ModuleResultsDto;
    expect(results.facts[0]).toMatchObject({ kind: 'UI', design: { compared: 4, differing: 4 } });

    const exported = await owner.agent
      .get(`${API}/test-runs/${runId}/ui-captures/export`)
      .set(org())
      .buffer(true)
      .expect(200);
    expect(String(exported.text)).toContain('Home – Desktop');
  }, 180_000);

  it('keeps the design laid over the page, for members of the workspace only', async () => {
    const runId = runs[0] ?? '';
    const home = find(await capturesOf(runId), '/', 'desktop');
    const image = (variant: string) =>
      `${API}/test-runs/${runId}/ui-captures/${home?.id}/image/${variant}`;
    for (const variant of ['design', 'design-diff']) {
      const { headers } = await owner.agent.get(image(variant)).set(org()).expect(200);
      expect(headers['content-type']).toBe('image/webp');
    }
    const stranger = await registerUser(t.http, 'Stranger');
    await stranger.agent
      .get(image('design'))
      .set({ 'x-organization-id': stranger.orgId })
      .expect(404);
    const tablet = find(await capturesOf(runId), '/products/linen-shirt', 'mobile');
    await owner.agent
      .get(`${API}/test-runs/${runId}/ui-captures/${tablet?.id}/image/design`)
      .set(org())
      .expect(404);
  });

  it('leaves its issues alone when an audit doesn’t compare, and closes those without a design', async () => {
    const before = await issues();
    expect(before.get('/ @desktop missing')).toBe('OPEN');
    expect(before.get('/cart @desktop screenshot')).toBe('OPEN');

    const skipped = await capturesOf(await audit({ enableFigmaComparison: false }));
    expect(skipped.every(({ design }) => design === null)).toBe(true);
    // The phone screen is the project's again: not a change of the store's against the last picture.
    expect(find(skipped, '/', 'mobile')).toMatchObject({ width: 390, visual: null });
    expect(find(skipped, '/', 'desktop')?.visual).toMatchObject({ changedRatio: 0 });
    expect(await issues()).toEqual(before);

    // Tolerances and switched-off checks of the project hold, masked regions are left out.
    for (const place of ['CART/desktop', 'HOME/mobile']) {
      await owner.agent
        .delete(at(`references/${place}`))
        .set(org())
        .expect(200);
    }
    const runId = await audit({
      maskSelectors: ['header', 'not a selector['],
      rules: {
        'ui.design.typography': { options: { sizePx: 10, weight: 50 } },
        'ui.design.additional': { enabled: false },
      },
    });
    const after = await issues();
    expect(after.get('/cart @desktop screenshot')).toBe('VERIFIED');
    expect(after.get('/ @mobile typography')).toBe('VERIFIED');
    expect(after.get('/ @desktop missing')).toBe('OPEN');
    const { design } = await detailOf(runId, find(await capturesOf(runId), '/', 'desktop')?.id);
    expect(lines(design, 'TYPOGRAPHY').join()).not.toContain('40 px');
    expect(lines(design, 'ADDITIONAL')).toEqual([]);
    expect(lines(design, 'MISSING').join()).toContain('“About”');
  }, 240_000);

  it('says why a page couldn’t be compared', async () => {
    await owner.agent
      .put(at('pages/PRODUCT'))
      .set(org())
      .send({ pageUrl: `http://${SITE}/products/sold-out-long-ago` })
      .expect(200);
    const before = (await issues()).get('/products/linen-shirt @desktop boxes');
    const captures = await capturesOf(await audit({ maxSampledPages: 2 }));
    const gone = find(captures, '/products/sold-out-long-ago', 'desktop');
    expect(gone).toMatchObject({
      httpStatus: 404,
      design: {
        problem: 'The page answered with an error (404)',
        differences: 0,
        hasPicture: false,
      },
    });
    expect((await issues()).get('/products/linen-shirt @desktop boxes')).toBe(before);
  }, 180_000);
});
