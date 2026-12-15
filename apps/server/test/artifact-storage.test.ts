import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  auditPrefix,
  captureKey,
  designKey,
  journeyVideoKey,
  pageCopyKey,
  projectPrefix,
  reportKey,
} from '../src/common/storage/artifact-keys.js';
import type { ArtifactStorage } from '../src/common/storage/artifact-storage.js';
import { FileArtifactStorage } from '../src/common/storage/file-artifact-storage.js';
import { S3ArtifactStorage, s3ClientOf } from '../src/common/storage/s3-artifact-storage.js';
import { type MockS3, startMockS3 } from './helpers/mock-s3.js';

const BUCKET = 'qa-artifacts';
const audit = { projectId: 'p1', testRunId: 'r1' };
const later = { projectId: 'p1', testRunId: 'r2' };
const other = { projectId: 'p10', testRunId: 'r1' };

describe('artifact storage', () => {
  let dir: string;
  let s3: MockS3;
  const drivers: Record<string, () => ArtifactStorage> = {
    'a directory': () => new FileArtifactStorage(dir),
    S3: () =>
      new S3ArtifactStorage(s3ClientOf({ region: 'eu-west-1', endpoint: s3.endpoint }), BUCKET),
  };

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'qa-artifacts-'));
    s3 = await startMockS3(BUCKET);
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'test');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test');
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await s3.close();
    await rm(dir, { recursive: true, force: true });
  });

  describe.each(Object.keys(drivers))('in %s', (name) => {
    const storage = () => drivers[name]?.() as ArtifactStorage;
    const exists = async (key: string) => (await storage().get(key)) !== null;

    it('gives back what was stored, and null for what wasn’t', async () => {
      const body = Buffer.from([0, 1, 2, 253, 254, 255]);
      const key = captureKey(audit, 'c1', 'full');
      await storage().put(key, body, 'image/webp');
      expect(await storage().get(key)).toEqual(body);
      await storage().put(key, Buffer.from('newer'), 'image/webp');
      expect((await storage().get(key))?.toString()).toBe('newer');
      expect(await storage().get(captureKey(audit, 'missing', 'full'))).toBeNull();
    });

    it('deletes single files, also ones that are gone already', async () => {
      const [first, second] = [reportKey(audit, 'a'), reportKey(audit, 'b')];
      await storage().put(first, Buffer.from('a'), 'application/pdf');
      await storage().put(second, Buffer.from('b'), 'application/pdf');
      await storage().delete([first, reportKey(audit, 'never')]);
      expect([await exists(first), await exists(second)]).toEqual([false, true]);
      await storage().delete([]);
    });

    it('erases one audit, or a whole project, and nothing beside it', async () => {
      const keys = {
        html: [1, 2, 3, 4, 5].map((page) => pageCopyKey(audit, `page${page}`)),
        laterHtml: pageCopyKey(later, 'page1'),
        video: journeyVideoKey(audit, 'u1'),
        design: designKey('p1', 'f1', 'frame1', 'thumb'),
        // Same beginning, another project: “p1” must not take “p10” along.
        neighbour: pageCopyKey(other, 'page1'),
      };
      for (const key of Object.values(keys).flat()) {
        await storage().put(key, Buffer.from(key), 'text/plain');
      }
      await storage().deletePrefix(auditPrefix('html', audit));
      expect(await Promise.all(keys.html.map(exists))).toEqual(Array(5).fill(false));
      expect(await exists(keys.laterHtml)).toBe(true);

      await storage().deletePrefix(projectPrefix('html', 'p1'));
      expect(await exists(keys.laterHtml)).toBe(false);
      for (const key of [keys.video, keys.design, keys.neighbour]) {
        expect(await exists(key), key).toBe(true);
      }
      await storage().deletePrefix(projectPrefix('html', 'p1')); // nothing left: no error
    });

    it.each(['', '/', 'html/', 'html', '../p1/', 'html/../p1/', 'html/p1'])(
      'refuses to erase “%s”',
      async (prefix) => {
        await expect(storage().deletePrefix(prefix)).rejects.toThrow(/Refusing to delete/);
      },
    );
  });

  it('keeps keys inside the directory', async () => {
    const storage = new FileArtifactStorage(dir);
    await expect(storage.put('../outside', Buffer.from('x'))).rejects.toThrow(/Invalid artifact/);
    await expect(storage.get('../../etc/hosts')).rejects.toThrow(/Invalid artifact/);
    await expect(storage.delete(['../outside'])).rejects.toThrow(/Invalid artifact/);
  });

  it('says so when S3 keeps a file it was asked to delete', async () => {
    const storage = drivers.S3?.() as ArtifactStorage;
    const key = reportKey(audit, 'locked');
    await storage.put(key, Buffer.from('x'), 'application/pdf');
    s3.locked.add(key);
    await expect(storage.delete([key])).rejects.toThrow(`S3 kept 1 file(s), e.g. ${key}`);
    s3.locked.clear();
  });

  it('stores the content type and fails loudly on another bucket', async () => {
    expect(s3.objects.get(captureKey(audit, 'c1', 'full'))?.contentType).toBe('image/webp');
    const elsewhere = new S3ArtifactStorage(
      s3ClientOf({ region: 'eu-west-1', endpoint: s3.endpoint }),
      'someone-elses',
    );
    await expect(elsewhere.get(captureKey(audit, 'c1', 'full'))).rejects.toThrow(/NoSuchBucket/);
  });
});
