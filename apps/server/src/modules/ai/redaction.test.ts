import { describe, expect, it } from 'vitest';
import { redactForAi } from './redaction.js';

/** Fixtures are assembled at runtime so repository secret scanners don't flag them. */
const fake = (...parts: string[]) => parts.join('');

describe('redactForAi', () => {
  it('hides credentials, email addresses, phone numbers and card numbers', () => {
    const token = fake('shp', 'at_', '0123456789abcdef0123456789abcdef');
    const source = [
      `Admin token ${token}.`,
      'Questions? Write to care@shop.example or call +44 20 7946 0958.',
      'Tel: 020 7946 0958 (weekdays).',
      'Paid with 4111 1111 1111 1111 last time.',
    ].join('\n');
    const { text, redactions } = redactForAi(source);
    expect(text).toBe(
      [
        'Admin token [secret].',
        'Questions? Write to [email] or call [phone].',
        'Tel: [phone] (weekdays).',
        'Paid with [card number] last time.',
      ].join('\n'),
    );
    expect(redactions).toBe(5);
  });

  it('keeps the figures content checks need', () => {
    const source =
      'Table 120 x 60 x 75 cm, 2026-12-14 delivery, $1,299.00, SKU 400638133393, GTIN 04006381333931, batch 1234 5678 9012 3456 7.';
    expect(redactForAi(source)).toEqual({ text: source, redactions: 0 });
  });
});
