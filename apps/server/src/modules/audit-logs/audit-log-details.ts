import { AUDIT_MODULES, type AuditModule, MODULE_NAMES } from '@qa/core';
import { z } from 'zod';
import type { AuditAction } from './audit-actions.js';

/** A recorded action as stored. */
export interface RecordedAction {
  action: AuditAction;
  resourceType: string | null;
  resourceId: string | null;
  metadata: unknown;
}

/** Names of what entries refer to by id, looked up inside the workspace. */
export interface AuditNames {
  /** By user id. */
  people: ReadonlyMap<string, string>;
  /** By membership id; gone once the person left. */
  members: ReadonlyMap<string, string>;
  projects: ReadonlyMap<string, string>;
  /** The project's name, by audit id. */
  runs: ReadonlyMap<string, string>;
  /** The invited address, by invitation id. */
  invitations: ReadonlyMap<string, string>;
  plan: (id: string | null) => string;
}

/** A value of another shape than this version records is left out, never shown raw. */
const known = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

const metadataSchema = z.object({
  enabled: known(z.boolean()),
  expiresInDays: known(z.number()),
  fields: known(z.array(z.string())),
  from: known(z.string().nullable()),
  handle: known(z.string()),
  invitationId: known(z.uuid()),
  modules: known(z.array(z.enum(AUDIT_MODULES))),
  monthlyBudgetUsd: known(z.number().nullable()),
  name: known(z.string()),
  onCompletion: known(z.boolean()),
  onNewCritical: known(z.boolean()),
  page: known(z.string()),
  pattern: known(z.string()),
  projectId: known(z.uuid()),
  record: known(z.string()),
  role: known(z.string()),
  ruleId: known(z.string()),
  scope: known(z.string()),
  shopDomain: known(z.string()),
  status: known(z.string()),
  to: known(z.string().nullable()),
  trigger: known(z.string()),
  userId: known(z.uuid()),
  viewport: known(z.string()),
});
export type AuditMetadata = z.infer<typeof metadataSchema>;

export const parseMetadata = (value: unknown): AuditMetadata =>
  metadataSchema.safeParse(value ?? {}).data ?? {};

const SETTING_NAMES: Record<string, string> = {
  name: 'name',
  websiteUrl: 'website address',
  environment: 'environment',
  status: 'status',
  configuration: 'audit settings',
  storefrontPassword: 'storefront password',
  crawlerSignature: 'crawler access',
};

type Part = string | null | undefined;

const lower = (value: string | undefined): Part => value?.toLowerCase();

const change = (from: string | null | undefined, to: string | null | undefined): Part =>
  from && to ? `${from} → ${to}` : null;

const moduleNames = (modules: readonly AuditModule[] | undefined): Part =>
  modules?.map((module) => MODULE_NAMES[module]).join(', ');

const reportName = (scope: string | undefined): Part => {
  if (scope === undefined) {
    return null;
  }
  const module = AUDIT_MODULES.find((name) => name === scope);
  return module ? `${MODULE_NAMES[module]} report` : 'whole report';
};

/** The schedule's cron pattern names a day of the month, a day of the week, or neither (`cronOf`). */
function frequency(pattern: string | undefined): Part {
  if (pattern === undefined) {
    return null;
  }
  const [, , dayOfMonth, , dayOfWeek] = pattern.split(' ');
  return dayOfMonth !== '*' ? 'monthly' : dayOfWeek !== '*' ? 'weekly' : 'daily';
}

function notifiedAbout({ onCompletion, onNewCritical }: AuditMetadata): Part {
  const about = [
    ...(onCompletion ? ['every audit'] : []),
    ...(onNewCritical ? ['new critical issues'] : []),
  ];
  return about.length > 0 ? `on ${about.join(' and ')}` : 'off';
}

