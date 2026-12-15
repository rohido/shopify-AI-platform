import type { ClientErrorInput } from '@qa/core';
import { API_BASE } from './api/client';

/** A page that keeps failing shouldn't keep reporting. */
const MAX_REPORTS = 10;
const reported = new Set<string>();

/**
 * Sends an unexpected error to our own API, which passes it on without who or which store it was
 * about (P13-05). Best effort: without a session, or when the request fails, it is dropped.
 */
export function reportError(error: unknown): void {
  const { name, message, stack } =
    error instanceof Error ? error : { name: 'Error', message: String(error), stack: undefined };
  const key = `${name}:${message}`;
  if (reported.has(key) || reported.size >= MAX_REPORTS) {
    return;
  }
  reported.add(key);
  const report: ClientErrorInput = {
    name: name.slice(0, 100),
    message: message.slice(0, 1_000),
    ...(stack ? { stack: stack.slice(0, 8_000) } : {}),
    path: window.location.pathname.slice(0, 500),
  };
  void fetch(`${API_BASE}/client-errors`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(report),
    credentials: 'same-origin',
    keepalive: true,
  }).catch(() => undefined);
}
