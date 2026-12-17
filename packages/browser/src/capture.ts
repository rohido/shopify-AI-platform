import type { PageAppearance } from '@qa/core';
import type { StoreHeaders } from '@qa/crawler';
import type { Browser, Page } from 'playwright-core';
import { collectAppearance, usableSelectors } from './appearance.js';
import type { AssetCache } from './asset-cache.js';
import { closedError, gotoUnblocked, StoreBlockedError } from './blocked.js';
import type { HostGate, WaitOptions } from './host-gate.js';
import { inPage } from './page-tools.js';
import { collectLayout, fileDimensions, type LayoutFacts } from './probe.js';
import { emptyLog, openSession, type SessionLog, type ViewportSpec } from './session.js';
import {
  DYNAMIC_SELECTORS,
  dismissOverlays,
  holdStill,
  SUGGESTED_SELECTORS,
  stabilize,
} from './stabilize.js';
import { within } from './within.js';

/** How long one capture may take. Loading has a limit of its own; a page that never lets go has none. */
const CAPTURE_MS = 2 * 60_000;

/**
 * Goes up with every change that makes the picture of an unchanged page look different, or end somewhere
 * else: baselines from before are replaced then, instead of everything counting as changed. 2 since
 * pages that scroll inside an element are laid out in full and nothing is painted over, 3 since pages
 * are scrolled back up step by step and held still (2026-12-17).
 */
export const CAPTURE_VERSION = 3;

export interface CaptureOptions {
  url: string;
  viewport: ViewportSpec;
  /** The session's egress proxy (see `SessionOptions.proxyUrl`). */
  proxyUrl: string;
  isAllowedHost: (host: string) => boolean;
  userAgent: string;
  cookies?: { name: string; value: string; url: string }[];
  /** Extra cookie-banner/popup selectors to click away (project setting). */
  dismissSelectors?: readonly string[];
  /** Extra regions to leave out of comparisons (project setting); invalid selectors are skipped. */
  maskSelectors?: readonly string[];
  /** Also read how texts, boxes and pictures look, for a comparison with a design (P10-03). */
  appearance?: boolean;
  /** Screenshots stop at this height (CSS px): storage stays bounded and 2× captures stay under WebP's 16,383 px limit. */
  maxHeight?: number;
  timeoutMs?: number;
  /** How long the whole capture may take, waits for the store and for other sessions aside. */
  limitMs?: number;
  /** Shared per-host politeness (see `HostGate`). */
  gate?: HostGate;
  /** Told when the capture waits for the store to let the audit back in (P9-08). */
  wait?: WaitOptions;
  /** The store's own headers for its requests (see `SessionOptions.storeHeaders`). */
  storeHeaders?: StoreHeaders;
  /** Shared static-file cache (see `AssetCache`). */
  assetCache?: AssetCache;
  /** Pages shared between the viewports of one URL (see `SessionOptions.documentCache`). */
  documentCache?: AssetCache;
}

export interface CaptureResult {
  url: string;
  finalUrl: string | null;
  status: number | null;
  viewport: ViewportSpec;
  layout: LayoutFacts | null;
  /** When asked for; what lies in a region left out is missing. */
  appearance: PageAppearance | null;
  /** Full-page PNG, cut at `maxHeight`; `layout.masks` says what changes in it by itself. */
  screenshot: Buffer | null;
  fullHeight: number | null;
  log: SessionLog;
  error: string | null;
  durationMs: number;
}

/**
 * One page × viewport (P5-01–P5-04). When the store refuses the audit meanwhile (this capture or
 * another session), the capture is taken again once the store may be contacted; when it keeps
 * refusing, the page comes back as blocked. Never throws — failures come back as `error`.
 */
export async function capturePage(
  browser: Browser,
  options: CaptureOptions,
): Promise<CaptureResult> {
  const { gate } = options;
  if (!gate) {
    return captureOnce(browser, options);
  }
  const host = new URL(options.url).hostname;
  let refused: CaptureResult | null = null;
  while (await gate.open(host, options.wait)) {
    const before = gate.blocks(host);
    const result = await captureOnce(browser, options);
    if (gate.blocks(host) === before) {
      return result;
    }
    // Taken while the store was closing, even a finished capture may miss half its files.
    refused = result.error === null ? null : result;
  }
  if (refused) {
    return refused;
  }
  return notCaptured(
    { url: options.url, viewport: options.viewport, log: emptyLog() },
    closedError(gate.closed(host)),
    0,
  );
}

