import { describe, expect, it } from 'vitest';
import { exposedFileOf, SENSITIVE_PATHS, type SensitivePath } from '../src/index.js';

/** Fixtures are assembled at runtime so repository secret scanners don't flag them. */
const fake = (...parts: string[]) => parts.join('');
const probe = (path: string): SensitivePath => {
  const found = SENSITIVE_PATHS.find((candidate) => candidate.path === path);
  if (!found) {
    throw new Error(`No probe for ${path}`);
  }
  return found;
};
const answer = (path: string, body: string | Buffer, status = 200) =>
  exposedFileOf(probe(path), status, Buffer.isBuffer(body) ? body : Buffer.from(body));
const SOFT_404 =
  '<!doctype html><html><head><title>Not found</title></head><body>Oops</body></html>';

describe('sensitive files', () => {
  it('recognizes an environment file and keeps its names, never its values', () => {
    const stripe = fake('sk_', 'live_', '4eC39HqLyjWDarjtT1zdp7dc8KQ3R9tX');
    const file = answer(
      '/.env',
      `APP_NAME=shop\nexport DATABASE_URL=postgres://u:p@db/x\nSTRIPE_KEY=${stripe}\n`,
    );
    expect(file).toMatchObject({
      path: '/.env',
      label: 'Environment file',
      severity: 'CRITICAL',
      reveals: ['APP_NAME=…', 'DATABASE_URL=…', 'STRIPE_KEY=…'],
      credentials: ['Stripe live secret key: sk_live_…'],
    });
    expect(JSON.stringify(file)).not.toContain('postgres://');
    expect(JSON.stringify(file)).not.toContain(stripe.slice(8));
    // One line isn't an environment file; neither is a 404.
    expect(answer('/.env', 'hello=world')).toBeNull();
    expect(answer('/.env', 'A=1\nB=2', 404)).toBeNull();
  });

  it('recognizes a published Git repository and what it names', () => {
    expect(
      answer(
        '/.git/config',
        '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = git@example.org:shop.git\n[branch "main"]\n',
      ),
    ).toMatchObject({ severity: 'HIGH', reveals: ['remote origin', 'branch main'] });
    expect(answer('/.git/HEAD', 'ref: refs/heads/main\n')).toMatchObject({
      label: 'Git repository',
    });
    expect(answer('/.git/HEAD', 'Welcome to our store')).toBeNull();
  });

  it('recognizes binary files by their signature', () => {
    const dsStore = Buffer.concat([
      Buffer.from([0, 0, 0, 1]),
      Buffer.from('Bud1'),
      Buffer.alloc(8),
    ]);
    expect(answer('/.DS_Store', dsStore)).toMatchObject({
      severity: 'LOW',
      findingType: 'WARNING',
    });
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(16)]);
    expect(answer('/backup.zip', zip)).toMatchObject({ label: 'Backup archive' });
  });

  it('recognizes server pages and dumps', () => {
    expect(answer('/phpinfo.php', '<html><head><title>phpinfo()</title>')).toMatchObject({
      severity: 'MEDIUM',
    });
    expect(
      answer('/server-status', '<h1>Apache Server Status for shop.example</h1>'),
    ).not.toBeNull();
    expect(answer('/backup.sql', '-- MySQL dump 10.13\nCREATE TABLE `orders` (')).not.toBeNull();
  });

  it('never mistakes a page answering every path for a file', () => {
    for (const path of SENSITIVE_PATHS) {
      expect(exposedFileOf(path, 200, Buffer.from(SOFT_404))).toBeNull();
    }
  });
});
