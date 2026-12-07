import type { Browser } from 'playwright-core';
import type { AssetCache } from './asset-cache.js';
import { gotoUnblocked, StoreBlockedError } from './blocked.js';
import type { HostGate } from './host-gate.js';
import { collectLayout, fileDimensions, type LayoutFacts } from './probe.js';
import { openSession, type SessionLog, type ViewportSpec } from './session.js';
import { dismissOverlays, dynamicRegions, stabilize } from './stabilize.js';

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
  /** Extra dynamic regions to mask in screenshots (project setting). */
  maskSelectors?: readonly string[];
  /** Screenshots stop at this height (CSS px): storage stays bounded and 2× captures stay under WebP's 16,383 px limit. */
  maxHeight?: number;
  timeoutMs?: number;
  /** Shared per-host politeness (see `HostGate`). */
  gate?: HostGate;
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
  /** Full-page PNG (masked dynamic regions), cut at `maxHeight`. */
  screenshot: Buffer | null;
  fullHeight: number | null;
  log: SessionLog;
  error: string | null;
  durationMs: number;
}

/**
 * One page × viewport (P5-01–P5-04): load in a fresh context, close popups, stabilize, measure the
 * layout, take the masked full-page screenshot. Never throws — failures come back as `error`.
 */
export async function capturePage(
  browser: Browser,
  options: CaptureOptions,
): Promise<CaptureResult> {
  const started = performance.now();
  const maxHeight = options.maxHeight ?? 8_000;
  const session = await openSession(browser, {
    viewport: options.viewport,
    proxyUrl: options.proxyUrl,
    isAllowedHost: options.isAllowedHost,
    userAgent: options.userAgent,
    ...(options.cookies ? { cookies: options.cookies } : {}),
    ...(options.gate ? { gate: options.gate } : {}),
    ...(options.assetCache ? { assetCache: options.assetCache } : {}),
    ...(options.documentCache ? { documentCache: options.documentCache } : {}),
  });
  const base = { url: options.url, viewport: options.viewport, log: session.log };
  try {
    const { page } = session;
    page.setDefaultTimeout(options.timeoutMs ?? 30_000);
    const response = await gotoUnblocked(page, options.url, options.gate);
    await dismissOverlays(page, options.dismissSelectors);
    await stabilize(page);
    await dismissOverlays(page, options.dismissSelectors);
    const measured = await page.evaluate(collectLayout);
    const files = await page.evaluate(
      fileDimensions,
      measured.images.flatMap((image) => (image.broken || image.src === '' ? [] : [image.src])),
    );
    // Rules compare file pixels with the drawn size; srcset images report CSS-scaled values.
    const layout = {
      ...measured,
      images: measured.images.map((image) => {
        const file = files[image.src];
        return file ? { ...image, naturalWidth: file[0], naturalHeight: file[1] } : image;
      }),
    };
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
      mask: dynamicRegions(page, options.maskSelectors),
      maskColor: '#FF00FF',
    });
    return {
      ...base,
      finalUrl: page.url(),
      status: response?.status() ?? null,
      layout,
      screenshot,
      fullHeight,
      error: null,
      durationMs: Math.round(performance.now() - started),
    };
  } catch (error) {
    // A blocked page is never measured: its layout is the challenge page's, not the store's.
    return {
      ...base,
      finalUrl: null,
      status: error instanceof StoreBlockedError && error.reason.includes('429') ? 429 : null,
      layout: null,
      screenshot: null,
      fullHeight: null,
      error:
        error instanceof StoreBlockedError
          ? `${error.message}; UI checks skipped`
          : error instanceof Error
            ? (error.message.split('\n')[0]?.slice(0, 300) ?? 'Capture failed')
            : 'Capture failed',
      durationMs: Math.round(performance.now() - started),
    };
  } finally {
    await session.close().catch(() => undefined);
  }
}
