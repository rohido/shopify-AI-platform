import { describe, expect, it } from 'vitest';
import type { AuditAction } from './audit-actions.js';
import { type AuditNames, detailOf } from './audit-log-details.js';

const PERSON = '01a22bbc-0000-7000-8000-000000000001';
const MEMBERSHIP = '01a22bbc-0000-7000-8000-000000000002';
const PROJECT = '01a22bbc-0000-7000-8000-000000000003';
const RUN = '01a22bbc-0000-7000-8000-000000000004';
const INVITATION = '01a22bbc-0000-7000-8000-000000000005';
const GONE = '01a22bbc-0000-7000-8000-00000000ffff';

const names: AuditNames = {
  people: new Map([[PERSON, 'Priya']]),
  members: new Map([[MEMBERSHIP, 'Sam']]),
  projects: new Map([[PROJECT, 'Summer shop']]),
  runs: new Map([[RUN, 'Summer shop']]),
  invitations: new Map([[INVITATION, 'new@example.com']]),
  plan: (id) => (id === null ? 'the default' : `${id} plan`),
};

const detail = (
  action: AuditAction,
  resourceType: string | null,
  resourceId: string | null,
  metadata: unknown = null,
) => detailOf({ action, resourceType, resourceId, metadata }, names);

describe('audit log details', () => {
  it.each<[AuditAction, string | null, string | null, unknown, string | null]>([
    ['organization.updated', 'organization', GONE, { from: 'Old', to: 'New' }, 'Old → New'],
    [
      'organization.plan_changed',
      'organization',
      GONE,
      { from: null, to: 'PRO' },
      'the default → PRO plan',
    ],
    [
      'organization.member_role_changed',
      'organization_member',
      MEMBERSHIP,
      { from: 'MEMBER', to: 'ADMIN' },
      'Sam · member → admin',
    ],
    [
      'invitation.created',
      'organization',
      GONE,
      { invitationId: INVITATION, role: 'VIEWER' },
      'new@example.com · viewer',
    ],
    ['ai.budget_changed', 'organization', GONE, { monthlyBudgetUsd: 12.5 }, '$12.50 a month'],
    ['ai.budget_changed', 'organization', GONE, { monthlyBudgetUsd: null }, 'back to the default'],
    [
      'project.updated',
      'project',
      PROJECT,
      { fields: ['name', 'storefrontPassword'] },
      'Summer shop · name, storefront password',
    ],
    [
      'project.updated',
      'project',
      PROJECT,
      { fields: ['status'], status: 'ARCHIVED' },
      'Summer shop · status · archived',
    ],
    [
      'rule.configured',
      'project',
      PROJECT,
      { ruleId: 'seo.title.missing' },
      'Summer shop · seo.title.missing',
    ],
    [
      'schedule.saved',
      'project',
      PROJECT,
      { pattern: '0 9 * * 5', enabled: true, modules: ['SEO', 'CONTENT'] },
      'Summer shop · weekly · SEO, Content & store data',
    ],
    [
      'schedule.saved',
      'project',
      PROJECT,
      { pattern: '0 9 15 * *', enabled: false, modules: ['UX'] },
      'Summer shop · monthly · UX · paused',
    ],
    [
      'notifications.saved',
      'project',
      PROJECT,
      { onCompletion: true, onNewCritical: true, recipients: 2 },
      'Summer shop · on every audit and new critical issues',
    ],
    [
      'notifications.saved',
      'project',
      PROJECT,
      { onCompletion: false, onNewCritical: false, recipients: 0 },
      'Summer shop · off',
    ],
    [
      'test_run.created',
      'test_run',
      RUN,
      { projectId: PROJECT, modules: ['SEO', 'UX'], trigger: 'SCHEDULE' },
      'Summer shop · SEO, UX · scheduled',
    ],
    [
      'share_link.created',
      'test_run',
      RUN,
      { scope: 'EXECUTIVE', expiresInDays: 30 },
      'Summer shop · whole report · for 30 days',
    ],
    [
      'share_link.created',
      'test_run',
      RUN,
      { scope: 'SECURITY', expiresInDays: 7 },
      'Summer shop · Security report · for 7 days',
    ],
    ['figma.connected', 'organization', GONE, { handle: 'Priya S' }, 'Priya S'],
  ])('%s reads in words (%#)', (action, type, id, metadata, expected) => {
    expect(detail(action, type, id, metadata)).toBe(expected);
  });

  it('still names someone who left, a deleted project and an audit that is gone', () => {
    expect(
      detail('organization.member_removed', 'organization_member', GONE, {
        userId: PERSON,
        role: 'MEMBER',
      }),
    ).toBe('Priya · member');
    expect(detail('project.deleted', 'project', GONE, { name: 'Old shop' })).toBe('Old shop');
    expect(
      detail('test_run.created', 'test_run', GONE, { projectId: PROJECT, modules: ['UI'] }),
    ).toBe('Summer shop · UI');
  });

  it('leaves out what it cannot read instead of showing raw values', () => {
    expect(
      detail('organization.member_added', 'organization_member', GONE, { role: 7 }),
    ).toBeNull();
    expect(detail('test_run.created', 'test_run', RUN, { modules: ['WAT'] })).toBe('Summer shop');
    expect(detail('project.updated', 'project', GONE, 'nonsense')).toBeNull();
    expect(detail('share_link.revoked', 'test_run', GONE, { shareLinkId: 'abc' })).toBeNull();
  });
});