/** What a capture that couldn't be taken returns: its reason, and nothing to measure. */
function notCaptured(
  base: Pick<CaptureResult, 'url' | 'viewport' | 'log'>,
  error: unknown,
  durationMs: number,
): CaptureResult {
  return {
    ...base,
    finalUrl: null,
    status: error instanceof StoreBlockedError && error.reason.includes('429') ? 429 : null,
    layout: null,
    appearance: null,
    screenshot: null,
    fullHeight: null,
    error:
      error instanceof StoreBlockedError
        ? `${error.message}; UI checks skipped`
        : error instanceof Error
          ? (error.message.split('\n')[0]?.slice(0, 300) ?? 'Capture failed')
          : 'Capture failed',
    durationMs,
  };
}

type Seen = Pick<
  CaptureResult,
  'finalUrl' | 'status' | 'layout' | 'appearance' | 'screenshot' | 'fullHeight'
>;

/** One try in a fresh context. A page that keeps the browser busy for ever is given up. */
async function captureOnce(browser: Browser, options: CaptureOptions): Promise<CaptureResult> {
  const session = await openSession(browser, {
    viewport: options.viewport,
    proxyUrl: options.proxyUrl,
    isAllowedHost: options.isAllowedHost,
    userAgent: options.userAgent,
    ...(options.cookies ? { cookies: options.cookies } : {}),
    ...(options.gate ? { gate: options.gate } : {}),
    ...(options.assetCache ? { assetCache: options.assetCache } : {}),
    ...(options.documentCache ? { documentCache: options.documentCache } : {}),
    ...(options.storeHeaders ? { storeHeaders: options.storeHeaders } : {}),
  });
  // From here on: a wait for other sessions is no time of the page's.
  const started = performance.now();
  const took = () => Math.round(performance.now() - started);
  const base = { url: options.url, viewport: options.viewport, log: session.log };
  const limitMs = options.limitMs ?? CAPTURE_MS;
  try {
    const seen = await within(
      limitMs,
      look(session.page, options),
      `The page kept the browser busy for ${Math.round(limitMs / 1000)} seconds and was given up`,
    );
    return { ...base, ...seen, error: null, durationMs: took() };
  } catch (error) {
    // A blocked page is never measured: its layout is the challenge page's, not the store's.
    return notCaptured(base, error, took());
  } finally {
    await session.close().catch(() => undefined);
  }
}

/** Loads the page, closes popups, stabilizes, holds it still, measures it and takes the screenshot. */
async function look(page: Page, options: CaptureOptions): Promise<Seen> {
  const maxHeight = options.maxHeight ?? 8_000;
  page.setDefaultTimeout(options.timeoutMs ?? 30_000);
  const response = await gotoUnblocked(page, options.url, options.gate);
  await dismissOverlays(page, options.dismissSelectors);
  await stabilize(page, { unrolled: true });
  await dismissOverlays(page, options.dismissSelectors);
  const leftOut = await page.evaluate(usableSelectors, [...(options.maskSelectors ?? [])]);
  await holdStill(page);
  const measured = await inPage(page, collectLayout, {
    changing: [...DYNAMIC_SELECTORS, ...leftOut],
    suggested: SUGGESTED_SELECTORS,
  });
  const files = await page.evaluate(
    fileDimensions,
    measured.images.flatMap((image) => (image.broken || image.src === '' ? [] : [image.src])),
  );
  // Rules compare file pixels with the drawn size; srcset images report CSS-scaled values.
  const layout = {
    ...measured,
    captureVersion: CAPTURE_VERSION,
    images: measured.images.map((image) => {
      const file = files[image.src];
      return file ? { ...image, naturalWidth: file[0], naturalHeight: file[1] } : image;
    }),
  };
  const appearance = options.appearance
    ? await inPage(page, collectAppearance, { ignore: leftOut })
    : null;
  const fullHeight = layout.scrollHeight;
  const screenshot = await page.screenshot({
    type: 'png',
    fullPage: true,
    clip: {
      x: 0,
      y: 0,
      width: options.viewport.width,
      height: Math.max(1, Math.min(fullHeight, maxHeight)),
    },
    animations: 'disabled',
    caret: 'hide',
  });
  return {
    finalUrl: page.url(),
    status: response?.status() ?? null,
    layout,
    appearance,
    screenshot,
    fullHeight,
  };
}
