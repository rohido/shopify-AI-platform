import {
  type AuditModule,
  type PlanUsageDto,
  type SecurityScanLevel,
  scanLevelAllows,
} from '@qa/core';

const dayFormatter = new Intl.DateTimeFormat('en', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
const monthFormatter = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' });

/** "1 January": the day the month's counts start over. Plan months are UTC, whatever the reader's. */
export const planDay = (iso: string): string => dayFormatter.format(new Date(iso));
export const planMonth = (iso: string): string => monthFormatter.format(new Date(iso));

/** Audits the whole workspace may have a month, or null when the plan sets no such number. */
export const auditsCovered = ({ stores, auditsPerStore }: PlanUsageDto['plan']): number | null =>
  stores === null || auditsPerStore === null ? null : stores * auditsPerStore;

/** What the plan says about one audit of a store, for the start dialog; the server checks it too. */
export function auditAllowance(usage: PlanUsageDto | undefined, projectId: string) {
  const plan = usage?.plan;
  const used = usage?.byStore.find((store) => store.projectId === projectId)?.audits ?? 0;
  const covered = plan ? auditsCovered(plan) : null;
  const notInPlan = `Not part of your ${plan?.name} plan`;
  const blocked = (): string | null => {
    if (!usage || !plan) {
      return null;
    }
    if (plan.stores !== null && usage.stores > plan.stores) {
      return 'This workspace has more stores than its plan covers. Archive some to go on auditing.';
    }
    const usedUp =
      (plan.auditsPerStore !== null && used >= plan.auditsPerStore) ||
      (covered !== null && usage.month.audits >= covered);
    return usedUp
      ? `This month’s audits are used up. The next one can start on ${planDay(usage.monthEnd)}.`
      : null;
  };
  return {
    perStore: plan?.auditsPerStore ?? null,
    used,
    /** Why no audit can start now, or null when one can. */
    blocked: blocked(),
    pagesPerAudit: plan?.pagesPerAudit ?? null,
    /** Why a module or a scan level isn't open, or null when it is. */
    module: (module: AuditModule): string | null =>
      !plan || plan.modules.includes(module) ? null : notInPlan,
    scanLevel: (level: SecurityScanLevel): string | null =>
      !plan || scanLevelAllows(plan.securityScanLevel, level) ? null : notInPlan,
  };
}
