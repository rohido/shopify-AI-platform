'use client';

import { AuditLogView } from '@/components/settings/audit-log-view';
import { useActiveOrg } from '@/lib/org-context';

export default function AuditLogPage() {
  const { can, orgId } = useActiveOrg();
  if (!can('ADMIN')) {
    return (
      <p className="text-sm text-muted-foreground">
        Only owners and admins of this workspace can read its audit log.
      </p>
    );
  }
  // Filters name people of one workspace: switching to another starts afresh.
  return <AuditLogView key={orgId} />;
}
