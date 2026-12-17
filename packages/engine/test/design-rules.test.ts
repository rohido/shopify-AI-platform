import type { DesignComparison, EvidenceItem, LayoutFacts, PageAppearance } from '@qa/core';
import { describe, expect, it } from 'vitest';
import {
  type DesignFacts,
  designDifferences,
  factsOf,
  findRule,
  mergeTokens,
  runRules,
  tokensOf,
  type UiAuditInput,
  type UiCapture,
  uiFacts,
} from '../src/index.js';
import * as D from '../src/ui/design-rules.js';
import { changed, designOf, HOME, type Piece, pageOf, restyled, STORE } from './design-builders.js';

const DESKTOP = { name: 'desktop', width: 1440, height: 900 };
const layout = (width: number): LayoutFacts => ({
  viewport: { width, height: 900, dpr: 1 },
  scrollWidth: width,
  scrollHeight: 2000,
  overflowing: [],
  obscuredControls: [],
  masks: [],
  captureVersion: 1,
  clippedText: [],
  smallTargets: [],
  smallText: [],
  images: [],
});

let seq = 0;
function capture(appearance: PageAppearance, design: UiCapture['design'] = null): UiCapture {
  seq += 1;
  return {
    id: `cap-${seq}`,
    testRunId: 'run-1',
    pageUrl: `https://demo-store.com/pages/p-${seq}`,
    pageType: 'HOME',
    viewport: DESKTOP,
    layout: layout(DESKTOP.width),
    error: null,
    screenshot: { width: DESKTOP.width, height: 2000 },
    visual: null,
    appearance,
    design,
  };
}

const reference = (kind: 'FRAME' | 'SCREENSHOT'): DesignComparison['reference'] => ({
  kind,
  name: kind === 'FRAME' ? 'Home – Desktop' : 'home.png',
  pageType: 'HOME',
  width: 1440,
  height: 2000,
});
const picture = (changedRatio: number) => ({
  changedRatio,
  comparedRatio: 0.9,
  width: 1440,
  height: 2000,
});

function againstFrame(page: readonly Piece[], frame = designOf(HOME)): UiCapture {
  const appearance = pageOf(page);
  const facts: DesignFacts = factsOf({
    frame,
    pageType: 'HOME',
    appearance,
    screen: DESKTOP,
    pageHeight: 2000,
  });
  return capture(appearance, {
    facts,
    comparison: {
      reference: reference('FRAME'),
      problem: null,
      texts: facts.texts,
      alike: facts.alike,
      differences: designDifferences(facts, {}),
      picture: picture(0.2),
    },
  });
}
function againstScreenshot(changedRatio: number | null): UiCapture {
  return capture(pageOf(STORE), {
    facts: null,
    comparison: {
      reference: reference('SCREENSHOT'),
      problem: null,
      texts: null,
      alike: true,
      differences: [],
      picture: changedRatio === null ? null : picture(changedRatio),
    },
  });
}

const TOKENS = tokensOf([designOf(HOME)]);
const input = (
  captures: UiCapture[],
  design: UiAuditInput['design'] = { tokens: TOKENS },
): UiAuditInput => ({ captures, now: '2026-12-15T10:00:00Z', design });
const run = (
  rule: (typeof D)['designTypography'],
  data: UiAuditInput,
  options?: Record<string, unknown>,
) => {
  const { executions, findings } = runRules(
    [rule],
    data,
    options ? { [rule.id]: { options } } : {},
  );
  return { execution: executions[0], findings: findings.map(({ finding }) => finding) };
};
const tableOf = (evidence: readonly EvidenceItem[] | undefined) =>
  evidence?.find((item) => item.kind === 'table');

