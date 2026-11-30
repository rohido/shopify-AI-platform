import { Injectable } from '@nestjs/common';
import { SHOPIFY_SYNC_JOB_TYPE } from '@qa/core';
import type { StoreOfferIndex } from '@qa/engine';
import { adminUrl, storefrontId } from '@qa/shopify';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/**
 * The store catalogue (prices, inventory) for cross-checking product structured data (P7-01).
 * Only a sync that completed in this audit counts: the storefront is never judged against stale
 * admin data.
 */
@Injectable()
export class StoreOfferLoader {
  constructor(private readonly prisma: PrismaService) {}

  async load(testRunId: string, projectId: string): Promise<StoreOfferIndex | null> {
    const [sync, integration] = await Promise.all([
      this.prisma.testJob.findFirst({
        where: { testRunId, jobType: SHOPIFY_SYNC_JOB_TYPE },
        select: { status: true },
      }),
      this.prisma.projectIntegration.findUnique({
        where: { projectId },
        select: { shopDomain: true, shopInfo: true },
      }),
    ]);
    const currency = (integration?.shopInfo as { currencyCode?: unknown } | null)?.currencyCode;
    if (!integration || sync?.status !== 'COMPLETED' || typeof currency !== 'string') {
      return null;
    }
    const products = await this.prisma.product.findMany({
      where: { projectId },
      orderBy: { handle: 'asc' },
      select: {
        externalId: true,
        handle: true,
        title: true,
        variants: {
          orderBy: { position: 'asc' },
          select: {
            externalId: true,
            title: true,
            sku: true,
            price: true,
            inventoryTracked: true,
            inventoryPolicy: true,
            inventoryQuantity: true,
          },
        },
      },
    });
    return {
      currency,
      products: products.map((product) => ({
        externalId: product.externalId,
        handle: product.handle,
        title: product.title,
        adminUrl: adminUrl(integration.shopDomain, product.externalId),
        variants: product.variants.map((variant) => ({
          externalId: variant.externalId,
          storefrontId: storefrontId(variant.externalId),
          title: variant.title,
          sku: variant.sku,
          price:
            variant.price.decimalPlaces() <= 2
              ? variant.price.toFixed(2)
              : variant.price.toString(),
          inventoryTracked: variant.inventoryTracked,
          inventoryPolicy: variant.inventoryPolicy,
          inventoryQuantity: variant.inventoryQuantity,
        })),
      })),
    };
  }
}
