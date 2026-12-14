import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFigmaClient } from '../src/client.js';
import { designFramesOf } from '../src/normalize.js';
import { type MockFigma, startMockFigma } from '../src/testing/mock-figma.js';

const TOKEN = 'figd_test_token_0001';
/** Reserved for tests; connect overrides send it to the mock. */
const API_HOST = 'figma.test';
const MAX_BYTES = 50 * 1024 * 1024;

describe('Figma client', () => {
  let mock: MockFigma;
  const client = (token = TOKEN, maxBodyBytes = MAX_BYTES) =>
    createFigmaClient({
      token,
      apiUrl: mock.origin,
      userAgent: 'QA-Test/1.0',
      maxBodyBytes,
      network: { connectOverrides: { [API_HOST]: { host: mock.address, port: mock.port } } },
    });
  const used = (before: ReturnType<MockFigma['calls']>) => {
    const now = mock.calls();
    return {
      tier1: now.tier1 - before.tier1,
      tier3: now.tier3 - before.tier3,
      downloads: now.downloads - before.downloads,
    };
  };

  beforeAll(async () => {
    mock = await startMockFigma({ token: TOKEN, publicHost: API_HOST });
  });
  afterAll(async () => {
    await mock?.close();
  });

  it('reads the account, a file and its screens, and downloads their renders', async () => {
    const figma = client();
    const before = mock.calls();
    try {
      expect(await figma.me()).toEqual({ id: '1001', handle: 'Store Designer' });
      expect(await figma.fileMeta(mock.fileKey)).toMatchObject({
        name: 'Demo store',
        version: '1',
      });
      const file = await figma.file(mock.fileKey);
      expect(designFramesOf(file).map((frame) => frame.id)).toEqual(['1:1', '1:20', '2:2', '3:1']);
      const links = await figma.exportImages(mock.fileKey, ['1:1', '2:2', '9:9']);
      expect(links.get('9:9')).toBeNull();
      // The token goes to the API only, never along to image storage (the mock refuses that).
      const png = await figma.download(links.get('2:2') as string);
      expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([390, 2400]);
      expect(used(before)).toEqual({ tier1: 2, tier3: 2, downloads: 1 });
    } finally {
      await figma.close();
    }
  });

  it('says what went wrong, and never repeats a request Figma limited', async () => {
    const figma = client();
    try {
      await expect(client('figd_wrong').me()).rejects.toMatchObject({ kind: 'AUTH', status: 403 });
      await expect(figma.fileMeta('UnknownFileKey123')).rejects.toMatchObject({
        kind: 'NOT_FOUND',
        status: 404,
      });
      mock.setFaults({ rateLimit: true });
      const before = mock.calls();
      await expect(figma.file(mock.fileKey)).rejects.toMatchObject({
        kind: 'RATE_LIMITED',
        rateLimit: { retryAfterS: 3600, planTier: 'starter', limitType: 'low' },
      });
      expect(used(before).tier1).toBe(1);
      mock.setFaults({ rateLimit: false, renderFails: true });
      await expect(figma.exportImages(mock.fileKey, ['1:1'])).rejects.toMatchObject({
        kind: 'BAD_RESPONSE',
        message: expect.stringContaining('Render timeout'),
      });
      mock.setFaults({ renderFails: false });
      await expect(client(TOKEN, 1024).file(mock.fileKey)).rejects.toMatchObject({
        kind: 'TOO_LARGE',
      });
    } finally {
      mock.setFaults({ rateLimit: false, renderFails: false });
      await figma.close();
    }
  });
});
