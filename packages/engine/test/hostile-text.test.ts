import { describe, expect, it } from 'vitest';
import {
  hasPasswordField,
  SENSITIVE_PATHS,
  type SecretLocation,
  scanForSecrets,
} from '../src/index.js';

/**
 * Text made to keep a search busy: many beginnings of what it looks for, and never the end. A search that
 * runs on to the end of the text from each of them takes hours for what a page may weigh.
 */
const MEGABYTE = 1_000_000;
const PAGE: SecretLocation = { via: 'PAGE', url: 'https://shop.example.com/', file: null };
const many = (piece: string) => piece.repeat(Math.ceil(MEGABYTE / piece.length));
/** The time this thread computed, not the clock's: other tests run next to it. */
const msFor = (run: () => unknown): number => {
  const start = process.threadCpuUsage();
  run();
  const { user, system } = process.threadCpuUsage(start);
  return (user + system) / 1000;
};

describe('text made to keep us busy', () => {
  it.each([
    '-sk-',
    '-sk-ant-api03-',
    '-eyJ',
    'eyJaaaaaaaaaa.',
    '-----BEGIN PRIVATE KEY-----',
    'AKIA',
  ])('is searched for secrets in no time: %s', (piece) => {
    expect(msFor(() => scanForSecrets(many(piece), PAGE))).toBeLessThan(5_000);
  });

  it.each(['<input ', '<input type ', '<input type='])(
    'is searched for password fields in no time: %s',
    (piece) => {
      expect(msFor(() => hasPasswordField(many(piece)))).toBeLessThan(5_000);
    },
  );

  it.each(['\n', ' \n', '//', '@a', '[a'])(
    'is recognized as no known file in no time: %j',
    (piece) => {
      const text = many(piece);
      expect(
        msFor(() => SENSITIVE_PATHS.map(({ recognize }) => recognize(text, Buffer.from(text)))),
      ).toBeLessThan(5_000);
    },
  );

  it('doesn’t hide what is really there', () => {
    const key = `-----BEGIN PRIVATE KEY-----\n${'MIIEvQIBADANBgkqhkiG9w0BAQEF'.repeat(8)}\n-----END PRIVATE KEY-----`;
    const [found] = scanForSecrets(`${many('-eyJ')}\n${key}`, PAGE);
    expect(found).toMatchObject({ type: 'private_key', severity: 'CRITICAL' });
    expect(hasPasswordField(`${many('<input ')}><input class="a" type="password">`)).toBe(true);
  });
});
