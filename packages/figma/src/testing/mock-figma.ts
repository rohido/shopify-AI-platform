import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type DesignFrame, FIGMA_APP_HOST } from '@qa/core';
import { fileResponse, TOKEN_HEADER } from '../api.js';
import { designFramesOf } from '../normalize.js';
import { fixtureShopDesign } from './fixture-shop-design.js';
import type { Json } from './nodes.js';
import { renderFramePng } from './png.js';
import { storeDesign } from './store-design.js';

export { renderFramePng } from './png.js';

/**
 * A stand-in for Figma's REST API with two design files, for tests and the local demo (D-056): a
 * demo store, and the fixture shop's own design to compare that shop with. It serves the account,
 * file metadata, documents, frame renders and their downloads, and counts requests by Figma's
 * rate-limit tier, so tests can hold the client to as few tier-1 requests as possible.
 */

const LOOPBACK = '127.0.0.1';
const FILE_KEY = 'DemoStoreDesign0001';
const SHOP_FILE_KEY = 'FixtureShopDesign01';
const FILES: Readonly<
  Record<string, { name: string; slug: string; document(version: number): Json }>
> = {
  [FILE_KEY]: { name: 'Demo store', slug: 'Demo-store', document: storeDesign },
  [SHOP_FILE_KEY]: { name: 'Fixture shop', slug: 'Fixture-shop', document: fixtureShopDesign },
};

export interface MockFigmaOptions {
  /** The one personal access token it accepts. */
  token: string;
  /** Host in the links it hands out (`http://<publicHost>`); its own address by default. */
  publicHost?: string;
  /** 0 or unset picks a free port. */
  port?: number;
}

export interface MockFigmaFaults {
  /** Tier-1 requests get Figma's 429, as a View seat or a Starter-plan file would. */
  rateLimit: boolean;
  /** Rendering fails (Figma's `err`), as for too many or too heavy frames. */
  renderFails: boolean;
}

export interface MockFigma {
  /** Where its API answers. */
  origin: string;
  address: string;
  port: number;
  /** The store design's key, and a link to it as Figma's web app shows it. */
  fileKey: string;
  fileLink: string;
  /** A link to the design of the fixture shop (`@qa/browser/testing`). */
  shopFileLink: string;
  /** Requests so far by Figma's rate-limit tier, and image downloads (outside the API). */
  calls(): { tier1: number; tier3: number; downloads: number };
  /** Publishes the design's next version (its archived frame gets renamed). */
  publishVersion(): void;
  setFaults(faults: Partial<MockFigmaFaults>): void;
  close(): Promise<void>;
}

export async function startMockFigma(options: MockFigmaOptions): Promise<MockFigma> {
  let version = 1;
  let touchedAt = new Date().toISOString();
  const rendered = new Map<string, DesignFrame[]>();
  const counts = { tier1: 0, tier3: 0, downloads: 0 };
  const faults: MockFigmaFaults = { rateLimit: false, renderFails: false };
  const linkOf = (key: string) => `https://www.${FIGMA_APP_HOST}/design/${key}/${FILES[key]?.slug}`;
  let origin = '';

  const frames = (key: string): DesignFrame[] => {
    const file = FILES[key];
    const known = rendered.get(`${key}@${version}`);
    if (known || !file) {
      return known ?? [];
    }
    const read = designFramesOf(
      fileResponse.parse({
        name: file.name,
        version: String(version),
        document: file.document(version),
      }),
    );
    rendered.set(`${key}@${version}`, read);
    return read;
  };

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', origin);
    const path = url.pathname;
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') {
      return send(405, { status: 405, err: 'Method not allowed' });
    }
    // Rendered images live in Figma's storage: links that need no token.
    const image = /^\/images\/([^/]+)\/([^/]+)\.png$/.exec(path);
    if (image) {
      counts.downloads += 1;
      // The token is for the API only: a client that sends it along to storage leaks it.
      if (req.headers[TOKEN_HEADER] !== undefined) {
        return send(400, { status: 400, err: 'The API token was sent to image storage' });
      }
      const frame = frames(image[1] ?? '').find(
        (candidate) => candidate.id === decodeURIComponent(image[2] ?? ''),
      );
      if (!frame) {
        return send(404, { status: 404, err: 'Not found' });
      }
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(renderFramePng(frame));
      return;
    }
    const tier = path === '/v1/me' || path.endsWith('/meta') ? 3 : 1;
    counts[tier === 1 ? 'tier1' : 'tier3'] += 1;
    if (req.headers[TOKEN_HEADER] !== options.token) {
      return send(403, { status: 403, err: 'Invalid token' });
    }
    if (tier === 1 && faults.rateLimit) {
      return send(
        429,
        { status: 429, err: 'Rate limit exceeded' },
        {
          'retry-after': '3600',
          'x-figma-plan-tier': 'starter',
          'x-figma-rate-limit-type': 'low',
          'x-figma-upgrade-link': `${origin}/pricing`,
        },
      );
    }
    if (path === '/v1/me') {
      return send(200, { id: '1001', handle: 'Store Designer', email: 'designer@example.com' });
    }
    const file = /^\/v1\/files\/([^/]+)(\/meta)?$/.exec(path);
    if (file) {
      const key = file[1] ?? '';
      const design = FILES[key];
      if (!design) {
        return send(404, { status: 404, err: 'Not found' });
      }
      if (file[2]) {
        return send(200, {
          file: {
            name: design.name,
            folder_name: 'Clients',
            last_touched_at: touchedAt,
            editorType: 'figma',
            thumbnail_url: null,
            version: String(version),
            role: 'viewer',
            link_access: 'view',
            url: linkOf(key),
          },
        });
      }
      return send(200, {
        name: design.name,
        role: 'viewer',
        lastModified: touchedAt,
        editorType: 'figma',
        thumbnailUrl: null,
        version: String(version),
        document: design.document(version),
        components: {},
        componentSets: {},
        schemaVersion: 0,
        styles: {},
      });
    }
    const images = /^\/v1\/images\/([^/]+)$/.exec(path);
    if (images) {
      const key = images[1] ?? '';
      if (!FILES[key]) {
        return send(404, { status: 404, err: 'Not found' });
      }
      if (faults.renderFails) {
        return send(400, { status: 400, err: 'Render timeout, try fewer frames', images: {} });
      }
      const known = new Set(frames(key).map((frame) => frame.id));
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
      return send(200, {
        err: null,
        images: Object.fromEntries(
          ids.map((id) => [
            id,
            known.has(id) ? `${origin}/images/${key}/${encodeURIComponent(id)}.png` : null,
          ]),
        ),
      });
    }
    send(404, { status: 404, err: 'Not found' });
  };

  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, LOOPBACK, resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://${options.publicHost ?? `${LOOPBACK}:${port}`}`;
  return {
    origin,
    address: LOOPBACK,
    port,
    fileKey: FILE_KEY,
    fileLink: linkOf(FILE_KEY),
    shopFileLink: linkOf(SHOP_FILE_KEY),
    calls: () => ({ ...counts }),
    publishVersion: () => {
      version += 1;
      touchedAt = new Date().toISOString();
    },
    setFaults: (changes) => Object.assign(faults, changes),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
