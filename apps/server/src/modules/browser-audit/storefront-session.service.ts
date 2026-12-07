import { Inject, Injectable } from '@nestjs/common';
import {
  type AuditConfiguration,
  auditConfigurationSchema,
  resolveAuditConfiguration,
} from '@qa/core';
import {
  CookieJar,
  createSafeFetcher,
  type SafeFetcher,
  siteHostsFor,
  unlockStorefront,
} from '@qa/crawler';
import { type CrawledPage, type SampledPage, sampleTemplates } from '@qa/engine';
import { SHOPIFY_ASSET_HOSTS } from '@qa/shopify';
import { UnrecoverableError } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';

const MAX_BODY_BYTES = 20 * 1024 * 1024;

/** Everything a browser module needs about the store for one audit. */
export interface StorefrontSession {
  testRunId: string;
  organizationId: string;
  projectId: string;
  configuration: AuditConfiguration;
  origin: string;
  crawled: CrawledPage[];
  sample: SampledPage[];
  fetcher: SafeFetcher;
  /** Store hosts and the platform's asset CDN; everything else is blocked in the browser. */
  isAllowedHost: (host: string) => boolean;
  /** The store has a storefront password (the browser gets past it with `cookies`). */
  passwordProtected: boolean;
  /** Storefront-password unlock cookie, when the store is protected. */
  cookies: { name: string; value: string; url: string }[];
  userAgent: string;
  close(): Promise<void>;
}

/**
 * Shared setup of the browser modules (UI, UX, local Lighthouse): the run's configuration, the
 * sampled templates (D-020), a guarded fetcher every browser request goes through, and the
 * password unlock.
 */
@Injectable()
export class StorefrontSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  async open(testRunId: string): Promise<StorefrontSession> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        organizationId: true,
        projectId: true,
        configuration: true,
        project: { select: { websiteUrl: true, storefrontPasswordEncrypted: true } },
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
    const sample = sampleTemplates(crawled, {
      origin,
      perPageType: configuration.samplesPerPageType,
      maxPages: configuration.maxSampledPages,
    });
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      timeoutMs: 20_000,
      retries: 1,
      maxBodyBytes: MAX_BODY_BYTES,
      ...this.network,
    });
    try {
      const cookies = await this.unlockCookies(
        fetcher,
        origin,
        run.project.storefrontPasswordEncrypted,
      );
      return {
        testRunId,
        organizationId: run.organizationId,
        projectId: run.projectId,
        configuration,
        origin,
        crawled,
        sample,
        fetcher,
        isAllowedHost: (host) => siteHosts.has(host) || SHOPIFY_ASSET_HOSTS.includes(host),
        passwordProtected: run.project.storefrontPasswordEncrypted !== null,
        cookies,
        userAgent: this.config.crawlerUserAgent,
        close: () => fetcher.close(),
      };
    } catch (error) {
      await fetcher.close();
      throw error;
    }
  }

  /** Cookies that get the browser past a storefront password (same unlock as discovery). */
  private async unlockCookies(
    fetcher: SafeFetcher,
    origin: string,
    passwordEncrypted: string | null,
  ): Promise<{ name: string; value: string; url: string }[]> {
    if (!passwordEncrypted) {
      return [];
    }
    const jar = new CookieJar();
    await unlockStorefront(fetcher, origin, this.secrets.decrypt(passwordEncrypted), jar);
    return (jar.header(`${origin}/`) ?? '')
      .split(/;\s*/)
      .filter(Boolean)
      .map((pair) => {
        const index = pair.indexOf('=');
        return { name: pair.slice(0, index), value: pair.slice(index + 1), url: origin };
      });
  }
}
