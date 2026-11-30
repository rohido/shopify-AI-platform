import { API_BASE } from './client';

/**
 * Same-origin URL of a CSV download. Links can't send headers, so the organization goes in the
 * query (the API's org guard accepts `?organizationId=`); the session cookie authenticates.
 */
export function downloadUrl(
  path: string,
  orgId: string,
  params: Record<string, string | number | undefined> = {},
): string {
  const query = new URLSearchParams({ organizationId: orgId });
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      query.set(key, String(value));
    }
  }
  return `${API_BASE}${path}?${query}`;
}
