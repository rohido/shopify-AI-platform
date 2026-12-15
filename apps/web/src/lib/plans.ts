import {
  type AuditModule,
  type Plan,
  type PlanUsageDto,
  type PriceDto,
  type SecurityScanLevel,
  scanLevelAllows,
} from '@qa/core';
import { formatNumber } from './format';
import { MODULE_INFO, MODULE_ORDER } from './modules';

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
export const auditsCovered = ({ stores, auditsPerStore }: Plan): number | null =>
  stores === null || auditsPerStore === null ? null : stores * auditsPerStore;

/** What the platform can do, and whether the plan has it. */
export const featuresOf = (plan: Plan): { name: string; included: boolean }[] => [
  ...MODULE_ORDER.map((module) => ({
    name: MODULE_INFO[module].label,
    included: plan.modules.includes(module),
  })),
  { name: 'Figma comparison', included: plan.figma },
  { name: 'AI', included: plan.aiBudgetUsd !== 0 },
];

const upTo = (limit: number | null, one: string, many: string): string =>
  limit === null
    ? `Any number of ${many}`
    : limit === 1
      ? `1 ${one}`
      : `Up to ${formatNumber(limit)} ${many}`;

/** What a plan covers, line by line, for someone choosing one. */
export const coverageOf = (plan: Plan): string[] => [
  upTo(plan.stores, 'store', 'stores'),
  upTo(plan.members, 'person', 'people'),
  upTo(plan.auditsPerStore, 'audit a month for each store', 'audits a month for each store'),
  `${upTo(plan.pagesPerAudit, 'page', 'pages')} in an audit`,
  featuresOf(plan)
    .filter(({ included }) => included)
    .map(({ name }) => name)
    .join(', '),
];

/** "$49", "¥4,900", "€19.50": amounts come in the currency's smallest unit. */
export function formatPrice({ amount, currency }: PriceDto): string {
  const formatter = new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
    trailingZeroDisplay: 'stripIfInteger',
  });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(amount / 10 ** digits);
}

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
