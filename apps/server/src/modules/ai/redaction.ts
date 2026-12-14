import { redactSecrets } from '@qa/engine';

/**
 * What leaves the platform for an AI provider (P12-02, D-063): credentials the secret scanner
 * recognizes, email addresses, phone numbers and payment card numbers become placeholders. Prices,
 * sizes, dates, SKUs and other figures stay: the content checks need them.
 */

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
/** 15–19 digits, spaced or dashed: card lengths that no GTIN barcode (≤ 14 digits) shares. */
const CARD = /\b\d(?:[ -]?\d){14,18}\b/g;
/** An international number: `+` and 8–15 digits. */
const INTERNATIONAL_PHONE = /\+\d[\d ().-]{6,22}\d/g;
/** A number right after a phone label ("Call 020 7946 0958"). */
const LABELLED_PHONE =
  /\b(?:tel|phone|call|mobile|whatsapp|fax)\b[^\d\n]{0,12}(\d[\d ().-]{5,22}\d)/gi;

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

export function redactForAi(source: string): { text: string; redactions: number } {
  const secrets = redactSecrets(source);
  let redactions = secrets.count;
  const replaced = (placeholder: string) => {
    redactions += 1;
    return placeholder;
  };
  const text = secrets.text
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
