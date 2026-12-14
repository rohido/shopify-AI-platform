import type { ThirdPartyCategory } from '@qa/core';

/**
 * Who a third-party domain on a storefront belongs to, and whether it looks like trouble (P11-04,
 * D-060). Data and pure judgement: what the domain is for comes from the vendor list, suspicion
 * from the name itself (no reputation service), and from a blocklist the caller may pass.
 */

interface Vendor {
  name: string;
  category: ThirdPartyCategory;
  /** Registrable domains; their subdomains belong to the vendor too. */
  domains: readonly string[];
}

/** Vendors common on storefronts. A domain on none of them is "unknown" — itself a signal. */
export const THIRD_PARTY_VENDORS: readonly Vendor[] = [
  {
    name: 'Shopify',
    category: 'PLATFORM',
    domains: ['shopify.com', 'shopifycdn.com', 'shopifysvc.com', 'shopifycloud.com', 'shop.app'],
  },
  { name: 'Google Analytics', category: 'ANALYTICS', domains: ['google-analytics.com'] },
  { name: 'Google Tag Manager', category: 'TAG_MANAGER', domains: ['googletagmanager.com'] },
  {
    name: 'Google Ads',
    category: 'ADVERTISING',
    domains: ['doubleclick.net', 'googleadservices.com', 'googlesyndication.com'],
  },
  { name: 'Google static content', category: 'CDN', domains: ['gstatic.com', 'googleapis.com'] },
  { name: 'Meta', category: 'ADVERTISING', domains: ['facebook.net', 'facebook.com'] },
  { name: 'TikTok', category: 'ADVERTISING', domains: ['tiktok.com', 'ttwstatic.com'] },
  { name: 'Snapchat', category: 'ADVERTISING', domains: ['snapchat.com', 'sc-static.net'] },
  { name: 'Pinterest', category: 'ADVERTISING', domains: ['pinterest.com', 'pinimg.com'] },
  { name: 'Microsoft Advertising', category: 'ADVERTISING', domains: ['bing.com'] },
  { name: 'Criteo', category: 'ADVERTISING', domains: ['criteo.com', 'criteo.net'] },
  { name: 'Microsoft Clarity', category: 'ANALYTICS', domains: ['clarity.ms'] },
  { name: 'Hotjar', category: 'ANALYTICS', domains: ['hotjar.com', 'hotjar.io'] },
  { name: 'Lucky Orange', category: 'ANALYTICS', domains: ['luckyorange.com', 'luckyorange.net'] },
  { name: 'Segment', category: 'ANALYTICS', domains: ['segment.com', 'segment.io'] },
  { name: 'Klaviyo', category: 'MARKETING', domains: ['klaviyo.com'] },
  { name: 'Omnisend', category: 'MARKETING', domains: ['omnisend.com', 'omnisrc.com'] },
  { name: 'Mailchimp', category: 'MARKETING', domains: ['mailchimp.com', 'chimpstatic.com'] },
  { name: 'Privy', category: 'MARKETING', domains: ['privy.com'] },
  { name: 'Attentive', category: 'MARKETING', domains: ['attentivemobile.com', 'attn.tv'] },
  { name: 'Smile', category: 'MARKETING', domains: ['smile.io'] },
  { name: 'Judge.me', category: 'REVIEWS', domains: ['judge.me'] },
  { name: 'Yotpo', category: 'REVIEWS', domains: ['yotpo.com'] },
  { name: 'Stamped', category: 'REVIEWS', domains: ['stamped.io'] },
  { name: 'Okendo', category: 'REVIEWS', domains: ['okendo.io'] },
  { name: 'Loox', category: 'REVIEWS', domains: ['loox.io'] },
  { name: 'Trustpilot', category: 'REVIEWS', domains: ['trustpilot.com'] },
  { name: 'Gorgias', category: 'SUPPORT', domains: ['gorgias.chat', 'gorgias.io'] },
  { name: 'Tidio', category: 'SUPPORT', domains: ['tidio.co', 'tidio.com'] },
  { name: 'Intercom', category: 'SUPPORT', domains: ['intercom.io', 'intercomcdn.com'] },
  { name: 'Zendesk', category: 'SUPPORT', domains: ['zendesk.com', 'zdassets.com'] },
  { name: 'tawk.to', category: 'SUPPORT', domains: ['tawk.to'] },
  { name: 'Stripe', category: 'PAYMENTS', domains: ['stripe.com', 'stripe.network'] },
  { name: 'PayPal', category: 'PAYMENTS', domains: ['paypal.com', 'paypalobjects.com'] },
  { name: 'Klarna', category: 'PAYMENTS', domains: ['klarna.com', 'klarnaservices.com'] },
  { name: 'Afterpay', category: 'PAYMENTS', domains: ['afterpay.com'] },
  { name: 'Affirm', category: 'PAYMENTS', domains: ['affirm.com'] },
  { name: 'Razorpay', category: 'PAYMENTS', domains: ['razorpay.com'] },
  { name: 'Recharge', category: 'PAYMENTS', domains: ['rechargecdn.com', 'rechargepayments.com'] },
  { name: 'X', category: 'SOCIAL', domains: ['twitter.com', 'x.com'] },
  { name: 'Instagram', category: 'SOCIAL', domains: ['instagram.com'] },
  { name: 'YouTube', category: 'MEDIA', domains: ['youtube.com', 'ytimg.com'] },
  { name: 'Vimeo', category: 'MEDIA', domains: ['vimeo.com', 'vimeocdn.com'] },
  { name: 'hCaptcha', category: 'SECURITY', domains: ['hcaptcha.com'] },
  { name: 'reCAPTCHA', category: 'SECURITY', domains: ['recaptcha.net'] },
  { name: 'Cloudflare', category: 'CDN', domains: ['cloudflare.com'] },
  { name: 'jsDelivr', category: 'CDN', domains: ['jsdelivr.net'] },
  { name: 'unpkg', category: 'CDN', domains: ['unpkg.com'] },
  { name: 'jQuery', category: 'CDN', domains: ['jquery.com'] },
  { name: 'Adobe Fonts', category: 'FONTS', domains: ['typekit.net'] },
  { name: 'Font Awesome', category: 'FONTS', domains: ['fontawesome.com'] },
  { name: 'Cookiebot', category: 'CONSENT', domains: ['cookiebot.com'] },
  { name: 'OneTrust', category: 'CONSENT', domains: ['onetrust.com', 'cookielaw.org'] },
  { name: 'Rebuy', category: 'PERSONALIZATION', domains: ['rebuyengine.com'] },
  { name: 'Nosto', category: 'PERSONALIZATION', domains: ['nosto.com'] },
  { name: 'Searchanise', category: 'PERSONALIZATION', domains: ['searchanise.com'] },
  { name: 'Algolia', category: 'PERSONALIZATION', domains: ['algolia.net', 'algolianet.com'] },
];

