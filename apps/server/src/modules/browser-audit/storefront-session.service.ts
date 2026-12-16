import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  StoreBlockedError,
  type StorefrontCookie,
  startEgressProxy,
  unlockStorefrontInBrowser,
  type WaitOptions,
} from '@qa/browser';
import {
  type AuditConfiguration,
  auditConfigurationSchema,
  type PageSnapshotMetadata,
  resolveAuditConfiguration,
} from '@qa/core';
import {
  CookieJar,
  createSafeFetcher,
  type StoreHeaders,
  siteHostsFor,
  unlockStorefront,
} from '@qa/crawler';
import {
  type CrawledPage,
  hasShop,
  platformOf,
  type SampledPage,
  sampleTemplates,
} from '@qa/engine';
import { SHOPIFY_ASSET_HOSTS } from '@qa/shopify';
import { UnrecoverableError } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { crawlerAccessSelect, storeHeadersFor } from '../../common/crawler/crawler-access.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { RunLifecycleService } from '../orchestrator/run-lifecycle.service.js';
import { isPausedStore } from '../store/store.mapper.js';
import { BrowserPool } from './browser-pool.service.js';

const MAX_BODY_BYTES = 20 * 1024 * 1024;
/** Caps of a session's egress proxy: a browser module's whole run, cached files excluded. */
const PROXY_MAX_CONNECTIONS = 5_000;
const PROXY_MAX_BYTES = 750 * 1024 * 1024;
/** Everything a browser module needs about the store for one audit. */
export interface StorefrontSession {
  testRunId: string;
  organizationId: string;
  projectId: string;
  configuration: AuditConfiguration;
  origin: string;
  crawled: CrawledPage[];
  sample: SampledPage[];
  /** False for a site without a shop (`hasShop`): a company's website, for example. */
  shop: boolean;
  /** The store takes no orders for now, as its admin says. */
  paused: boolean;
  /**
   * Chromium's only way out (D-046): an egress proxy for this session's allowed hosts — public
   * addresses, ports 80 and 443 — so the browser fetches with its own TLS and HTTP, like shoppers.
   */
  proxyUrl: string;
  /** Store hosts and the platform's asset CDN; everything else is blocked in the browser. */
  isAllowedHost: (host: string) => boolean;
  /** The store has a storefront password (the browser gets past it with `storefrontCookies`). */
  passwordProtected: boolean;
  /**
   * Cookies that get a browser past the storefront password; empty for open stores. Unlocked on
   * first use only — modules that never open the store don't touch it.
   */
  storefrontCookies(): Promise<StorefrontCookie[]>;
  userAgent: string;
  /** The merchant's crawler access signature as headers, for the store's hosts only (P9-09). */
  storeHeaders: StoreHeaders | undefined;
  /** What happens while the store keeps the audit out: the run page says so, a cancel ends it. */
  wait: WaitOptions;
  /**
   * Waits until the store may be contacted; false when it keeps refusing. For work that doesn't
   * go through the browser sessions' own gate (local Lighthouse).
   */
  admitted(): Promise<boolean>;
  close(): Promise<void>;
}

interface UnlockTarget {
  origin: string;
  password: string;
  proxyUrl: string;
  isAllowedHost: (host: string) => boolean;
  wait: WaitOptions;
  storeHeaders: StoreHeaders | undefined;
}

/**
 * Shared setup of the browser modules (UI, UX, local Lighthouse): the run's configuration, the
 * sampled templates (D-020), the session's egress proxy and the password unlock.
 */
