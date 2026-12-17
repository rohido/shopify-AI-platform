import { z } from 'zod';
import type { AdminClient } from './admin-client.js';
import { ShopifyApiError } from './errors.js';
import { BULK_OPERATION_QUERY, RUN_BULK_QUERY_MUTATION } from './queries.js';
import type { ShopifyTransport } from './transport.js';

const runResultSchema = z.object({
  bulkOperationRunQuery: z.object({
    bulkOperation: z.object({ id: z.string(), status: z.string() }).nullable(),
    userErrors: z.array(z.object({ message: z.string(), code: z.string().nullable().optional() })),
  }),
});

const statusSchema = z.object({
  bulkOperation: z
    .object({
      id: z.string(),
      status: z.string(),
      errorCode: z.string().nullable(),
      objectCount: z.union([z.string(), z.number()]).nullable().optional(),
      rootObjectCount: z.union([z.string(), z.number()]).nullable().optional(),
      url: z.string().nullable(),
      partialDataUrl: z.string().nullable(),
    })
    .nullable(),
});

export interface BulkRunOptions {
  signal?: AbortSignal;
  /** First poll delay; grows ×1.5 up to `maxPollIntervalMs`. */
  pollIntervalMs?: number;
  maxPollIntervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Starts a grouped bulk query (each child line directly follows its parent) and waits for it.
 * Returns the JSONL URL, or null when the query matched nothing.
 */
export async function runBulkQuery(
  client: AdminClient,
  query: string,
  options: BulkRunOptions = {},
): Promise<string | null> {
  const sleep = options.sleep ?? defaultSleep;
  const started = runResultSchema.parse(
    await client
      .request(RUN_BULK_QUERY_MUTATION, { query, groupObjects: true }, options)
      .catch((error: unknown) => {
        throw error instanceof ShopifyApiError && error.code === 'ACCESS_DENIED'
          ? new ShopifyApiError(bulkFailureMessage(error.code), error.status, error.code)
          : error;
      }),
  ).bulkOperationRunQuery;
  const operation = started.bulkOperation;
  if (!operation || started.userErrors.length > 0) {
    const first = started.userErrors[0];
    throw new ShopifyApiError(
      `Bulk query rejected: ${started.userErrors.map((error) => error.message).join('; ') || 'no operation created'}`,
      200,
      first?.code ?? 'BULK_REJECTED',
    );
  }
  const deadline = Date.now() + (options.timeoutMs ?? 30 * 60_000);
  let interval = options.pollIntervalMs ?? 1_000;
  for (;;) {
    if (options.signal?.aborted) {
      throw new ShopifyApiError('Bulk query cancelled', null, 'CANCELLED');
    }
    await sleep(interval);
    const status = statusSchema.parse(
      await client.request(BULK_OPERATION_QUERY, { id: operation.id }, options),
    ).bulkOperation;
    if (!status) {
      throw new ShopifyApiError('Bulk operation disappeared', 200, 'BULK_NOT_FOUND');
    }
    if (status.status === 'COMPLETED') {
      return status.url;
    }
    if (status.status === 'FAILED' || status.status === 'CANCELED' || status.status === 'EXPIRED') {
      throw new ShopifyApiError(
        bulkFailureMessage(status.errorCode),
        200,
        status.errorCode ?? status.status,
      );
    }
    if (Date.now() > deadline) {
      throw new ShopifyApiError('Bulk query took too long', null, 'BULK_TIMEOUT');
    }
    interval = Math.min(interval * 1.5, options.maxPollIntervalMs ?? 10_000);
  }
}

function bulkFailureMessage(code: string | null): string {
  switch (code) {
    case 'ACCESS_DENIED':
      return 'Shopify doesn’t let the app read stores: bulk queries are switched off for it. Whoever runs the app switches them on in the Dev Dashboard, under Settings → Access requests';
    case 'TIMEOUT':
      return 'Shopify timed out running the bulk query';
    default:
      return `Bulk query failed${code ? ` (${code})` : ''}`;
  }
}

/** Streams a JSONL export line by line (no size cap, constant memory). */
export async function* readJsonl(
  transport: ShopifyTransport,
  url: string,
  signal?: AbortSignal,
): AsyncGenerator<unknown> {
  const response = await transport.fetcher.stream(url, {
    timeoutMs: 15 * 60_000,
    ...(signal ? { signal } : {}),
  });
  if (response.status >= 400) {
    throw new ShopifyApiError(
      `Downloading bulk results failed (HTTP ${response.status})`,
      response.status,
      'BULK_DOWNLOAD_FAILED',
    );
  }
  let carry = '';
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    carry += decoder.decode(chunk, { stream: true });
    let newline = carry.indexOf('\n');
    while (newline !== -1) {
      const line = carry.slice(0, newline).trim();
      carry = carry.slice(newline + 1);
      if (line) {
        yield JSON.parse(line) as unknown;
      }
      newline = carry.indexOf('\n');
    }
  }
  const last = (carry + decoder.decode()).trim();
  if (last) {
    yield JSON.parse(last) as unknown;
  }
}

export interface BulkGroup {
  parent: Record<string, unknown>;
  children: Record<string, unknown>[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Groups grouped-export lines: a line without `__parentId` starts a new parent. */
export async function* groupBulkLines(lines: AsyncIterable<unknown>): AsyncGenerator<BulkGroup> {
  let current: BulkGroup | null = null;
  for await (const line of lines) {
    if (!isRecord(line)) {
      continue;
    }
    if (line.__parentId === undefined) {
      if (current) {
        yield current;
      }
      current = { parent: line, children: [] };
    } else if (current && line.__parentId === current.parent.id) {
      current.children.push(line);
    }
  }
  if (current) {
    yield current;
  }
}
