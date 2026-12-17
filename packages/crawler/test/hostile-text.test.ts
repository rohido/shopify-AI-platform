import { describe, expect, it } from 'vitest';
import { extractPage, isPasswordPage } from '../src/index.js';

/** Text made to keep a search busy: many beginnings of what it looks for, and never the end. */
const many = (piece: string) => piece.repeat(Math.ceil(1_000_000 / piece.length));
/** The time this thread computed, not the clock's: other tests run next to it. */
const msFor = (run: () => unknown): number => {
  const start = process.threadCpuUsage();
  run();
  const { user, system } = process.threadCpuUsage(start);
  return (user + system) / 1000;
};

describe('pages made to keep us busy', () => {
  it.each(['name="form_type" ', 'value="storefront_password" ', 'class="', "class='"])(
    'are told from a password page in no time: %s',
    (piece) => {
      const page = {
        url: 'https://shop.example.com/',
        body: Buffer.from(many(piece)),
      } as Parameters<typeof isPasswordPage>[0];
      expect(msFor(() => isPasswordPage(page))).toBeLessThan(5_000);
    },
  );

  it('are read in no time, scripts included', () => {
    const script = `<script>${many('Shopify.theme = {')}</script>`;
    const html = `<html><head><title>Shop</title></head><body>${script}</body></html>`;
    expect(
      msFor(() => extractPage(html, 'https://shop.example.com/', new Set(['shop.example.com']))),
    ).toBeLessThan(5_000);
  });
});
