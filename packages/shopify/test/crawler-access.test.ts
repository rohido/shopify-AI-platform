import { describe, expect, it } from 'vitest';
import {
  crawlerAccessHeaders,
  crawlerSignatureExpiry,
  parseCrawlerSignature,
} from '../src/index.js';

const INPUT =
  'sig1=("@authority" "signature-agent");created=1796968800;expires=1804744800;keyid="abc";tag="web-bot-auth"';
const SIGNATURE = 'sig1=:c2lnbmF0dXJlLWJ5dGVz+/8=:';

describe('crawler access signatures (P9-09)', () => {
  it('takes the two values as the admin shows them, or as copied with their names', () => {
    const plain = { signatureInput: INPUT, signature: SIGNATURE };
    expect(parseCrawlerSignature(plain)).toEqual(plain);
    expect(
      parseCrawlerSignature({
        signatureInput: ` Signature-Input: ${INPUT.replace('" "', '"\n"')} `,
        signature: `signature:${SIGNATURE.slice(0, 12)}\n${SIGNATURE.slice(12)}\n`,
      }),
    ).toEqual(plain);
  });

  it('refuses values that aren’t one signature, and anything that could add a header', () => {
    const refused = [
      { signatureInput: SIGNATURE, signature: INPUT },
      { signatureInput: INPUT, signature: SIGNATURE.replace('sig1', 'sig2') },
      { signatureInput: INPUT, signature: 'sig1=not-base64' },
      { signatureInput: 'hello', signature: SIGNATURE },
      { signatureInput: `${INPUT}\u0007`, signature: SIGNATURE },
    ];
    for (const value of refused) {
      expect(parseCrawlerSignature(value)).toBeNull();
    }
    // A pasted line break can't start another header: it becomes part of the value.
    const smuggled = parseCrawlerSignature({
      signatureInput: `${INPUT}\r\ncookie: a=b`,
      signature: SIGNATURE,
    });
    expect(smuggled?.signatureInput).not.toMatch(/[\r\n]/);
  });

  it('knows when the signature ends', () => {
    const expiry = (signatureInput: string) =>
      crawlerSignatureExpiry({ signatureInput, signature: SIGNATURE })?.toISOString() ?? null;
    expect(expiry(INPUT)).toBe('2027-03-11T06:00:00.000Z');
    expect(expiry('sig1=("@authority");created=1796968800')).toBeNull();
  });

  it('sends the three headers Shopify asks for', () => {
    expect(crawlerAccessHeaders({ signatureInput: INPUT, signature: SIGNATURE })).toEqual({
      'signature-input': INPUT,
      signature: SIGNATURE,
      'signature-agent': '"https://shopify.com"',
    });
  });
});
