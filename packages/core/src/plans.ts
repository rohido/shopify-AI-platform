import { z } from 'zod';
import { AUDIT_MODULES } from './enums.js';
import { SECURITY_SCAN_LEVELS } from './security-scan.js';

/** How many of something a plan covers; null: no limit. */
const limit = z.number().int().min(0).nullable();

/**
 * What a workspace's plan covers (D-003, D-073). Plans are configuration (`PLANS`), so their limits
 * change without a release; prices live with the billing provider.
 */
export const planSchema = z.strictObject({
  name: z.string().min(1).max(60),
  /** Stores: the workspace's projects that aren't archived. */
  stores: limit,
  /** People with access, pending invitations included. */
  members: limit,
  /** Audits per store in a calendar month (UTC). */
  auditsPerStore: limit,
  /** Pages an audit crawls at most. */
  pagesPerAudit: z.number().int().min(1).nullable(),
  /** Modules an audit may run. */
  modules: z.array(z.enum(AUDIT_MODULES)).min(1),
  /** The deepest security scan level audits may run at (D-057). */
  securityScanLevel: z.enum(SECURITY_SCAN_LEVELS),
  /** Figma connection and design files (D-056). */
  figma: z.boolean(),
  /** AI spend a month in US dollars: 0 leaves AI out; null adds no cap to the workspace's budget. */
  aiBudgetUsd: z.number().min(0).nullable(),
});
export type Plan = z.infer<typeof planSchema>;

export const planIdSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,39}$/, 'Plan ids look like PRO or AGENCY_50');

/**
 * The plans of D-003. INTERNAL has no limits: it is what the agency's own workspaces run on, and
 * the default until a deployment says otherwise (`DEFAULT_PLAN`). "Weekly" audits are five a month
 * per store and "daily" ones thirty-one, so no month falls short.
 */
export const DEFAULT_PLANS: Readonly<Record<string, Plan>> = {
  INTERNAL: {
    name: 'Internal',
    stores: null,
    members: null,
    auditsPerStore: null,
    pagesPerAudit: null,
    modules: [...AUDIT_MODULES],
    securityScanLevel: 'AUTHORIZED_ACTIVE',
    figma: true,
    aiBudgetUsd: null,
  },
  FREE: {
    name: 'Free',
    stores: 1,
    members: 1,
    auditsPerStore: 1,
    pagesPerAudit: 50,
    modules: ['SEO', 'SECURITY'],
    securityScanLevel: 'PASSIVE',
    figma: false,
    aiBudgetUsd: 0,
  },
  STARTER: {
    name: 'Starter',
    stores: 1,
    members: 1,
    auditsPerStore: 5,
    pagesPerAudit: 500,
    modules: ['SEO', 'SECURITY', 'CONTENT'],
    securityScanLevel: 'STANDARD',
    figma: false,
    aiBudgetUsd: 0,
  },
  PRO: {
    name: 'Pro',
    stores: 1,
    members: 1,
    auditsPerStore: 31,
    pagesPerAudit: 2000,
    modules: [...AUDIT_MODULES],
    securityScanLevel: 'STANDARD',
    figma: true,
    aiBudgetUsd: 5,
  },
  AGENCY: {
    name: 'Agency',
    stores: 15,
    members: null,
    auditsPerStore: 31,
    pagesPerAudit: 2000,
    modules: [...AUDIT_MODULES],
    securityScanLevel: 'AUTHORIZED_ACTIVE',
    figma: true,
    aiBudgetUsd: 25,
  },
};
