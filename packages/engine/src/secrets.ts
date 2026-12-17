import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import type { FindingType, Severity } from '@qa/core';
import type { SecretLocation, SecretMatch } from './types.js';

/**
 * Credential formats in page source, scripts and source maps (PRD §7.2 D, P11-02). A match is
 * judged before it counts: publishable keys and placeholders are dropped, formats with a checksum
 * or a telling neighbour gain confidence, identifiers that are public by design stay INFO. Only
 * the format's fixed prefix and a hash of the value ever leave this file.
 */

interface Verdict {
  severity: Severity;
  findingType: FindingType;
  confidence: number;
  basis: string;
  /** Overrides the detector's label (a Stripe test key, an AWS key ID alone). */
  label?: string;
  /** What to hash when the match alone doesn't tell values apart (a private key's header). */
  value?: string;
  /** Where the secret ends in the source when it runs past the match (a whole key block). */
  end?: number;
}

interface Detector {
  type: string;
  label: string;
  pattern: RegExp;
  /** What a redaction may show: the format's fixed prefix, never part of the secret. */
  shown: (match: RegExpMatchArray) => string;
  /** Null when the match isn't a credential to report (publishable, a placeholder). */
  judge: (match: RegExpMatchArray, source: string) => Verdict | null;
}

/** Shannon entropy in bits per character: random keys score high, words and repeats low. */
export function entropyOf(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let bits = 0;
  for (const count of counts.values()) {
    const share = count / value.length;
    bits -= share * Math.log2(share);
  }
  return bits;
}

