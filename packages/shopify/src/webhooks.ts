import { z } from 'zod';
import type { AdminClient } from './admin-client.js';
import { ShopifyApiError } from './errors.js';
import { CREATE_WEBHOOK_MUTATION, WEBHOOK_SUBSCRIPTIONS_QUERY } from './queries.js';

/** Topics that keep the store snapshot fresh between full syncs (P3-07). */
export const SYNC_WEBHOOK_TOPICS = [
  'APP_UNINSTALLED',
  'PRODUCTS_CREATE',
  'PRODUCTS_UPDATE',
  'PRODUCTS_DELETE',
  'COLLECTIONS_CREATE',
  'COLLECTIONS_UPDATE',
  'COLLECTIONS_DELETE',
  'INVENTORY_LEVELS_UPDATE',
] as const;

const listSchema = z.object({
  webhookSubscriptions: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    nodes: z.array(
      z.object({ id: z.string(), topic: z.string(), uri: z.string().nullable().optional() }),
    ),
  }),
});

const createSchema = z.object({
  webhookSubscriptionCreate: z.object({
    webhookSubscription: z.object({ id: z.string(), topic: z.string() }).nullable(),
    userErrors: z.array(z.object({ message: z.string() })),
  }),
});

/** Idempotently subscribes the shop to every sync topic at `uri`; returns the topics it created. */
export async function ensureWebhookSubscriptions(
  client: AdminClient,
  uri: string,
): Promise<string[]> {
  const existing = new Set<string>();
  let cursor: string | null = null;
  do {
    const response: unknown = await client.request(WEBHOOK_SUBSCRIPTIONS_QUERY, { cursor });
    const page = listSchema.parse(response).webhookSubscriptions;
    for (const node of page.nodes) {
      if (node.uri === uri) {
        existing.add(node.topic);
      }
    }
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);

  const created: string[] = [];
  for (const topic of SYNC_WEBHOOK_TOPICS) {
    if (existing.has(topic)) {
      continue;
    }
    const result = createSchema.parse(
      await client.request(CREATE_WEBHOOK_MUTATION, { topic, uri }),
    ).webhookSubscriptionCreate;
    if (result.userErrors.length > 0 || !result.webhookSubscription) {
      throw new ShopifyApiError(
        `Could not subscribe to ${topic}: ${result.userErrors.map((error) => error.message).join('; ')}`,
        200,
        'WEBHOOK_SUBSCRIBE_FAILED',
      );
    }
    created.push(topic);
  }
  return created;
}