function budget({ monthlyBudgetUsd }: AuditMetadata): Part {
  if (monthlyBudgetUsd === undefined) {
    return null;
  }
  return monthlyBudgetUsd === null
    ? 'back to the default'
    : `$${monthlyBudgetUsd.toFixed(Number.isInteger(monthlyBudgetUsd) ? 0 : 2)} a month`;
}

/** What an action says about itself, after the thing it was done to. */
const PARTS: Partial<Record<AuditAction, (data: AuditMetadata, names: AuditNames) => Part[]>> = {
  'organization.updated': ({ from, to }) => [change(from, to)],
  'organization.plan_changed': ({ from, to }, names) =>
    from === undefined || to === undefined ? [] : [change(names.plan(from), names.plan(to))],
  'organization.member_added': ({ role }) => [lower(role)],
  'organization.member_removed': ({ role }) => [lower(role)],
  'organization.member_role_changed': ({ from, to }) => [
    change(from?.toLowerCase(), to?.toLowerCase()),
  ],
  'invitation.created': ({ role }) => [lower(role)],
  'invitation.accepted': ({ role }) => [lower(role)],
  'ai.budget_changed': (data) => [budget(data)],

  'project.updated': ({ fields, status }) => [
    fields?.map((field) => SETTING_NAMES[field] ?? field).join(', '),
    status === 'ARCHIVED' ? 'archived' : status === 'ACTIVE' ? 'back from the archive' : null,
  ],
  'project.domain_verified': ({ record }) => [record],
  'rule.configured': ({ ruleId }) => [ruleId],
  'rule.reset': ({ ruleId }) => [ruleId],
  'schedule.saved': ({ pattern, modules, enabled }) => [
    frequency(pattern),
    moduleNames(modules),
    enabled === false ? 'paused' : null,
  ],
  'notifications.saved': (data) => [notifiedAbout(data)],

  'test_run.created': ({ modules, trigger }) => [
    moduleNames(modules),
    trigger === 'SCHEDULE' ? 'scheduled' : null,
  ],
  'visual.baseline_accepted': ({ page, viewport }) => [page, viewport],
  'share_link.created': ({ scope, expiresInDays }) => [
    reportName(scope),
    expiresInDays === undefined ? null : `for ${expiresInDays} days`,
  ],

  'integration.connected': ({ shopDomain }) => [shopDomain],
  'integration.disconnected': ({ shopDomain }) => [shopDomain],
  'integration.uninstalled': ({ shopDomain }) => [shopDomain],
  'figma.connected': ({ handle }) => [handle],
  'design.file_added': ({ name }) => [name],
  'design.file_removed': ({ name }) => [name],
  'design.reference_set': ({ page, viewport, name }) => [page, viewport, name],
  'design.reference_removed': ({ page, viewport }) => [page, viewport],
};

/** The thing an action was done to: a project, an audit's project, a person or an invited address. */
function subject(entry: RecordedAction, data: AuditMetadata, names: AuditNames): Part {
  const id = entry.resourceId;
  switch (entry.resourceType) {
    case 'project':
      // Recorded by name where the project itself may be gone by the time someone reads this.
      return (
        (id ? names.projects.get(id) : null) ??
        (entry.action.startsWith('project.') ? data.name : null)
      );
    case 'test_run':
      return (
        (id ? names.runs.get(id) : null) ??
        (data.projectId ? names.projects.get(data.projectId) : null)
      );
    case 'organization_member':
      return (
        (data.userId ? names.people.get(data.userId) : null) ?? (id ? names.members.get(id) : null)
      );
    default:
      return data.invitationId ? names.invitations.get(data.invitationId) : null;
  }
}

/** “Summer shop · SEO, UX”: what an entry was about, or null when it says nothing more. */
export function detailOf(entry: RecordedAction, names: AuditNames): string | null {
  const data = parseMetadata(entry.metadata);
  const parts = [subject(entry, data, names), ...(PARTS[entry.action]?.(data, names) ?? [])];
  return parts.filter(Boolean).join(' · ') || null;
}
