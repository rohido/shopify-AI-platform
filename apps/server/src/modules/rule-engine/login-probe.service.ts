import { Inject, Injectable } from '@nestjs/common';
import { createSafeFetcher, type SafeFetcher, type StoreHeaders } from '@qa/crawler';
import { hasPasswordField, LOGIN_PAGE_HEADERS, type LoginPage, type LoginScan } from '@qa/engine';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';

/** Enough of a page to find its login form; the rest is never downloaded. */
const PAGE_BYTES = 1024 * 1024;
const TIMEOUT_MS = 15_000;
/** Redirects followed on the site's own hosts (`/account` → `/account/login`). */
const MAX_HOPS = 3;
const TOO_MANY_REQUESTS = 429;

const pick = (headers: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    LOGIN_PAGE_HEADERS.flatMap((name) =>
      headers[name] === undefined ? [] : [[name, headers[name]]],
    ),
  );

/**
 * The STANDARD scan level's look at a self-hosted site's login pages (P11-05, D-061): the first
 * few the crawl links to, each opened like a visitor would — a plain GET, one at a time, redirects
 * followed only on the site's own hosts. Nothing is submitted; the first 429 ends the round.
 */
@Injectable()
export class LoginProbeService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  async probe(
    candidates: readonly string[],
    siteHosts: readonly string[],
    storeHeaders: StoreHeaders | undefined,
  ): Promise<LoginScan> {
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      maxBodyBytes: PAGE_BYTES,
      timeoutMs: TIMEOUT_MS,
      retries: 0,
      ...(storeHeaders ? { storeHeaders } : {}),
      ...this.network,
    });
    const hosts = new Set(siteHosts);
    const pages: LoginPage[] = [];
    const unreachable: string[] = [];
    try {
      for (const url of candidates.slice(0, this.config.securityLogin.pageLimit)) {
        try {
          const page = await this.read(fetcher, url, hosts);
          pages.push(page);
          if (page.status === TOO_MANY_REQUESTS) {
            break;
          }
        } catch {
          unreachable.push(url);
        }
      }
    } finally {
      await fetcher.close();
    }
    return { candidates: [...candidates], pages, unreachable };
  }

  private async read(
    fetcher: SafeFetcher,
    url: string,
    hosts: ReadonlySet<string>,
  ): Promise<LoginPage> {
    let current = url;
    for (let hop = 0; ; hop += 1) {
      const response = await fetcher.fetch(current, { followRedirects: false });
      const location = response.headers.location;
      const redirect = response.status >= 300 && response.status < 400 && location;
      if (redirect && hop < MAX_HOPS) {
        const next = new URL(location, current);
        if (!hosts.has(next.hostname)) {
          // Handed to an identity provider or the platform: not a page the site serves.
          return {
            url,
            finalUrl: current,
            status: response.status,
            headers: pick(response.headers),
            passwordField: false,
            offSite: next.hostname,
          };
        }
        current = next.href;
        continue;
      }
      return {
        url,
        finalUrl: current,
        status: response.status,
        headers: pick(response.headers),
        passwordField: response.body !== null && hasPasswordField(response.body.toString('utf8')),
        offSite: null,
      };
    }
  }
}
