import type { FindingType, Severity } from '@qa/core';
import { scanForSecrets } from './secrets.js';

/**
 * Sensitive files a site may publish by mistake (P11-03): a short fixed list probed at the
 * STANDARD scan level on self-hosted sites. A path counts only when its answer looks like the
 * real file — many sites answer every path with a page (a "soft 404") — and nothing it holds is
 * kept but names and redacted credentials.
 */

export interface SensitivePath {
  path: string;
  label: string;
  severity: Severity;
  findingType: FindingType;
  /** Recognizes the real file in the first bytes of the answer. */
  recognize: (text: string, raw: Buffer) => boolean;
  /** What the file gives away without its values (variable names, a branch). */
  reveals?: (text: string) => string[];
}

export interface ExposedFile {
  path: string;
  label: string;
  severity: Severity;
  findingType: FindingType;
  reveals: string[];
  /** Credentials found inside, redacted: label and prefix. */
  credentials: string[];
}

/** What the probes of one audit found. */
export interface FileScan {
  probed: string[];
  exposed: ExposedFile[];
  /** Paths whose probe failed (network, timeout): they can't vouch for anything. */
  unreachable: string[];
}

const looksLikePage = (text: string) => /^\s*<(?:!doctype|html|head|body)/i.test(text);
/** `NAME=value` lines, the shape of environment and credential files. */
const ASSIGNMENTS = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.]*)[ \t]*=/gm;
const MAX_REVEALED = 20;

const assignedNames = (text: string) =>
  [...new Set([...text.matchAll(ASSIGNMENTS)].map((match) => match[1] ?? ''))]
    .filter(Boolean)
    .slice(0, MAX_REVEALED);

const envFile = (path: string): SensitivePath => ({
  path,
  label: 'Environment file',
  severity: 'CRITICAL',
  findingType: 'DEFECT',
  recognize: (text) => !looksLikePage(text) && assignedNames(text).length >= 2,
  reveals: (text) => assignedNames(text).map((name) => `${name}=…`),
});

export const SENSITIVE_PATHS: readonly SensitivePath[] = [
  envFile('/.env'),
  envFile('/.env.production'),
  {
    path: '/.git/config',
    label: 'Git repository configuration',
    severity: 'HIGH',
    findingType: 'DEFECT',
    recognize: (text) => /^\[core\]/m.test(text) && /repositoryformatversion/.test(text),
    reveals: (text) =>
      [...text.matchAll(/^\[(remote|branch) "([^"]+)"\]/gm)].map(
        ([, section, name]) => `${section} ${name}`,
      ),
  },
  {
    path: '/.git/HEAD',
    label: 'Git repository',
    severity: 'HIGH',
    findingType: 'DEFECT',
    recognize: (text) => /^ref: refs\/heads\/\S+\s*$/.test(text) || /^[0-9a-f]{40}\s*$/.test(text),
  },
  {
    path: '/.npmrc',
    label: 'npm configuration',
    severity: 'HIGH',
    findingType: 'DEFECT',
    recognize: (text) =>
      !looksLikePage(text) &&
      /^[ \t]*(?:registry|@[\w-]+:registry|\/\/[^\s=]+:_authToken)[ \t]*=/m.test(text),
  },
  {
    path: '/.aws/credentials',
    label: 'AWS credentials file',
    severity: 'CRITICAL',
    findingType: 'DEFECT',
    recognize: (text) => /^\[[\w-]+\]/m.test(text) && /aws_access_key_id\s*=/i.test(text),
  },
  {
    path: '/backup.sql',
    label: 'Database dump',
    severity: 'HIGH',
    findingType: 'DEFECT',
    recognize: (text) =>
      !looksLikePage(text) &&
      /(?:CREATE TABLE|INSERT INTO|-- MySQL dump|PostgreSQL database dump)/i.test(text),
  },
  {
    path: '/backup.zip',
    label: 'Backup archive',
    severity: 'HIGH',
    findingType: 'DEFECT',
    // ZIP's local file header.
    recognize: (_text, raw) => raw.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
  },
  {
    path: '/phpinfo.php',
    label: 'PHP configuration page',
    severity: 'MEDIUM',
    findingType: 'DEFECT',
    recognize: (text) => /<title>phpinfo\(\)<\/title>|PHP Version \d/.test(text),
  },
  {
    path: '/server-status',
    label: 'Web server status page',
    severity: 'MEDIUM',
    findingType: 'DEFECT',
    recognize: (text) => /Apache Server Status for/i.test(text),
  },
  {
    path: '/.DS_Store',
    label: 'macOS folder index',
    severity: 'LOW',
    findingType: 'WARNING',
    // The "Bud1" signature of a .DS_Store file.
    recognize: (_text, raw) => raw.subarray(4, 8).toString('latin1') === 'Bud1',
  },
];

/** The file a probe found, or null when the answer isn't it (missing, a page, something else). */
export function exposedFileOf(
  probe: SensitivePath,
  status: number,
  raw: Buffer,
): ExposedFile | null {
  if (status !== 200) {
    return null;
  }
  const text = raw.toString('utf8');
  if (!probe.recognize(text, raw)) {
    return null;
  }
  return {
    path: probe.path,
    label: probe.label,
    severity: probe.severity,
    findingType: probe.findingType,
    reveals: probe.reveals?.(text) ?? [],
    credentials: scanForSecrets(text, { via: 'FILE', url: probe.path, file: null }).map(
      (match) => `${match.label}: ${match.redacted}`,
    ),
  };
}
