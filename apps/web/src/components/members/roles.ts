import type { MemberRole } from '@qa/core';

export const ROLE_ITEMS: { value: MemberRole; label: string; description: string }[] = [
  { value: 'OWNER', label: 'Owner', description: 'full control, incl. owners' },
  { value: 'ADMIN', label: 'Admin', description: 'members, projects, settings' },
  { value: 'MEMBER', label: 'Member', description: 'projects and audits' },
  { value: 'VIEWER', label: 'Viewer', description: 'read-only' },
];