const PLACEHOLDER =
  /example|sample|dummy|placeholder|your[_-]|xxxx|change[_-]?me|redacted|insert|<|>|\{\{|\$\{/i;

/** Documentation and templates: words that say so, template syntax, or too little randomness. */
function madeUp(body: string, minimumEntropy: number): boolean {
  return PLACEHOLDER.test(body) || entropyOf(body) < minimumEntropy;
}

const defect = (severity: Severity, confidence: number, basis: string): Verdict => ({
  severity,
  findingType: 'DEFECT',
  confidence,
  basis,
});

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** GitHub tokens end in the CRC32 of their random part, base62, six characters. */
function githubChecksum(entropy: string): string {
  let value = crc32(entropy);
  let encoded = '';
  while (value > 0) {
    encoded = `${BASE62[value % 62] ?? ''}${encoded}`;
    value = Math.floor(value / 62);
  }
  return encoded.padStart(6, '0');
}

/** An AWS secret access key: 40 base64 characters, random. */
const AWS_SECRET = /(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g;
/** How far from a key ID its secret key usually sits in code (`{id: …, secret: …}`). */
const AWS_NEIGHBOURHOOD = 300;

function awsSecretNear(source: string, index: number): boolean {
  const window = source.slice(Math.max(0, index - AWS_NEIGHBOURHOOD), index + AWS_NEIGHBOURHOOD);
  return [...window.matchAll(AWS_SECRET)].some((match) => entropyOf(match[0]) >= 4);
}

/** A JSON Web Token's claims, when its middle part decodes to an object. */
function jwtClaims(payload: string): Record<string, unknown> | null {
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof claims === 'object' && claims !== null
      ? (claims as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function shopifyToken(type: string, label: string, prefix: string): Detector {
  return {
    type,
    label,
    pattern: new RegExp(`\\b${prefix}([a-f0-9]{32})\\b`, 'gi'),
    shown: () => prefix,
    judge: (match) =>
      madeUp(match[1] ?? '', 3) ? null : defect('CRITICAL', 0.95, 'Shopify token format'),
  };
}

/** An RSA key of 8,192 bits as text, and some. */
const LONGEST_KEY = 10_000;

/**
 * Pages are written by whoever owns the store, and by whoever wants to harm us: every pattern stops
 * looking after a while, or text made for that keeps it busy for hours (`hostile-text.test.ts`).
 */
const DETECTORS: readonly Detector[] = [
  shopifyToken('shopify_admin_token', 'Shopify Admin API access token', 'shpat_'),
  shopifyToken('shopify_custom_app_token', 'Shopify custom app access token', 'shpca_'),
  shopifyToken('shopify_private_app_token', 'Shopify private app password', 'shppa_'),
  shopifyToken('shopify_shared_secret', 'Shopify app shared secret', 'shpss_'),
  {
    type: 'stripe_key',
    label: 'Stripe live secret key',
    pattern: /\b(sk|rk|pk)_(live|test)_([0-9a-zA-Z]{24,})\b/g,
    shown: (match) => `${match[1]}_${match[2]}_`,
    judge: ([, kind, mode, body = '']) => {
      // Publishable keys are meant for the page.
      if (kind === 'pk' || madeUp(body, 3.5)) {
        return null;
      }
      if (mode === 'test') {
        return {
          severity: 'LOW',
          findingType: 'WARNING',
          confidence: 0.8,
          basis: 'a test-mode key: it reaches the Stripe test account only',
          label: 'Stripe test secret key',
        };
      }
      return kind === 'sk'
        ? defect('CRITICAL', 0.95, 'live secret key format')
        : { ...defect('HIGH', 0.9, 'live restricted key format'), label: 'Stripe restricted key' };
    },
  },
  {
    type: 'github_token',
    label: 'GitHub token',
    pattern: /\bgh[pousr]_([A-Za-z0-9]{30})([A-Za-z0-9]{6})\b/g,
    shown: (match) => match[0].slice(0, 4),
    judge: ([, entropy = '', checksum = '']) => {
      if (madeUp(entropy, 3.5)) {
        return null;
      }
      return githubChecksum(entropy) === checksum
        ? defect('CRITICAL', 0.99, 'its built-in checksum matches')
        : defect(
            'CRITICAL',
            0.6,
            'GitHub token format, but its checksum doesn’t match (it may be an example)',
          );
    },
  },
  {
    type: 'github_fine_grained_token',
    label: 'GitHub fine-grained token',
    pattern: /\bgithub_pat_([A-Za-z0-9_]{82})\b/g,
    shown: () => 'github_pat_',
    judge: ([, body = '']) =>
      madeUp(body, 3.5) ? null : defect('CRITICAL', 0.9, 'fine-grained token format'),
  },
  {
    type: 'aws_access_key',
    label: 'AWS access key',
    pattern: /\b(AKIA|ASIA)([0-9A-Z]{16})\b/g,
    shown: (match) => match[1] ?? '',
    judge: (match, source) => {
      if (madeUp(match[2] ?? '', 2.5)) {
        return null;
      }
      return awsSecretNear(source, match.index ?? 0)
        ? defect('CRITICAL', 0.9, 'a secret access key is right next to it')
        : {
            severity: 'MEDIUM',
            findingType: 'WARNING',
            confidence: 0.6,
            basis: 'the key ID alone identifies an account; its secret key may be elsewhere',
            label: 'AWS access key ID',
          };
    },
  },
  {
    type: 'slack_token',
    label: 'Slack token',
    pattern: /\b(xox[baprs]-)([A-Za-z0-9-]{10,})\b/g,
    shown: (match) => match[1] ?? '',
    judge: ([, , body = '']) =>
      madeUp(body, 3) ? null : defect('HIGH', 0.8, 'Slack token format'),
  },
  {
    type: 'slack_webhook',
    label: 'Slack incoming webhook',
    pattern: /\bhooks\.slack\.com\/services\/T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/([A-Za-z0-9]{20,})/g,
    shown: () => 'hooks.slack.com/services/',
    judge: ([, body = '']) =>
      madeUp(body, 3.5)
        ? null
        : defect('MEDIUM', 0.85, 'anyone holding the address can post to the channel'),
  },
  {
    type: 'sendgrid_key',
    label: 'SendGrid API key',
    pattern: /\bSG\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})\b/g,
    shown: () => 'SG.',
    judge: ([, , body = '']) =>
      madeUp(body, 3.5)
        ? null
        : defect('CRITICAL', 0.95, 'SendGrid key format: it sends email as you'),
  },
  {
    type: 'openai_key',
    label: 'OpenAI API key',
    pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,200}T3BlbkFJ[A-Za-z0-9_-]{20,200}\b/g,
    shown: () => 'sk-',
    judge: (match) =>
      madeUp(match[0], 3.5) ? null : defect('CRITICAL', 0.95, 'OpenAI key format'),
  },
  {
    type: 'anthropic_key',
    label: 'Anthropic API key',
    pattern: /\bsk-ant-(?:api|admin)\d{2}-([A-Za-z0-9_-]{80,200})\b/g,
    shown: () => 'sk-ant-',
    judge: ([, body = '']) =>
      madeUp(body, 3.5) ? null : defect('CRITICAL', 0.95, 'Anthropic key format'),
  },
  {
    type: 'supabase_service_key',
    label: 'Supabase service role key',
    pattern: /\beyJ[A-Za-z0-9_-]{10,300}\.(eyJ[A-Za-z0-9_-]{10,2000})\.[A-Za-z0-9_-]{20,}/g,
    shown: () => 'eyJ',
    // Other tokens (Supabase's anon key, widget tokens) are meant for the browser.
    judge: ([, payload = '']) =>
      jwtClaims(payload)?.role === 'service_role'
        ? defect(
            'CRITICAL',
            0.95,
            'its claims grant the service role, which bypasses row-level security',
          )
        : null,
  },
  {
    type: 'private_key',
    label: 'Private key',
    pattern: /-----BEGIN ((?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?)PRIVATE KEY-----/g,
    shown: (match) => match[0],
    judge: (match, source) => {
      const start = (match.index ?? 0) + match[0].length;
      const endMarker = `-----END ${match[1] ?? ''}PRIVATE KEY-----`;
      const rest = source.slice(start, start + LONGEST_KEY);
      const length = rest.indexOf(endMarker);
      // Inside a script string the lines come as `\n` escapes.
      const body = length === -1 ? '' : rest.slice(0, length).replace(/\\n|\s/g, '');
      if (body.length < 64 || !/^[A-Za-z0-9+/=]+$/.test(body)) {
        return {
          severity: 'MEDIUM',
          findingType: 'WARNING',
          confidence: 0.4,
          basis: 'only the key’s first line: it may be documentation',
        };
      }
      return {
        ...(match[1] === 'ENCRYPTED '
          ? defect('HIGH', 0.9, 'a whole key block, protected by a passphrase')
          : defect('CRITICAL', 0.95, 'a whole key block')),
        value: body,
        end: start + length + endMarker.length,
      };
    },
  },
  {
    type: 'google_api_key',
    label: 'Google API key (public by design — restrict it)',
    pattern: /\bAIza([0-9A-Za-z_-]{35})\b/g,
    shown: () => 'AIza',
    judge: ([, body = '']) =>
      madeUp(body, 3.5)
        ? null
        : {
            severity: 'INFO',
            findingType: 'INFO',
            confidence: 0.9,
            basis: 'browser keys are public by design: restrict it to your domains and APIs',
          },
  },
];

/** Names that hold secrets in code (`client_secret`, `apiSecret`, `DB_PASSWORD`, `authToken`…). */
const SECRET_NAME = /secret|passw(?:or)?d|private[_-]?key|access[_-]?token|auth[_-]?token/gi;
/** Names that look secret but hold values meant for the browser. */
const PUBLIC_NAME = /public|publishable|storefront|site[_-]?key|recaptcha|csrf|nonce/i;
/** The rest of the name, then `: "value"` or `= 'value'`. */
const ASSIGNED = /^([A-Za-z0-9_.-]{0,40})["']?\s*[:=]\s*["']([^"'\s\\]{16,128})["']/;
const NAME_CHAR = /[A-Za-z0-9_.-]/;
const NAME_LENGTH = 40;

/**
 * Random-looking values assigned to secret-sounding names, found around each name (linear: no
 * pattern that could backtrack through a long minified line).
 */
function assignedSecrets(source: string): { name: string; value: string; start: number }[] {
  const found: { name: string; value: string; start: number }[] = [];
  for (const keyword of source.matchAll(SECRET_NAME)) {
    const at = keyword.index ?? 0;
    let from = at;
    while (from > 0 && at - from < NAME_LENGTH && NAME_CHAR.test(source[from - 1] ?? '')) {
      from -= 1;
    }
    const after = at + keyword[0].length;
    const assigned = ASSIGNED.exec(source.slice(after, after + 200));
    const value = assigned?.[2];
    if (assigned && value) {
      const name = `${source.slice(from, after)}${assigned[1] ?? ''}`;
      if (!PUBLIC_NAME.test(name) && !madeUp(value, 3.5)) {
        found.push({ name, value, start: after + assigned[0].lastIndexOf(value) });
      }
    }
  }
  return found;
}

const hashOf = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);

/**
 * Finds and judges credential-shaped strings. The raw value never leaves this function. `publicValues` are
 * those the hosting platform prints for browsers to use, as its adapter reads them off the page.
 */
export function scanForSecrets(
  source: string,
  location: SecretLocation,
  publicValues: readonly string[] = [],
): SecretMatch[] {
  const matches: SecretMatch[] = [];
  const seen = new Set(publicValues.map(hashOf));
  for (const detector of DETECTORS) {
    for (const match of source.matchAll(detector.pattern)) {
      const verdict = detector.judge(match, source);
      const hash = verdict ? hashOf(verdict.value ?? match[0]) : null;
      if (!verdict || !hash || seen.has(hash)) {
        continue;
      }
      seen.add(hash);
      matches.push({
        type: detector.type,
        label: verdict.label ?? detector.label,
        severity: verdict.severity,
        findingType: verdict.findingType,
        confidence: verdict.confidence,
        basis: verdict.basis,
        redacted: `${detector.shown(match)}…`,
        hash,
        location,
      });
    }
  }
  // Last: a value a known format already reported isn't reported again under its name.
  for (const { name, value } of assignedSecrets(source)) {
    const hash = hashOf(value);
    if (!seen.has(hash)) {
      seen.add(hash);
      matches.push({
        type: 'assigned_secret',
        label: 'Secret-looking value in code',
        severity: 'MEDIUM',
        findingType: 'WARNING',
        confidence: 0.4,
        basis: 'a random-looking value assigned to a name like a secret',
        redacted: `${name} = …`,
        hash,
        location,
      });
    }
  }
  return matches;
}

/**
 * The source with every credential the scanner would report replaced by `placeholder` (P12-02:
 * text leaves the platform for an AI provider only without them), and how many were replaced.
 */
export function redactSecrets(
  source: string,
  placeholder = '[secret]',
): { text: string; count: number } {
  const spans: [number, number][] = [];
  for (const detector of DETECTORS) {
    for (const match of source.matchAll(detector.pattern)) {
      const verdict = detector.judge(match, source);
      if (verdict) {
        const start = match.index ?? 0;
        spans.push([start, verdict.end ?? start + match[0].length]);
      }
    }
  }
  for (const { value, start } of assignedSecrets(source)) {
    spans.push([start, start + value.length]);
  }
  if (spans.length === 0) {
    return { text: source, count: 0 };
  }
  spans.sort((a, b) => a[0] - b[0]);
  let text = '';
  let at = 0;
  let count = 0;
  for (const [start, end] of spans) {
    if (end <= at) {
      continue;
    }
    text += `${source.slice(at, Math.max(at, start))}${start >= at ? placeholder : ''}`;
    count += start >= at ? 1 : 0;
    at = end;
  }
  return { text: text + source.slice(at), count };
}
