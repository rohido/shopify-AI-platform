'use client';

import { MembersCard } from '@/components/members/members-card';
import { PendingInvitations } from '@/components/members/pending-invitations';
import { WorkspaceCard } from '@/components/settings/workspace-card';
import { useActiveOrg } from '@/lib/org-context';

export default function WorkspaceSettingsPage() {
  const { can } = useActiveOrg();
  return (
    <>
      <WorkspaceCard />
      <MembersCard />
      {can('ADMIN') ? <PendingInvitations /> : null}
    </>
  );
}
