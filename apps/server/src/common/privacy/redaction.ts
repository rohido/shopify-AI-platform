import { redactSecrets } from '@qa/engine';

/**
 * For text that leaves the platform, to an AI provider (P12-02, D-063) or an error service (D-078):
 * credentials the secret scanner recognizes, email addresses, phone numbers and payment card
 * numbers become placeholders. Prices, sizes, dates, SKUs and other figures stay: the content checks
 * need them.
 */

/** Looked for from the first character of a word only: from each one, a long word takes hours. */
const EMAIL = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
/** 15–19 digits, spaced or dashed: card lengths that no GTIN barcode (≤ 14 digits) shares. */
const CARD = /\b\d(?:[ -]?\d){14,18}\b/g;
/** An international number: `+` and 8–15 digits. */
const INTERNATIONAL_PHONE = /\+\d[\d ().-]{6,22}\d/g;
/** A number right after a phone label ("Call 020 7946 0958"). */
const LABELLED_PHONE =
  /\b(?:tel|phone|call|mobile|whatsapp|fax)\b[^\d\n]{0,12}(\d[\d ().-]{5,22}\d)/gi;

/** What an Authorization header carries, in any shape (opaque tokens have no mark of their own). */
const CREDENTIALS = /\b(Bearer|Basic)\s+(?=[\w.~+/=-]*\d)[\w.~+/=-]{16,}/gi;

const digitsOf = (text: string) => text.replace(/\D/g, '');

/** The card number check digit (Luhn): random digit runs pass only one time in ten. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

export function redactPrivate(source: string): { text: string; redactions: number } {
  const secrets = redactSecrets(source);
  let redactions = secrets.count;
  const replaced = (placeholder: string) => {
    redactions += 1;
    return placeholder;
  };
  const text = secrets.text
    .replace(CREDENTIALS, (_, scheme: string) => `${scheme} ${replaced('[secret]')}`)
    .replace(EMAIL, () => replaced('[email]'))
    .replace(CARD, (match) => (luhn(digitsOf(match)) ? replaced('[card number]') : match))
    .replace(INTERNATIONAL_PHONE, (match) => {
      const digits = digitsOf(match).length;
      return digits >= 8 && digits <= 15 ? replaced('[phone]') : match;
    })
    .replace(LABELLED_PHONE, (match, number: string) => {
      const digits = digitsOf(number).length;
      return digits >= 7 && digits <= 15 ? match.replace(number, replaced('[phone]')) : match;
    });
  return { text, redactions };
}
