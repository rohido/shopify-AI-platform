/**
 * Crawler access signatures (P9-09): how a merchant lets a tool of their choice audit the store.
 * Made in the Shopify admin (Online Store → Preferences → Crawler access) for one domain and at
 * most three months, they are three fixed header values (Web Bot Auth, RFC 9421) that go with
 * every request to that domain. Requests without one get Shopify's strictest bot limits.
 */

export interface CrawlerSignature {
  signatureInput: string;
  signature: string;
}

/** The value Shopify's documentation gives for `Signature-Agent`, quotes included. */
const SIGNATURE_AGENT = '"https://shopify.com"';

/** `sig1=("@authority" "signature-agent");created=…;expires=…;keyid="…"` */
const SIGNATURE_INPUT = /^([a-z*][a-z0-9_.*-]*)=\([^()]*\)(?:;[\x20-\x7e]*)?$/i;
/** `sig1=:base64:` */
const SIGNATURE = /^([a-z*][a-z0-9_.*-]*)=:[a-z0-9+/]+={0,2}:$/i;

/** Values are pasted by hand: the header's name and the line breaks of a copy don't matter. */
const pasted = (value: string, header: string) =>
  value
    .replace(/\s+/g, ' ')
    .trim()
    .replace(new RegExp(`^${header}\\s*:\\s*`, 'i'), '');

/** The signature as it will be sent, or null when the two values aren't one signature. */
export function parseCrawlerSignature(input: CrawlerSignature): CrawlerSignature | null {
  const signatureInput = pasted(input.signatureInput, 'signature-input');
  const signature = pasted(input.signature, 'signature').replace(/\s/g, '');
  const label = SIGNATURE_INPUT.exec(signatureInput)?.[1];
  return label !== undefined && SIGNATURE.exec(signature)?.[1] === label
    ? { signatureInput, signature }
    : null;
}

/** When Shopify stops accepting the signature (its `expires` parameter); null when it isn't said. */
export function crawlerSignatureExpiry(signature: CrawlerSignature): Date | null {
  const seconds = /;\s*expires=(\d{9,11})(?:;|$)/.exec(signature.signatureInput)?.[1];
  return seconds === undefined ? null : new Date(Number(seconds) * 1000);
}

/** The headers every request to the signature's domain carries. */
export function crawlerAccessHeaders(signature: CrawlerSignature): Record<string, string> {
  return {
    'signature-input': signature.signatureInput,
    signature: signature.signature,
    'signature-agent': SIGNATURE_AGENT,
  };
}
