import { describe, expect, it } from 'vitest';
import { redactPrivate } from './redaction.js';

/** Fixtures are assembled at runtime so repository secret scanners don't flag them. */
const fake = (...parts: string[]) => parts.join('');

describe('redactPrivate', () => {
  it('hides credentials, email addresses, phone numbers and card numbers', () => {
    const token = fake('shp', 'at_', '0123456789abcdef0123456789abcdef');
    const source = [
      `Admin token ${token}.`,
      'Questions? Write to care@shop.example or call +44 20 7946 0958.',
      'Tel: 020 7946 0958 (weekdays).',
      'Paid with 4111 1111 1111 1111 last time.',
    ].join('\n');
    const { text, redactions } = redactPrivate(source);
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

  it('hides what an Authorization header carries, and no sentence about it', () => {
    const opaque = fake('A1b2', 'C3d4'.repeat(6));
    expect(redactPrivate(`Authorization: Bearer ${opaque}; next`).text).toBe(
      'Authorization: Bearer [secret]; next',
    );
    const plain = 'Basic ribbed-knitted-cotton tee. Bearer of good news since 2019.';
    expect(redactPrivate(plain).text).toBe(plain);
  });

  it('keeps the figures content checks need', () => {
    const source =
      'Table 120 x 60 x 75 cm, 2026-12-14 delivery, $1,299.00, SKU 400638133393, GTIN 04006381333931, batch 1234 5678 9012 3456 7.';
    expect(redactPrivate(source)).toEqual({ text: source, redactions: 0 });
  });

  it('is done in no time, however long a word is', () => {
    const start = performance.now();
    for (const piece of ['a', 'a.', '1 ', '+1', 'Bearer ', 'a@b.']) {
      redactPrivate(piece.repeat(1_000_000 / piece.length));
    }
    expect(performance.now() - start).toBeLessThan(10_000);
    expect(redactPrivate(`${'a'.repeat(1_000)}@shop.example`).text).toBe('[email]');
  });
});