describe('design rules (P10-03)', () => {
  it('report one finding per page and screen, with everything that differs', () => {
    let page = changed(STORE, 'Best sellers', restyled({ fontSize: 24 }));
    for (const name of ['Shop', 'About', 'Contact', 'Demo Shop']) {
      page = changed(page, name, restyled({ fontFamily: 'Arial' }));
    }
    const built = againstFrame(STORE);
    const off = againstFrame(page);
    const { execution, findings } = run(D.designTypography, input([built, off]));
    expect(execution).toMatchObject({ status: 'EXECUTED', applicable: 2, failed: 1 });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      entityKey: `${off.pageUrl} @desktop`,
      pageUrl: off.pageUrl,
      detail: '5 texts: font, size',
    });
    const evidence = findings[0]?.evidence;
    expect(tableOf(evidence)).toMatchObject({
      label: 'Compared with “Home – Desktop”',
      columns: ['Where', 'What', 'Design', 'Page'],
      rows: [
        ['“Demo Shop”, “Shop”, “About” and 1 more', 'Font', 'Inter', 'Arial'],
        ['“Best sellers”', 'Size', '32 px', '24 px'],
      ],
    });
    expect(evidence?.map(({ kind }) => kind)).toEqual(['screenshot', 'table', 'design_diff']);
    expect(evidence?.[0]).toMatchObject({ captureId: off.id });
    expect(evidence?.[0]?.kind === 'screenshot' && evidence[0].boxes).toHaveLength(5);
  });

  it('mark what is missing where it should be', () => {
    const { findings } = run(
      D.designMissing,
      input([againstFrame(changed(STORE, 'Size guide', () => null))]),
    );
    const [shot] = findings[0]?.evidence ?? [];
    expect(shot?.kind === 'screenshot' && shot.boxes).toEqual([
      { x: 40, y: 1796, width: 80, height: 24, label: '“Size guide” Text: shown → missing' },
    ]);
  });

  it('have nothing to judge in audits that don’t compare', () => {
    for (const rule of Object.values(D).filter((value) => typeof value === 'object')) {
      if ('evaluate' in rule) {
        const outcome = rule.evaluate(input([againstFrame(STORE)], null));
        expect(outcome, rule.id).toMatchObject({ applicable: 0, findings: [], partial: true });
        expect(outcome.checked, rule.id).toBeUndefined();
        expect(findRule(rule.id)).toBeDefined();
      }
    }
  });

  it('settle pages whose reference was taken away, not those that couldn’t be compared', () => {
    const compared = againstFrame(STORE);
    const without = capture(pageOf(STORE));
    const failed = againstFrame(STORE);
    const broken: UiCapture = {
      ...failed,
      design: failed.design ? { ...failed.design, facts: null } : null,
    };
    const { execution } = run(D.designTypography, input([compared, without, broken]));
    expect([...(execution?.checked ?? [])]).toEqual([
      `${compared.pageUrl} @desktop`,
      `${without.pageUrl} @desktop`,
    ]);
  });

  it('say when a frame shows something else, instead of listing everything', () => {
    const frame = designOf([
      { kind: 'text', text: 'Returns and refunds', box: [40, 100, 400, 40] },
      { kind: 'text', text: 'Thirty days to think about it', box: [40, 200, 400, 24] },
      { kind: 'text', text: 'Start a return', box: [40, 300, 200, 24] },
      { kind: 'text', text: 'Contact', box: [40, 500, 200, 24] },
      { kind: 'text', text: 'Damaged on arrival', box: [40, 400, 200, 24] },
    ]);
    const data = input([againstFrame(STORE, frame)]);
    const { execution, findings } = run(D.designUnlike, data);
    expect(execution?.failed).toBe(0);
    expect(findings[0]).toMatchObject({
      title: expect.stringContaining('little in common with “Home – Desktop”'),
      detail: '1 of 5 texts found',
    });
    expect(run(D.designMissing, data)).toMatchObject({
      execution: { applicable: 0 },
      findings: [],
    });
  });

  it('judge an uploaded screenshot by its pixels, within the project’s tolerance', () => {
    const data = input([
      againstScreenshot(0.08),
      againstScreenshot(0.31),
      againstScreenshot(null),
      againstFrame(STORE),
    ]);
    const { execution, findings } = run(D.designScreenshot, data);
    expect(execution).toMatchObject({ applicable: 2, failed: 1 });
    expect(execution?.checked.size).toBe(3);
    expect(findings[0]).toMatchObject({
      detail: '31% of pixels differ (tolerance 15%)',
      evidence: [{ kind: 'design_diff', changedRatio: 0.31 }],
    });
    expect(run(D.designScreenshot, data, { maxChangedPercent: 40 }).findings).toEqual([]);
  });

  it('list colors and sizes of the store that no frame has, once for the store', () => {
    const odd = (color: string, fontSize: number, times: number): Piece[] =>
      Array.from({ length: times }, (_, index) => ({
        kind: 'text',
        text: `Review ${index + 1}`,
        box: [40, 1850 + index * 24, 200, 24],
        style: { color, fontSize },
      }));
    const data = input([
      capture(pageOf([...STORE, ...odd('#ff5a1f', 13, 4)])),
      capture(pageOf([...STORE, ...odd('#ff5a1f', 13, 2), ...odd('#00aa55', 21, 1)])),
    ]);
    const palette = run(D.designOffPalette, data);
    expect(palette.findings).toHaveLength(1);
    expect(palette.findings[0]).toMatchObject({
      entityKey: 'design-palette',
      detail: '1 color: #ff5a1f',
    });
    expect(tableOf(palette.findings[0]?.evidence)?.rows).toEqual([
      ['#ff5a1f', expect.stringMatching(/^#/), '6 elements on 2 pages', '“Review 1”'],
    ]);
    const scale = run(D.designOffScale, data);
    expect(tableOf(scale.findings[0]?.evidence)?.rows).toEqual([
      ['13 px', '16 px', '6 elements on 2 pages', '“Review 1”'],
    ]);
    // Rare ones count when a project wants them to.
    expect(
      tableOf(run(D.designOffScale, data, { minUses: 1 }).findings[0]?.evidence)?.rows,
    ).toHaveLength(2);
  });

  it('find the store’s own colors and sizes in the design, translucent ones included', () => {
    const page = changed(STORE, 'Best sellers', restyled({ color: '#111111bf' }));
    const data = input([capture(pageOf(page))]);
    for (const rule of [D.designOffPalette, D.designOffScale]) {
      const { execution, findings } = run(rule, data, { minUses: 1 });
      expect(findings).toEqual([]);
      expect(execution?.checked.size).toBe(1);
    }
  });

  it('don’t hold a store to a frame with a few words', () => {
    const tokens = tokensOf([designOf(HOME.slice(0, 3))]);
    const { execution } = run(D.designOffPalette, input([capture(pageOf(STORE))], { tokens }));
    expect(execution).toMatchObject({ status: 'NOT_APPLICABLE', partial: false });
    expect([...(execution?.checked ?? [])]).toEqual(['design-palette']);
    const merged = mergeTokens([tokens, TOKENS, TOKENS]);
    expect(merged.fontSizes).toEqual([16, 24, 32, 48]);
    expect(merged.texts).toBe(tokens.texts + 2 * TOKENS.texts);
  });

  it('count compared screens for the module’s dashboard', () => {
    const data = input([
      againstFrame(STORE),
      againstFrame(changed(STORE, 'Size guide', () => null)),
      againstScreenshot(0.02),
      capture(pageOf(STORE)),
    ]);
    expect(uiFacts(data, 10).design).toEqual({ compared: 3, differing: 1 });
    expect(uiFacts({ ...data, design: null }, 10).design).toBeNull();
  });
});
