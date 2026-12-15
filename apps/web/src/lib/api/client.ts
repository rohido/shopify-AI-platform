import { API_PREFIX, type ApiErrorBody, type ApiFieldError, type ErrorCode } from '@qa/core';

export const API_BASE = `/${API_PREFIX}`;
export const ORG_HEADER = 'x-organization-id';

/** Error thrown for every non-2xx API response, carrying the server's ApiErrorBody. */
export class ApiError extends Error {
  readonly status: number;
  readonly errorCode: ErrorCode;
  readonly details: ApiFieldError[];

  constructor(status: number, body: Partial<ApiErrorBody> | null) {
    super(body?.message ?? 'Something went wrong. Please try again.');
    this.name = 'ApiError';
    this.status = status;
    this.errorCode = body?.errorCode ?? 'INTERNAL_ERROR';
    this.details = body?.details ?? [];
  }
}

export function isApiError(error: unknown, status?: number): error is ApiError {
  return error instanceof ApiError && (status === undefined || error.status === status);
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Sent as it is instead of a JSON body. */
  file?: File;
  orgId?: string;
  signal?: AbortSignal;
}

/** Same-origin JSON fetch against the API (proxied by Next.js rewrites; cookie is first-party). */
export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.file) {
    headers['content-type'] = options.file.type;
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  if (options.orgId) {
    headers[ORG_HEADER] = options.orgId;
  }
  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.file ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
    credentials: 'same-origin',
    signal: options.signal ?? null,
  });
  if (response.status === 204) {
    return undefined as T;
  }
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, data as Partial<ApiErrorBody> | null);
  }
  return data as T;
}
