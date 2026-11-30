/** Visual baselines are per path + query, so host or trailing-slash changes don't reset them. */
export function pageKeyOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname.replace(/\/+$/, '') || '/'}${parsed.search}`;
}
