import { createSafeFetcher, type FetchResult, type SafeFetcherOptions } from '@qa/crawler';
import type { z } from 'zod';
import {
  type FigmaFile,
  type FigmaFileMeta,
  fileMetaResponse,
  fileResponse,
  imagesResponse,
  meResponse,
  TOKEN_HEADER,
} from './api.js';
import { FigmaApiError } from './errors.js';

export interface FigmaClientOptions {
  token: string;
  /** Figma's API origin (`FIGMA_API_URL`). */
  apiUrl: string;
  userAgent: string;
  /** The largest response taken in, in bytes: a whole document or one image. */
  maxBodyBytes: number;
  /** Per request, body included. */
  timeoutMs?: number;
  /** Test and local seams: connect overrides for a mock API, private addresses. */
  network?: Pick<SafeFetcherOptions, 'allowPrivateNetworks' | 'connectOverrides' | 'lookup'>;
}

export interface FigmaUser {
  id: string;
  handle: string;
}

/**
 * Figma's REST API with a personal access token (D-056). Tier-1 requests (`file`,
 * `exportImages`) are scarce on most seats and plans: callers ask for them only when needed, and
 * nothing here repeats a request Figma refused.
 */
export interface FigmaClient {
  /** Who the token belongs to (tier 3). */
  me(): Promise<FigmaUser>;
  /** A file's name and version (tier 3): cheap enough for every sync. */
  fileMeta(fileKey: string): Promise<FigmaFileMeta>;
  /** The whole document (tier 1). */
  file(fileKey: string): Promise<FigmaFile>;
  /**
   * Renders frames to PNG in one request (tier 1), each at its own bounds and scale 1. Maps each
   * id to a download link, or null where Figma couldn't render it.
   */
  exportImages(fileKey: string, nodeIds: readonly string[]): Promise<Map<string, string | null>>;
  /** Downloads a rendered image from Figma's storage (no API request). */
  download(url: string): Promise<Buffer>;
  close(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 60_000;

export function createFigmaClient(options: FigmaClientOptions): FigmaClient {
  const shared = {
    userAgent: options.userAgent,
    maxBodyBytes: options.maxBodyBytes,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...options.network,
  };
  // Every try counts against the account's limit, and Figma asks callers to wait on a 429.
  const api = createSafeFetcher({ ...shared, retries: 0 });
  // Rendered images come from Figma's storage, outside the API limits.
  const storage = createSafeFetcher(shared);
  const base = options.apiUrl.replace(/\/+$/, '');
  const megabytes = Math.round(options.maxBodyBytes / (1024 * 1024));

  async function get<T>(path: string, schema: z.ZodType<T>, what: string): Promise<T> {
    let response: FetchResult;
    try {
      response = await api.fetch(`${base}${path}`, {
        headers: { [TOKEN_HEADER]: options.token, accept: 'application/json' },
        followRedirects: false,
      });
    } catch (error) {
      throw unreachable(error);
    }
    refuseOn(response, what);
    if (response.bodyTruncated) {
      throw new FigmaApiError('TOO_LARGE', `${what} is larger than ${megabytes} MB`, 200);
    }
    const parsed = schema.safeParse(jsonOf(response));
    if (!parsed.success) {
      throw new FigmaApiError('BAD_RESPONSE', `Figma sent ${what} in an unexpected shape`, 200);
    }
    return parsed.data;
  }

  return {
    async me() {
      return get('/v1/me', meResponse, 'the account');
    },
    async fileMeta(fileKey) {
      return (
        await get(`/v1/files/${encodeURIComponent(fileKey)}/meta`, fileMetaResponse, 'the file')
      ).file;
    },
    async file(fileKey) {
      return get(`/v1/files/${encodeURIComponent(fileKey)}`, fileResponse, 'the file');
    },
    async exportImages(fileKey, nodeIds) {
      if (nodeIds.length === 0) {
        return new Map();
      }
      const query = new URLSearchParams({
        ids: nodeIds.join(','),
        format: 'png',
        scale: '1',
        use_absolute_bounds: 'true',
      });
      const answer = await get(
        `/v1/images/${encodeURIComponent(fileKey)}?${query}`,
        imagesResponse,
        'the frame images',
      );
      if (answer.err) {
        throw new FigmaApiError('BAD_RESPONSE', `Figma couldn't render the frames: ${answer.err}`);
      }
      return new Map(nodeIds.map((id) => [id, answer.images[id] ?? null]));
    },
    async download(url) {
      let response: FetchResult;
      try {
        response = await storage.fetch(url, { followRedirects: true });
      } catch (error) {
        throw unreachable(error);
      }
      if (response.status !== 200 || !response.body) {
        throw new FigmaApiError(
          'BAD_RESPONSE',
          `A rendered frame couldn't be downloaded (HTTP ${response.status})`,
          response.status,
        );
      }
      if (response.bodyTruncated) {
        throw new FigmaApiError('TOO_LARGE', `A rendered frame is larger than ${megabytes} MB`);
      }
      return response.body;
    },
    async close() {
      await Promise.all([api.close(), storage.close()]);
    },
  };
}

/** Turns Figma's refusals into typed errors; a 2xx passes. */
function refuseOn(response: FetchResult, what: string): void {
  const { status } = response;
  if (status >= 200 && status < 300) {
    return;
  }
  const said = errorTextOf(response);
  if (status === 429) {
    const retryAfter = Number(response.headers['retry-after']);
    throw new FigmaApiError(
      'RATE_LIMITED',
      'Figma’s request limit for this account is used up',
      429,
      {
        retryAfterS: Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : null,
        planTier: response.headers['x-figma-plan-tier'] ?? null,
        limitType: response.headers['x-figma-rate-limit-type'] ?? null,
        upgradeLink: response.headers['x-figma-upgrade-link'] ?? null,
      },
    );
  }
  if (status === 401 || (status === 403 && /token|scope|expired/i.test(said))) {
    throw new FigmaApiError(
      'AUTH',
      `Figma refused the access token${said ? ` (${said})` : ''}`,
      status,
    );
  }
  if (status === 403 || status === 404) {
    throw new FigmaApiError(
      'NOT_FOUND',
      `The connected Figma account can't open ${what}${said ? ` (${said})` : ''}`,
      status,
    );
  }
  if (status >= 500) {
    throw new FigmaApiError(
      'UNAVAILABLE',
      `Figma is unavailable (HTTP ${status}${said ? `: ${said}` : ''})`,
      status,
    );
  }
  throw new FigmaApiError(
    'BAD_RESPONSE',
    `Figma refused the request for ${what} (HTTP ${status}${said ? `: ${said}` : ''})`,
    status,
  );
}

function jsonOf(response: FetchResult): unknown {
  try {
    return JSON.parse(response.body?.toString('utf8') ?? '');
  } catch {
    throw new FigmaApiError(
      'BAD_RESPONSE',
      'Figma sent something that isn’t JSON',
      response.status,
    );
  }
}

/** Figma's own words for an error (`err` or `message`), when it sent JSON. */
function errorTextOf(response: FetchResult): string {
  try {
    const body: unknown = JSON.parse(response.body?.toString('utf8') ?? '');
    if (typeof body === 'object' && body !== null) {
      const text = 'err' in body ? body.err : 'message' in body ? body.message : null;
      return typeof text === 'string' ? text.slice(0, 200) : '';
    }
  } catch {
    // Not JSON: the status says it all.
  }
  return '';
}

function unreachable(error: unknown): FigmaApiError {
  return new FigmaApiError(
    'UNAVAILABLE',
    `Figma couldn't be reached (${error instanceof Error ? error.message.split('\n')[0] : 'network error'})`,
  );
}
