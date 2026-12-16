import type { ShopInfo, StoreConnectionDto, StoreDataCounts, SyncRunDto } from '@qa/core';
import { isPaused, missingScopes } from '@qa/shopify';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';

const countsSchema = z.object({
  products: z.number(),
  variants: z.number(),
  media: z.number(),
  inventoryLevels: z.number(),
  locations: z.number(),
  collections: z.number(),
  blogs: z.number(),
  articles: z.number(),
  pages: z.number(),
});

const shopInfoSchema = z.object({
  externalId: z.string(),
  name: z.string(),
  platformDomain: z.string(),
  primaryDomain: z.string(),
  primaryUrl: z.string(),
  currencyCode: z.string(),
  timezone: z.string(),
  planName: z.string().nullable(),
  isDevelopment: z.boolean(),
  isPlus: z.boolean(),
});

export const syncRunSelect = {
  id: true,
  status: true,
  trigger: true,
  testRunId: true,
  counts: true,
  errorMessage: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
} as const satisfies Prisma.SyncRunSelect;

export const integrationSelect = {
  mode: true,
  status: true,
  statusMessage: true,
  shopDomain: true,
  clientId: true,
  scopes: true,
  shopInfo: true,
  connectedAt: true,
  accessTokenExpiresAt: true,
} as const satisfies Prisma.ProjectIntegrationSelect;

type SyncRunRow = Prisma.SyncRunGetPayload<{ select: typeof syncRunSelect }>;
type IntegrationRow = Prisma.ProjectIntegrationGetPayload<{ select: typeof integrationSelect }>;

/** What the admin last said about the store; null until it was read. */
function parseShopInfo(value: unknown): ShopInfo | null {
  const parsed = shopInfoSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Going by what its admin last said: it shows its pages but takes no orders. */
export const isPausedStore = (shopInfo: unknown): boolean =>
  isPaused(parseShopInfo(shopInfo)?.planName ?? null);

export function parseCounts(value: unknown): StoreDataCounts | null {
  const parsed = countsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function toSyncRunDto(row: SyncRunRow): SyncRunDto {
  return {
    id: row.id,
    status: row.status,
    trigger: row.trigger,
    testRunId: row.testRunId,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    counts: parseCounts(row.counts),
    errorMessage: row.errorMessage,
  };
}

/** Never includes tokens or secrets — only what the UI needs to show the connection. */
export function toConnectionDto(
  row: IntegrationRow,
  lastSync: SyncRunRow | null,
): StoreConnectionDto {
  const shop = parseShopInfo(row.shopInfo);
  let shopSummary: Omit<ShopInfo, 'externalId'> | null = null;
  if (shop) {
    const { externalId: _externalId, ...rest } = shop;
    shopSummary = rest;
  }
  return {
    provider: 'SHOPIFY',
    mode: row.mode,
    status: row.status,
    statusMessage: row.statusMessage,
    shopDomain: row.shopDomain,
    shop: shopSummary,
    scopes: row.scopes,
    missingScopes: missingScopes(row.scopes),
    usesProjectApp: row.clientId !== null,
    connectedAt: row.connectedAt.toISOString(),
    tokenExpiresAt: row.accessTokenExpiresAt?.toISOString() ?? null,
    lastSync: lastSync ? toSyncRunDto(lastSync) : null,
  };
}
