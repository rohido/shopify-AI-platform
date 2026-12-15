import type { AuditLogArea } from '@qa/core';

interface AuditActionInfo {
  /** Where a workspace's log files it. Null: sign-ins and the platform's operation, no workspace's. */
  area: AuditLogArea | null;
  title: string;
}

/**
 * Every action the platform records and how it reads to people. `AuditLogService` takes only
 * these, so a new action can't be recorded without its wording.
 */
export const AUDIT_ACTIONS = {
  'auth.registered': { area: null, title: 'Signed up' },
  'auth.login': { area: null, title: 'Signed in' },
  'auth.login_failed': { area: null, title: 'Failed to sign in' },
  'auth.logout': { area: null, title: 'Signed out' },
  'auth.password_changed': { area: null, title: 'Changed the password' },
  'auth.password_reset': { area: null, title: 'Set a new password by email' },
  'auth.account_deleted': { area: null, title: 'Deleted the account' },
  // What operators do to the platform itself, for no workspace.
  'operations.job_retried': { area: null, title: 'Queued a failed job again' },
  'operations.job_discarded': { area: null, title: 'Removed a failed job' },
  'operations.operator_changed': { area: null, title: 'Changed who operates the platform' },

  'organization.created': { area: 'WORKSPACE', title: 'Created the workspace' },
  'organization.updated': { area: 'WORKSPACE', title: 'Renamed the workspace' },
  'organization.deleted': { area: 'WORKSPACE', title: 'Deleted the workspace' },
  'organization.restored': { area: 'WORKSPACE', title: 'Restored the workspace' },
  'organization.plan_changed': { area: 'WORKSPACE', title: 'Changed the plan' },
  'organization.member_added': { area: 'WORKSPACE', title: 'Added a member' },
  'organization.member_removed': { area: 'WORKSPACE', title: 'Removed a member' },
  'organization.member_role_changed': { area: 'WORKSPACE', title: 'Changed a member’s role' },
  'invitation.created': { area: 'WORKSPACE', title: 'Invited someone' },
  'invitation.revoked': { area: 'WORKSPACE', title: 'Withdrew an invitation' },
  'invitation.accepted': { area: 'WORKSPACE', title: 'Joined by invitation' },
  'ai.budget_changed': { area: 'WORKSPACE', title: 'Changed the monthly AI budget' },

  'project.created': { area: 'PROJECTS', title: 'Added a project' },
  'project.updated': { area: 'PROJECTS', title: 'Changed project settings' },
  'project.deleted': { area: 'PROJECTS', title: 'Deleted a project' },
  'project.restored': { area: 'PROJECTS', title: 'Restored a deleted project' },
  'project.erased': { area: 'PROJECTS', title: 'Erased a deleted project for good' },
  'project.domain_verified': { area: 'PROJECTS', title: 'Verified a domain' },
  'rule.configured': { area: 'PROJECTS', title: 'Changed a check' },
  'rule.reset': { area: 'PROJECTS', title: 'Reset a check to its defaults' },
  'schedule.saved': { area: 'PROJECTS', title: 'Saved the audit schedule' },
  'schedule.removed': { area: 'PROJECTS', title: 'Removed the audit schedule' },
  'notifications.saved': { area: 'PROJECTS', title: 'Changed email notifications' },

  'test_run.created': { area: 'AUDITS', title: 'Started an audit' },
  'test_run.cancelled': { area: 'AUDITS', title: 'Cancelled an audit' },
  'security.active_scan_authorized': {
    area: 'AUDITS',
    title: 'Authorized active security tests',
  },
  'visual.baseline_accepted': { area: 'AUDITS', title: 'Accepted a new visual baseline' },
  'share_link.created': { area: 'AUDITS', title: 'Shared a report by link' },
  'share_link.revoked': { area: 'AUDITS', title: 'Withdrew a report link' },

  'integration.connected': { area: 'INTEGRATIONS', title: 'Connected a Shopify store' },
  'integration.disconnected': { area: 'INTEGRATIONS', title: 'Disconnected a Shopify store' },
  'integration.uninstalled': {
    area: 'INTEGRATIONS',
    title: 'The app was uninstalled from the Shopify store',
  },
  'integration.data_erased': {
    area: 'INTEGRATIONS',
    title: 'Erased the data of a disconnected Shopify store',
  },
  'figma.connected': { area: 'INTEGRATIONS', title: 'Connected Figma' },
  'figma.disconnected': { area: 'INTEGRATIONS', title: 'Disconnected Figma' },
  'design.file_added': { area: 'INTEGRATIONS', title: 'Added a design file' },
  'design.file_removed': { area: 'INTEGRATIONS', title: 'Removed a design file' },
  'design.reference_set': { area: 'PROJECTS', title: 'Chose a reference design' },
  'design.reference_removed': { area: 'PROJECTS', title: 'Removed a reference design' },
} as const satisfies Record<string, AuditActionInfo>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export const isAuditAction = (action: string): action is AuditAction =>
  Object.hasOwn(AUDIT_ACTIONS, action);

export const actionsIn = (area: AuditLogArea): AuditAction[] =>
  (Object.keys(AUDIT_ACTIONS) as AuditAction[]).filter(
    (action) => AUDIT_ACTIONS[action].area === area,
  );
