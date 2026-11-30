import { load } from 'cheerio';

/** Rich-text HTML (product descriptions, article bodies) reduced to what content audits judge. */
export interface HtmlFragmentFacts {
  /** Visible text, whitespace collapsed. */
  text: string;
  wordCount: number;
  headings: { level: number; text: string }[];
  /** `alt` is null when the attribute is absent ("" marks a decorative image). */
  images: { src: string | null; alt: string | null }[];
  /** Raw `href`s as authored (relative or absolute); non-navigational schemes are dropped. */
  links: { href: string; text: string }[];
}

const MAX_ITEMS = 500;
const BLOCKS =
  'p, div, li, dt, dd, h1, h2, h3, h4, h5, h6, td, th, tr, blockquote, section, article, figure, figcaption, pre';
const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Parses an HTML fragment (no <html>/<body> needed); scripts and styles never count as text. */
export function extractFragment(html: string): HtmlFragmentFacts {
  if (html.trim() === '') {
    return { text: '', wordCount: 0, headings: [], images: [], links: [] };
  }
  const $ = load(html, null, false);
  $('script, style, noscript, template').remove();

  const headings = $('h1, h2, h3, h4, h5, h6')
    .slice(0, MAX_ITEMS)
    .map((_, el) => ({ level: Number(el.tagName.slice(1)), text: collapse($(el).text()) }))
    .get();
  const images = $('img')
    .slice(0, MAX_ITEMS)
    .map((_, el) => ({ src: $(el).attr('src')?.trim() || null, alt: $(el).attr('alt') ?? null }))
    .get();
  const links = $('a[href]')
    .map((_, el) => ({ href: $(el).attr('href')?.trim() ?? '', text: collapse($(el).text()) }))
    .get()
    .filter(
      (link) =>
        link.href !== '' &&
        !link.href.startsWith('#') &&
        !/^(javascript|mailto|tel|sms|data):/i.test(link.href),
    )
    .slice(0, MAX_ITEMS);

  // Separate block elements so "<p>a</p><p>b</p>" reads as two words, not "ab".
  $('br').replaceWith(' ');
  $(BLOCKS).append(' ');
  const text = collapse($.root().text());
  return { text, wordCount: text === '' ? 0 : text.split(' ').length, headings, images, links };
}
