import { type RunTrigger, type SecurityScanLevel, scanLevelAllows } from '@qa/core';

export interface ScanLevelRequest {
  /** The level this audit was started with, when it named one. */
  requested: SecurityScanLevel | undefined;
  /** The level from the project's defaults, when the audit didn't name one. */
  inherited: SecurityScanLevel;
  /** The deepest level the workspace's plan covers (D-073); a requested one was checked already. */
  covered: SecurityScanLevel;
  /** The project's domain is verified (D-002). */
  verified: boolean;
  /** The one starting the audit may authorize active tests (workspace admin or owner). */
  canAuthorize: boolean;
  /** They confirmed `ACTIVE_SCAN_CONSENT` for this audit. */
  consent: boolean;
  trigger: RunTrigger;
}

export type ScanLevelDecision = { level: SecurityScanLevel } | { refused: string };

/**
 * The level an audit runs its security checks at (D-057). A level the audit asks for is checked
 * and refused with the reason when it isn't allowed; an inherited one is lowered to the highest
 * level the plan covers and the domain allows without consent, so defaults and schedules never
 * reach active tests.
 */
export function decideScanLevel(request: ScanLevelRequest): ScanLevelDecision {
  if (request.requested !== undefined) {
    const refused = refusalOf(request.requested, request);
    return refused ? { refused } : { level: request.requested };
  }
  const open: SecurityScanLevel = request.verified ? 'STANDARD' : 'PASSIVE';
  const ceiling = scanLevelAllows(request.covered, open) ? open : request.covered;
  return { level: scanLevelAllows(ceiling, request.inherited) ? request.inherited : ceiling };
}

function refusalOf(level: SecurityScanLevel, request: ScanLevelRequest): string | null {
  if (level === 'PASSIVE') {
    return null;
  }
  if (!request.verified) {
    return 'Verify the domain first: this scan level sends requests beyond what visitors load.';
  }
  if (level === 'STANDARD') {
    return null;
  }
  if (request.trigger !== 'MANUAL') {
    return 'Active security tests are authorized one audit at a time and can’t be scheduled.';
  }
  if (!request.canAuthorize) {
    return 'Only workspace admins can authorize active security tests.';
  }
  if (!request.consent) {
    return 'Confirm that you are authorized to test this website.';
  }
  return null;
}
