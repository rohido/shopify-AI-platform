import { describe, expect, it } from 'vitest';
import { crumbMatches, menuReference, pathKey, type SeenLink } from '../src/navigation.js';

const ORIGIN = 'https://shop.test';
const link = (key: string, extra: Partial<SeenLink> = {}): SeenLink => ({
  key,
  text: key,
  visible: false,
  inHeader: true,
  inDrawer: false,
  ...extra,
});

describe('link paths', () => {
  it('compare as the store means them', () => {
    expect(pathKey('/Collections/All/', ORIGIN)).toBe('/collections/all');
    expect(pathKey(`${ORIGIN}/pages/contact?ref=menu#form`, ORIGIN)).toBe('/pages/contact');
    expect(pathKey(`${ORIGIN}/`, ORIGIN)).toBe('/');
    expect(pathKey('https://shopify.com/123/account', ORIGIN)).toBeNull();
    expect(pathKey('http://[bad', ORIGIN)).toBeNull();
  });
});

describe('the menu a phone must reach', () => {
  const menu = [
    { title: 'Shop', url: '/collections/all', leaf: false },
    { title: 'Shirts', url: '/collections/shirts', leaf: true },
    { title: 'Contact', url: `${ORIGIN}/pages/contact`, leaf: true },
    { title: 'Account', url: '/account', leaf: true },
    { title: 'Instagram', url: 'https://instagram.com/shop', leaf: true },
  ];

  it('is the admin’s main menu when the page shows it (leaves only, store pages only)', () => {
    const reference = menuReference(menu, [link('/collections/shirts')], ORIGIN);
    expect(reference).toEqual({
      source: 'menu',
      items: [
        { key: '/collections/shirts', title: 'Shirts' },
        { key: '/pages/contact', title: 'Contact' },
      ],
    });
  });

  it('falls back to the desktop menu, then the drawer, when the theme uses another menu', () => {
    const links = [
      link('/collections/sale', { text: 'Sale' }),
      link('/cart'),
      link('/', { visible: true }),
      link('/pages/faq', { inHeader: false, inDrawer: true }),
    ];
    expect(menuReference(menu, links, ORIGIN)).toEqual({
      source: 'header',
      items: [{ key: '/collections/sale', title: 'Sale' }],
    });
    expect(menuReference(null, [links[3] ?? link('/')], ORIGIN)).toEqual({
      source: 'drawer',
      items: [{ key: '/pages/faq', title: '/pages/faq' }],
    });
    expect(menuReference(null, [], ORIGIN)).toBeNull();
  });
});

describe('breadcrumbs', () => {
  it('name the page they lead to', () => {
    expect(crumbMatches('All products', 'All products — Fixture Shop')).toBe(true);
    expect(crumbMatches('Snowboards', 'Our snowboards – Rohido')).toBe(true);
    expect(crumbMatches('All products', 'About us — Fixture Shop')).toBe(false);
    // Nothing to compare: not called a mismatch.
    expect(crumbMatches('»', 'Anything')).toBe(true);
  });
});
