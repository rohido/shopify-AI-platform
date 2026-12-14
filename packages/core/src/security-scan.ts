/**
 * How far an audit's security checks may go (D-002, D-057): from what any visitor's browser loads
 * to non-destructive tests the site owner has authorized for one audit.
 */
export const SECURITY_SCAN_LEVELS = ['PASSIVE', 'STANDARD', 'AUTHORIZED_ACTIVE'] as const;
export type SecurityScanLevel = (typeof SECURITY_SCAN_LEVELS)[number];

/** Whether an audit at `level` may run a check that needs `needed`. */
export function scanLevelAllows(level: SecurityScanLevel, needed: SecurityScanLevel): boolean {
  return SECURITY_SCAN_LEVELS.indexOf(level) >= SECURITY_SCAN_LEVELS.indexOf(needed);
}

/**
 * What an admin confirms for one audit at `AUTHORIZED_ACTIVE`. Recorded word for word in the audit
 * log: change it only with a new wording, never silently.
 */
export const ACTIVE_SCAN_CONSENT =
  'I am authorized by the owner of this website to run non-destructive security tests against it during this audit.';
