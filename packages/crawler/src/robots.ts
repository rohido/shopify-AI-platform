import robotsParser from 'robots-parser';
import type { CookieJar } from './net/cookie-jar.js';
import type { SafeFetcher } from './net/safe-fetch.js';

export interface RobotsInfo {
  url: string;
  /** HTTP status of robots.txt, or null when it couldn't be fetched. */
  status: number | null;
  found: boolean;
  sitemaps: string[];
  crawlDelaySeconds: number | null;
  content: string | null;
  isAllowed(url: string): boolean;
}

const MAX_ROBOTS_BYTES = 512 * 1024;

/**
 * Loads and parses robots.txt. A missing (4xx) or unreachable file allows everything, matching how
 * search engines behave; the status is kept so the SEO module can report it.
 */
export async function loadRobots(
  fetcher: SafeFetcher,
  origin: string,
  userAgent: string,
  cookieJar?: CookieJar,
): Promise<RobotsInfo> {
  const url = new URL('/robots.txt', origin).href;
  let status: number | null = null;
  let content: string | null = null;
  try {
    const result = await fetcher.fetch(url, { ...(cookieJar ? { cookieJar } : {}) });
    status = result.status;
    if (result.status >= 200 && result.status < 300 && result.body) {
      content = result.body.subarray(0, MAX_ROBOTS_BYTES).toString('utf8');
    }
  } catch {
    status = null;
  }
  const robot = robotsParser(url, content ?? '');
  const delay = robot.getCrawlDelay(userAgent);
  return {
    url,
    status,
    found: content !== null,
    sitemaps: robot.getSitemaps(),
    crawlDelaySeconds: typeof delay === 'number' && Number.isFinite(delay) ? delay : null,
    content,
    isAllowed: (target) => robot.isAllowed(target, userAgent) ?? true,
  };
}
