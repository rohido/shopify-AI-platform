import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { entropyOf, redactSecrets, type SecretLocation, scanForSecrets } from '../src/index.js';

const PAGE: SecretLocation = { via: 'PAGE', url: 'https://demo-store.com/', file: null };
/** Fixtures are assembled at runtime so repository secret scanners don't flag them. */
const fake = (...parts: string[]) => parts.join('');
const HEX = '0123456789abcdef';
const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** Deterministic random-looking text: what a real key's body looks like. */
function randomish(length: number, alphabet: string, seed = 7): string {
  let state = seed;
  let text = '';
  for (let i = 0; i < length; i++) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    // The high bits: an LCG's low bits repeat quickly.
    text += alphabet[Math.floor((state / 2_147_483_648) * alphabet.length)];
  }
  return text;
}
const scan = (source: string) => scanForSecrets(source, PAGE);
const types = (source: string) => scan(source).map((match) => [match.type, match.severity]);

describe('scanForSecrets', () => {
  it('leaves alone what the platform shows everybody, wherever it stands', () => {
    const [token, other] = [randomish(32, HEX), randomish(32, HEX).split('').reverse().join('')];
    const page = `{"accessToken":"${token}"} <buy-now access-token="${token}"> {"authToken":"${other}"}`;
    expect(scanForSecrets(page, PAGE)).toHaveLength(2);
    expect(scanForSecrets(page, PAGE, [token])).toMatchObject([{ redacted: 'authToken = …' }]);
  });

  it('finds a Shopify Admin token, says where, and keeps only its prefix and a hash', () => {
    const token = fake('shp', 'at_', randomish(32, HEX));
    const [match, ...rest] = scan(`<script>var t = "${token}";</script>`);
    expect(rest).toEqual([]);
    expect(match).toMatchObject({
      type: 'shopify_admin_token',
      severity: 'CRITICAL',
      findingType: 'DEFECT',
      redacted: 'shpat_…',
      location: PAGE,
    });
    expect(match?.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(match)).not.toContain(token.slice(6));
  });

  it('tells Stripe’s secret, restricted and test keys apart, and leaves publishable ones alone', () => {
    const body = randomish(32, ALNUM);
    expect(types(fake('sk_', 'live_', body))).toEqual([['stripe_key', 'CRITICAL']]);
    expect(scan(fake('rk_', 'live_', body))[0]).toMatchObject({
      label: 'Stripe restricted key',
      severity: 'HIGH',
    });
    expect(scan(fake('sk_', 'test_', body))[0]).toMatchObject({
      label: 'Stripe test secret key',
      severity: 'LOW',
      findingType: 'WARNING',
    });
    expect(scan(fake('pk_', 'live_', body))).toEqual([]);
    // Documentation placeholders aren't keys.
    expect(scan(fake('sk_', 'live_', 'x'.repeat(24)))).toEqual([]);
    expect(scan(fake('sk_', 'live_', 'YOUR_KEY_EXAMPLE_0123456789'))).toEqual([]);
  });

  it('is surest of a GitHub token whose built-in checksum matches', () => {
    const entropy = randomish(30, ALNUM);
    let value = crc32(entropy);
    let checksum = '';
    while (value > 0) {
      checksum = `${ALNUM[value % 62]}${checksum}`;
      value = Math.floor(value / 62);
    }
    const token = fake('gh', 'p_', entropy, checksum.padStart(6, '0'));
    expect(scan(token)[0]).toMatchObject({ type: 'github_token', confidence: 0.99 });
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(scan(tampered)[0]).toMatchObject({
      type: 'github_token',
      confidence: 0.6,
      basis: expect.stringContaining('checksum doesn’t match'),
    });
    expect(scan(fake('gh', 'p_', 'A'.repeat(36)))).toEqual([]);
  });

  it('treats an AWS key ID alone as a warning, and with its secret key as critical', () => {
    const keyId = fake('AK', 'IA', randomish(16, '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'));
    const secret = randomish(40, `${ALNUM}/+`, 11);
    expect(scan(`{accessKeyId:"${keyId}"}`)[0]).toMatchObject({
      label: 'AWS access key ID',
      severity: 'MEDIUM',
      findingType: 'WARNING',
    });
    expect(scan(`{accessKeyId:"${keyId}",secretAccessKey:"${secret}"}`)[0]).toMatchObject({
      type: 'aws_access_key',
      severity: 'CRITICAL',
      basis: 'a secret access key is right next to it',
    });
    // AWS's own documentation example.
    expect(scan(fake('AKIA', 'IOSFODNN7', 'EXAMPLE'))).toEqual([]);
  });

  it('needs a whole private key block to call it critical', () => {
    const body = randomish(256, `${ALNUM}+/`);
    const key = (content: string, newline = '\n') =>
      fake(
        '-----BEGIN ',
        'PRIVATE KEY-----',
        newline,
        content,
        newline,
        '-----END PRIVATE KEY-----',
      );
    expect(scan(key(body))[0]).toMatchObject({ type: 'private_key', severity: 'CRITICAL' });
    // Inside a script string the line breaks are escapes.
    expect(scan(`const pem = "${key(body, '\\n')}";`)[0]).toMatchObject({ severity: 'CRITICAL' });
    expect(scan(fake('-----BEGIN ', 'RSA PRIVATE KEY-----'))[0]).toMatchObject({
      severity: 'MEDIUM',
      findingType: 'WARNING',
      confidence: 0.4,
    });
    // Two different keys are two findings, though their first lines match.
    expect(scan(`${key(body)} ${key(randomish(256, `${ALNUM}+/`, 3))}`)).toHaveLength(2);
  });

  it('reports a Supabase service role key, not the anon key meant for browsers', () => {
    const jwt = (claims: object) =>
      [
        Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
        Buffer.from(JSON.stringify(claims)).toString('base64url'),
        randomish(43, `${ALNUM}-_`),
      ].join('.');
    expect(types(jwt({ iss: 'supabase', role: 'service_role' }))).toEqual([
      ['supabase_service_key', 'CRITICAL'],
    ]);
    expect(scan(jwt({ iss: 'supabase', role: 'anon' }))).toEqual([]);
  });

  it('keeps public-by-design Google keys as information', () => {
    expect(types(fake('AI', 'za', randomish(35, `${ALNUM}_-`)))).toEqual([
      ['google_api_key', 'INFO'],
    ]);
    expect(scan(fake('AI', 'za', 'B'.repeat(35)))).toEqual([]);
  });

  it('flags random values assigned to secret names, never public ones or words', () => {
    const value = randomish(32, ALNUM, 5);
    expect(scan(`const config = { client_secret: "${value}" };`)[0]).toMatchObject({
      type: 'assigned_secret',
      severity: 'MEDIUM',
      findingType: 'WARNING',
      confidence: 0.4,
      redacted: 'client_secret = …',
    });
    expect(scan(`{"storefrontAccessToken":"${randomish(32, HEX)}"}`)).toEqual([]);
    expect(scan(`{"password":"hunter2hunter2hunter2"}`)).toEqual([]);
    expect(scan(`{"password_label":"Enter your password"}`)).toEqual([]);
    // A known format assigned to such a name is reported once, as what it is.
    expect(types(`api_secret = "${fake('sk_', 'live_', value)}"`)).toEqual([
      ['stripe_key', 'CRITICAL'],
    ]);
  });

  it('reports the same secret once per source', () => {
    const token = fake('shp', 'ss_', randomish(32, HEX));
    expect(scan(`${token} ${token} ${token}`)).toHaveLength(1);
  });

  it('stays quick on long minified lines', () => {
    const line = `${'a'.repeat(1_000_000)}secret${'b'.repeat(1_000_000)}apiSecret=`;
    const started = process.threadCpuUsage();
    expect(scan(line)).toEqual([]);
    // The time this thread computed, not the clock's: other tests run next to it.
    expect(process.threadCpuUsage(started).user / 1000).toBeLessThan(2_000);
  });
});

