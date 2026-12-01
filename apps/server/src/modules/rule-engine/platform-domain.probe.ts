import { Inject, Injectable } from '@nestjs/common';
import type { PlatformDomainFacts } from '@qa/engine';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { TransportProbeService } from './transport-probe.service.js';

/**
 * How the store's permanent platform domain (`<store>.myshopify.com`) answers (P7-02). Probed only
 * for connected stores — the domain is then known, never guessed from page scripts — with one
 * request through the SSRF-guarded fetcher, redirects not followed.
 */
@Injectable()
export class PlatformDomainProbe {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transport: TransportProbeService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async probe(
    projectId: string,
    siteHosts: readonly string[],
  ): Promise<PlatformDomainFacts | null> {
    const integration = await this.prisma.projectIntegration.findUnique({
      where: { projectId },
      select: { shopDomain: true },
    });
    const domain = integration?.shopDomain;
    if (!domain || siteHosts.includes(domain)) {
      return null;
    }
    // Plain HTTP only where the Shopify client may use it too (local mock, never production).
    const scheme = this.config.shopifyInsecureHttp ? 'http' : 'https';
    const url = new URL(`${scheme}://${domain}/`).href;
    return { domain, url, ...(await this.transport.redirectOf(url)) };
  }
}
