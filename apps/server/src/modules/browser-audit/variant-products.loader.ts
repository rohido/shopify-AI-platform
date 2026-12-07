import { Injectable } from '@nestjs/common';
import { MAX_VARIANT_PRODUCTS, type VariantProductPlan } from '@qa/browser';
import { type ChannelPublication, SHOPIFY_SYNC_JOB_TYPE } from '@qa/core';
import { isPublishedOn, ONLINE_STORE_CHANNEL, variantPurchasable } from '@qa/engine';
import { storefrontId } from '@qa/shopify';
import { PrismaService } from '../../common/prisma/prisma.service.js';

const handleOf = (url: string): string | null =>
  /\/products\/([^/?#]+)/.exec(new URL(url).pathname)?.[1] ?? null;

const asPublications = (value: unknown): ChannelPublication[] =>
  Array.isArray(value) ? (value as ChannelPublication[]) : [];

/**
 * Products for the variant matrix (P9-01): the sampled product pages first, then live products
 * with the most variants. With the store connected and synced in this audit, each carries its
 * admin truth; otherwise the sampled pages are checked against the platform's own data only.
 */
@Injectable()
export class VariantProductsLoader {
  constructor(private readonly prisma: PrismaService) {}

  async load(
    testRunId: string,
    projectId: string,
    origin: string,
    sampledProductUrls: readonly string[],
  ): Promise<VariantProductPlan[]> {
    const sampled = sampledProductUrls.flatMap((url) => {
      const handle = handleOf(url);
      return handle ? [{ url, handle }] : [];
    });
    const [sync, integration] = await Promise.all([
      this.prisma.testJob.findFirst({
        where: { testRunId, jobType: SHOPIFY_SYNC_JOB_TYPE },
        select: { status: true },
      }),
      this.prisma.projectIntegration.findUnique({
        where: { projectId },
        select: { shopInfo: true },
      }),
    ]);
    const currency = (integration?.shopInfo as { currencyCode?: unknown } | null)?.currencyCode;
    if (sync?.status !== 'COMPLETED' || typeof currency !== 'string') {
      return sampled.slice(0, MAX_VARIANT_PRODUCTS).map(({ url }) => ({ url, admin: null }));
    }
    const products = await this.prisma.product.findMany({
      where: { projectId, status: 'ACTIVE' },
      select: {
        handle: true,
        title: true,
        publications: true,
        variants: {
          orderBy: { position: 'asc' },
          select: {
            externalId: true,
            title: true,
            price: true,
            inventoryTracked: true,
            inventoryPolicy: true,
            inventoryQuantity: true,
          },
        },
      },
    });
    const live = products.filter(
      (product) =>
        product.variants.length > 1 &&
        isPublishedOn(asPublications(product.publications), ONLINE_STORE_CHANNEL),
    );
    const rank = new Map(sampled.map(({ handle }, index) => [handle, index]));
    const ordered = [...live].sort(
      (a, b) =>
        (rank.get(a.handle) ?? Number.MAX_SAFE_INTEGER) -
          (rank.get(b.handle) ?? Number.MAX_SAFE_INTEGER) ||
        b.variants.length - a.variants.length ||
        a.handle.localeCompare(b.handle),
    );
    return ordered.slice(0, MAX_VARIANT_PRODUCTS).map((product) => ({
      url:
        sampled.find(({ handle }) => handle === product.handle)?.url ??
        `${origin}/products/${product.handle}`,
      admin: {
        title: product.title,
        currency,
        variants: product.variants.flatMap((variant) => {
          const id = Number(storefrontId(variant.externalId));
          return Number.isFinite(id) && id > 0
            ? [
                {
                  id,
                  title: variant.title,
                  price:
                    variant.price.decimalPlaces() <= 2
                      ? variant.price.toFixed(2)
                      : variant.price.toString(),
                  available: variantPurchasable(variant),
                },
              ]
            : [];
        }),
      },
    }));
  }
}