describe('entropyOf', () => {
  it('scores random text high and repeats low', () => {
    expect(entropyOf('aaaaaaaa')).toBe(0);
    expect(entropyOf('abababab')).toBe(1);
    expect(entropyOf(randomish(64, ALNUM))).toBeGreaterThan(4.5);
  });
});

describe('redactSecrets', () => {
  it('replaces every credential the scanner reports, whole key blocks included', () => {
    const token = fake('shp', 'at_', randomish(32, HEX));
    const body = randomish(256, `${ALNUM}+/`);
    const pem = fake('-----BEGIN ', 'PRIVATE KEY-----\n', body, '\n-----END PRIVATE KEY-----');
    const assigned = randomish(40, ALNUM, 11);
    const source = `token ${token} then\n${pem}\nconfig.client_secret = "${assigned}"; done`;
    const { text, count } = redactSecrets(source);
    expect(count).toBe(3);
    expect(text).toBe('token [secret] then\n[secret]\nconfig.client_secret = "[secret]"; done');
    for (const secret of [token, body, assigned]) {
      expect(text).not.toContain(secret.slice(4, 20));
    }
  });

  it('leaves text without credentials, and public keys, as they are', () => {
    const publishable = fake('pk_', 'live_', randomish(24, ALNUM, 5));
    const source = `Soft organic cotton tee. Checkout key ${publishable}.`;
    expect(redactSecrets(source)).toEqual({ text: source, count: 0 });
    expect(redactSecrets('')).toEqual({ text: '', count: 0 });
  });
});
