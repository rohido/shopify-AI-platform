import { describe, expect, it } from 'vitest';
import {
  hasPasswordField,
  loginPageCandidates,
  rateLimitObservation,
  unanswered,
} from '../src/index.js';
import { framingProblem } from '../src/rules/security/frame-protection.js';
import { input, loginPage, loginScan, ORIGIN, page } from './builders.js';

const link = (href: string, text: string | null = null) => ({
  href,
  internal: href.startsWith(ORIGIN),
  nofollow: false,
  status: 200,
  checkError: null,
  text,
});

describe('password fields', () => {
  it.each([
    '<input type="password" name="pw">',
    "<INPUT name=pw TYPE='PASSWORD'/>",
    '<input class="field" type=password>',
  ])('recognizes %s', (html) => {
    expect(hasPasswordField(`<form>${html}</form>`)).toBe(true);
  });

  it.each([
    '<input type="text" placeholder="password">',
    '<input type="passwords">',
    '<label>Password</label><input type="email">',
  ])('ignores %s', (html) => {
    expect(hasPasswordField(`<form>${html}</form>`)).toBe(false);
  });
});

describe('login page candidates', () => {
  it('ranks crawled login pages, then login paths, then "Log in" links; plain addresses only', () => {
    const data = input({
      pages: [
        page('/', {
          pageType: 'HOME',
          links: [
            link(`${ORIGIN}/help`, 'Sign in to track your order'),
            link(`${ORIGIN}/customer/account/login?referer=abc#top`),
            link('https://identity.example/login', 'Log in'),
            link(`${ORIGIN}/about`, 'About us'),
          ],
        }),
        page('/account/login'),
      ],
    });
    expect(loginPageCandidates(data)).toEqual([
      `${ORIGIN}/account/login`,
      `${ORIGIN}/customer/account/login`,
      `${ORIGIN}/help`,
    ]);
  });

  it('finds nothing on a site without login links', () => {
    expect(loginPageCandidates(input())).toEqual([]);
  });

  it('counts candidates the probe got no answer from', () => {
    const scan = loginScan([loginPage('/login')], [`${ORIGIN}/login`, `${ORIGIN}/signin`]);
    expect(unanswered(scan)).toBe(1);
    expect(unanswered(loginScan([loginPage('/login')]))).toBe(0);
  });
});

describe('frame protection', () => {
  it.each([
    [{ 'content-security-policy': "frame-ancestors 'none'" }],
    [
      {
        'content-security-policy':
          "default-src 'self'; frame-ancestors 'self' https://shop.example",
      },
    ],
    // An empty source list is the same as 'none'.
    [{ 'content-security-policy': 'frame-ancestors;' }],
    // Two policies: the restrictive one is enforced too.
    [{ 'content-security-policy': "frame-ancestors *, frame-ancestors 'self'" }],
    [{ 'x-frame-options': 'DENY' }],
    [{ 'x-frame-options': 'SAMEORIGIN, SAMEORIGIN' }],
  ])('accepts %o', (headers) => {
    expect(framingProblem(headers)).toBeNull();
  });

  it.each([
    [{}, 'Neither X-Frame-Options nor CSP frame-ancestors is set'],
    [{ 'content-security-policy': 'frame-ancestors *' }, 'lets any site'],
    [{ 'content-security-policy': "frame-ancestors 'self' https:" }, 'lets any site'],
    // frame-ancestors wins: browsers ignore X-Frame-Options next to it.
    [
      { 'content-security-policy': 'frame-ancestors *', 'x-frame-options': 'DENY' },
      'lets any site',
    ],
    [{ 'x-frame-options': 'ALLOW-FROM https://partner.example' }, 'isn’t a value browsers enforce'],
    // A CSP without frame-ancestors doesn't protect.
    [{ 'content-security-policy': "default-src 'self'" }, 'Neither'],
  ])('flags %o', (headers, problem) => {
    expect(framingProblem(headers)).toContain(problem);
  });
});

describe('rate limits seen', () => {
  it('counts 429 answers and keeps each announced header once', () => {
    const data = input({
      pages: [
        page('/', { pageType: 'HOME' }, { headers: { 'x-ratelimit-limit': '100' } }),
        page('/a', {}, { headers: { 'x-ratelimit-limit': '50', 'x-ratelimit-remaining': '49' } }),
        page('/b', { status: 429, parsed: false }, { headers: { 'retry-after': '30' } }),
      ],
      login: loginScan([loginPage('/login', { status: 429, headers: {} })]),
    });
    expect(rateLimitObservation(data)).toEqual({
      refused: 2,
      announced: [
        { name: 'x-ratelimit-limit', value: '100', url: `${ORIGIN}/` },
        { name: 'x-ratelimit-remaining', value: '49', url: `${ORIGIN}/a` },
        { name: 'retry-after', value: '30', url: `${ORIGIN}/b` },
      ],
    });
  });

  it('sees nothing on a site that neither refuses nor announces', () => {
    expect(rateLimitObservation(input())).toEqual({ refused: 0, announced: [] });
  });
});