@Injectable()
export class StorefrontSessionService {
  private readonly logger = new Logger(StorefrontSessionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
    private readonly browsers: BrowserPool,
    private readonly lifecycle: RunLifecycleService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  async open(testRunId: string, jobType: string): Promise<StorefrontSession> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        organizationId: true,
        projectId: true,
        configuration: true,
        project: {
          select: {
            ...crawlerAccessSelect,
            storefrontPasswordEncrypted: true,
            integration: { select: { shopInfo: true } },
          },
        },
      },
    });
    if (!run) {
      throw new UnrecoverableError('Audit not found');
    }
    const parsed = auditConfigurationSchema.safeParse(run.configuration);
    const configuration = parsed.success ? parsed.data : resolveAuditConfiguration();
    const origin = new URL(run.project.websiteUrl).origin;
    const pages = await this.prisma.page.findMany({
      where: {
        projectId: run.projectId,
        snapshots: { some: { testRunId } },
        httpStatus: 200,
        contentType: { contains: 'html' },
      },
      select: { url: true, finalUrl: true, pageType: true, depth: true, title: true },
    });
    const siteHosts = siteHostsFor(origin);
    // Links that ended on another site (e.g. the account login at the platform's sign-in
    // service) aren't store pages: nothing to render or judge there.
    const crawled = pages
      .map((page) => ({ ...page, url: page.finalUrl ?? page.url }))
      .filter((page) => siteHosts.has(new URL(page.url).hostname));
    const home = await this.prisma.pageSnapshot.findFirst({
      where: { testRunId, page: { pageType: 'HOME' } },
      select: { metadata: true },
    });
    const isHosted =
      run.project.integration !== null ||
      platformOf(home?.metadata as Partial<PageSnapshotMetadata> | null | undefined) !== null;
    const shop = hasShop(crawled, isHosted);
    const sample = sampleTemplates(crawled, {
      origin,
      shop,
      perPageType: configuration.samplesPerPageType,
      maxPages: configuration.maxSampledPages,
    });
    const isAllowedHost = (host: string) =>
      siteHosts.has(host) || SHOPIFY_ASSET_HOSTS.includes(host);
    const proxy = await startEgressProxy({
      isAllowedHost,
      ...this.network,
      maxConnections: PROXY_MAX_CONNECTIONS,
      maxBytes: PROXY_MAX_BYTES,
    });
    const passwordEncrypted = run.project.storefrontPasswordEncrypted;
    const wait = this.waiting(testRunId, jobType, origin);
    const storeHeaders = storeHeadersFor(run.project, this.secrets);
    let unlocking: Promise<StorefrontCookie[]> | undefined;
    return {
      testRunId,
      organizationId: run.organizationId,
      projectId: run.projectId,
      configuration,
      origin,
      crawled,
      sample,
      shop,
      paused: isPausedStore(run.project.integration?.shopInfo),
      proxyUrl: proxy.url,
      isAllowedHost,
      passwordProtected: passwordEncrypted !== null,
      storefrontCookies: () => {
        unlocking ??= passwordEncrypted
          ? this.unlock({
              origin,
              password: this.secrets.decrypt(passwordEncrypted),
              proxyUrl: proxy.url,
              isAllowedHost,
              wait,
              storeHeaders,
            })
          : Promise.resolve([]);
        return unlocking;
      },
      userAgent: this.config.crawlerUserAgent,
      wait,
      storeHeaders,
      admitted: () => this.browsers.gate.open(new URL(origin).hostname, wait),
      close: () => proxy.close(),
    };
  }

  /** Shows on the run page why a browser job stands still, and ends the wait with the audit. */
  private waiting(testRunId: string, jobType: string, origin: string): WaitOptions {
    const note = (message: string | null) =>
      void this.lifecycle
        .updateJobResult(testRunId, jobType, message ? { message } : {})
        .catch((error: unknown) => this.logger.warn({ err: error }, 'Progress update failed'));
    return {
      onWait: (until, kind) => {
        const minutes = Math.max(1, Math.round((until.getTime() - Date.now()) / 60_000));
        this.logger.warn(
          { testRunId, jobType, origin, kind, until },
          'The store refused the audit',
        );
        note(
          `Paused: the store’s ${kind === 'CHALLENGE' ? 'bot protection' : 'rate limit'} stopped the audit. It goes on in about ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        );
      },
      onWaitOver: () => note(null),
      shouldStop: () => this.lifecycle.isCancelled(testRunId),
    };
  }

  /**
   * In the browser first, like a shopper (D-046): the store sees the same browser and network path
   * as the checks that follow. The HTTP unlock (as in discovery) is the fallback when the browser
   * can't get through; when both fail, pages are reported as locked, never judged.
   */
  private async unlock(target: UnlockTarget): Promise<StorefrontCookie[]> {
    try {
      const result = await unlockStorefrontInBrowser(await this.browsers.get(), {
        origin: target.origin,
        password: target.password,
        proxyUrl: target.proxyUrl,
        isAllowedHost: target.isAllowedHost,
        userAgent: this.config.crawlerUserAgent,
        gate: this.browsers.gate,
        assetCache: this.browsers.assetCache,
        wait: target.wait,
        ...(target.storeHeaders ? { storeHeaders: target.storeHeaders } : {}),
      });
      if (result.status === 'INVALID_PASSWORD') {
        this.logger.warn({ origin: target.origin }, 'The store rejected its storefront password');
      }
      return result.status === 'OK' ? result.cookies : [];
    } catch (error) {
      if (error instanceof StoreBlockedError) {
        // The store keeps refusing: asking over HTTP would only be one more request.
        return [];
      }
      this.logger.warn(
        { err: error, origin: target.origin },
        'Storefront unlock in the browser failed; trying over HTTP',
      );
    }
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      timeoutMs: 20_000,
      retries: 1,
      maxBodyBytes: MAX_BODY_BYTES,
      ...(target.storeHeaders ? { storeHeaders: target.storeHeaders } : {}),
      ...this.network,
    });
    try {
      const jar = new CookieJar();
      await unlockStorefront(fetcher, target.origin, target.password, jar);
      return (jar.header(`${target.origin}/`) ?? '')
        .split(/;\s*/)
        .filter(Boolean)
        .map((pair) => {
          const index = pair.indexOf('=');
          return { name: pair.slice(0, index), value: pair.slice(index + 1), url: target.origin };
        });
    } catch (error) {
      this.logger.warn(
        { err: error, origin: target.origin },
        'The storefront could not be unlocked; its pages will be reported as locked',
      );
      return [];
    } finally {
      await fetcher.close();
    }
  }
}
