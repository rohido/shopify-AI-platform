import { type StoreHeaders, siteHostsFor } from '@qa/crawler';
import {
  type CrawlerSignature,
  crawlerAccessHeaders,
  crawlerSignatureExpiry,
  parseCrawlerSignature,
} from '@qa/shopify';
import { z } from 'zod';
import type { SecretBox } from '../crypto/secret-box.js';

/**
 * The merchant's crawler access signature (P9-09) at rest and in use: encrypted on the project,
 * sent as headers with requests to the store itself and to nobody else.
 */

/** What a job selects from the project to sign its requests (see `storeHeadersFor`). */
export const crawlerAccessSelect = {
  websiteUrl: true,
  crawlerSignatureEncrypted: true,
  crawlerSignatureExpiresAt: true,
} as const;

interface SignedProject {
  websiteUrl: string;
  crawlerSignatureEncrypted: string | null;
  crawlerSignatureExpiresAt: Date | null;
}

const storedSignature: z.ZodType<CrawlerSignature> = z.object({
  signatureInput: z.string(),
  signature: z.string(),
});

export type SealedSignature =
  | { ok: true; crawlerSignatureEncrypted: string; crawlerSignatureExpiresAt: Date | null }
  | { ok: false; reason: 'INVALID' | 'EXPIRED' };

/** The pasted values, checked and encrypted for the project row. */
export function sealCrawlerSignature(
  input: CrawlerSignature,
  secrets: SecretBox,
  now = new Date(),
): SealedSignature {
  const signature = parseCrawlerSignature(input);
  if (!signature) {
    return { ok: false, reason: 'INVALID' };
  }
  const expiresAt = crawlerSignatureExpiry(signature);
  if (expiresAt && expiresAt <= now) {
    return { ok: false, reason: 'EXPIRED' };
  }
  return {
    ok: true,
    crawlerSignatureEncrypted: secrets.encrypt(JSON.stringify(signature)),
    crawlerSignatureExpiresAt: expiresAt,
  };
}

/**
 * The headers for requests to the project's store, or undefined without a valid signature. An
 * expired one isn't sent: the platform would treat it like any unknown bot's.
 */
export function storeHeadersFor(
  project: SignedProject,
  secrets: SecretBox,
  now = new Date(),
): StoreHeaders | undefined {
  const { crawlerSignatureEncrypted: sealed, crawlerSignatureExpiresAt: expiresAt } = project;
  if (!sealed || (expiresAt && expiresAt <= now)) {
    return undefined;
  }
  return {
    headers: crawlerAccessHeaders(storedSignature.parse(JSON.parse(secrets.decrypt(sealed)))),
    hosts: siteHostsFor(new URL(project.websiteUrl).origin),
  };
}