/**
 * Script domains taken over to serve malware, as publicly reported (Sansec and Censys, June
 * 2024: the polyfill.io operator's domains). Loading anything from them is never safe.
 */
const COMPROMISED: readonly { domain: string; incident: string }[] = [
  {
    domain: 'polyfill.io',
    incident: 'sold in 2024 and used to inject malware into sites loading it',
  },
  { domain: 'bootcss.com', incident: 'run by the operator behind the 2024 polyfill.io attack' },
  { domain: 'bootcdn.net', incident: 'run by the operator behind the 2024 polyfill.io attack' },
  { domain: 'staticfile.org', incident: 'run by the operator behind the 2024 polyfill.io attack' },
  { domain: 'staticfile.net', incident: 'run by the operator behind the 2024 polyfill.io attack' },
];

/** Hosts anyone can point anywhere in minutes: tunnels and dynamic DNS, a skimmer's favourites. */
const THROWAWAY = [
  'ngrok.io',
  'ngrok-free.app',
  'ngrok.app',
  'trycloudflare.com',
  'loca.lt',
  'localtunnel.me',
  'serveo.net',
  'duckdns.org',
  'no-ip.com',
  'no-ip.org',
  'ddns.net',
  'hopto.org',
  'zapto.org',
];

/** Brands skimmers pose as, with the names they hide behind (`stripe-js`, `googleanalytics`). */
const IMPERSONATED: readonly { token: string; brand: string }[] = [
  { token: 'googleanalytics', brand: 'Google Analytics' },
  { token: 'googletagmanager', brand: 'Google Tag Manager' },
  { token: 'jquery', brand: 'jQuery' },
  { token: 'stripe', brand: 'Stripe' },
  { token: 'paypal', brand: 'PayPal' },
  { token: 'braintree', brand: 'Braintree' },
];
/** Words that turn a brand into a fake asset host: `stripejs`, `jquery-cdn`… */
const ASSET_WORD = /^(?:js|cdn|api|static|pay|min|lib|analytics)?$/;

const inDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** Second-level labels under which a country domain registers names (`shop.co.uk`). */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu']);

/** The name someone registered: `cdn.shop.example.co.uk` → `example.co.uk`. */
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().split('.');
  const take =
    labels.length > 2 && (labels.at(-1)?.length ?? 0) === 2 && SECOND_LEVEL.has(labels.at(-2) ?? '')
      ? 3
      : 2;
  return labels.slice(-take).join('.');
}

export interface ThirdPartyProfile {
  vendor: string | null;
  category: ThirdPartyCategory;
}

export function profileOf(host: string): ThirdPartyProfile {
  const vendor = THIRD_PARTY_VENDORS.find((candidate) =>
    candidate.domains.some((domain) => inDomain(host.toLowerCase(), domain)),
  );
  return vendor
    ? { vendor: vendor.name, category: vendor.category }
    : { vendor: null, category: 'UNKNOWN' };
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

const VENDOR_DOMAINS = [...new Set(THIRD_PARTY_VENDORS.flatMap((vendor) => vendor.domains))];

/** A known vendor's domain this one is a typo away from (short names are left alone). */
function lookalikeOf(registrable: string): string | null {
  const name = registrable.split('.')[0] ?? '';
  if (name.length < 8) {
    return null;
  }
  const allowed = name.length >= 12 ? 2 : 1;
  return (
    VENDOR_DOMAINS.find((domain) => {
      const distance = editDistance(registrable, domain);
      return distance > 0 && distance <= allowed;
    }) ?? null
  );
}

/** A brand the name poses as without being one of the brand's domains. */
function impersonatedBrand(registrable: string): string | null {
  const name = registrable.split('.')[0] ?? '';
  const letters = name.replace(/[^a-z]/g, '');
  const words = name.split(/[^a-z0-9]+/);
  const found = IMPERSONATED.find(({ token }) =>
    token.length >= 10
      ? letters.includes(token)
      : words.some((word) => word.startsWith(token) && ASSET_WORD.test(word.slice(token.length))) ||
        words.includes(token),
  );
  return found?.brand ?? null;
}

export interface Suspicion {
  severity: 'CRITICAL' | 'HIGH';
  reasons: string[];
}

/**
 * Why a third-party domain looks like trouble, or null. CRITICAL: known to serve malware (a
 * documented takeover or the caller's blocklist). HIGH: traits skimmers use.
 */
export function suspicionOf(host: string, blocklist: ReadonlySet<string> | null): Suspicion | null {
  const lower = host.toLowerCase();
  const registrable = registrableDomain(lower);
  const critical: string[] = [];
  const compromised = COMPROMISED.find(({ domain }) => inDomain(lower, domain));
  if (compromised) {
    critical.push(`a hijacked script domain: ${compromised.incident}`);
  }
  if (blocklist && (blocklist.has(lower) || blocklist.has(registrable))) {
    critical.push('on the blocklist of known malicious domains');
  }
  if (critical.length > 0) {
    return { severity: 'CRITICAL', reasons: critical };
  }
  // Known vendors are what they are; the traits below only matter for strangers.
  if (profileOf(lower).vendor) {
    return null;
  }
  const reasons: string[] = [];
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(lower) || lower.includes(':')) {
    reasons.push('code served from a bare IP address, not a domain name');
  }
  if (lower.split('.').some((label) => label.startsWith('xn--'))) {
    reasons.push('an internationalized name that can imitate another domain letter for letter');
  }
  if (THROWAWAY.some((domain) => inDomain(lower, domain))) {
    reasons.push('a tunnel or dynamic-DNS host anyone can point anywhere in minutes');
  }
  const lookalike = lookalikeOf(registrable);
  if (lookalike) {
    reasons.push(`a typo away from ${lookalike}`);
  }
  const brand = impersonatedBrand(registrable);
  if (brand) {
    reasons.push(`uses the name of ${brand} without being one of its domains`);
  }
  return reasons.length > 0 ? { severity: 'HIGH', reasons } : null;
}

const HOSTNAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * A blocklist feed's domains: one hostname per line or hosts-file lines (`0.0.0.0 bad.example`),
 * `#` comments and anything not a hostname ignored.
 */
export function parseDomainList(text: string): Set<string> {
  const hosts = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const host = line.replace(/#.*/, '').trim().split(/\s+/).at(-1)?.toLowerCase() ?? '';
    if (HOSTNAME.test(host)) {
      hosts.add(host);
    }
  }
  return hosts;
}
