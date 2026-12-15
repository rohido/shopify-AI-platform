'use client';

import { PageHeader } from '@/components/common/page-header';
import { SectionTabs } from '@/components/common/section-tabs';
import { useActiveOrg } from '@/lib/org-context';

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const { can } = useActiveOrg();
  return (
    <>
      <PageHeader
        title="Settings"
        description="The workspace, who has access, its plan and what happened in it."
      />
      <SectionTabs
        label="Settings sections"
        tabs={[
          { href: '/settings', label: 'Workspace' },
          { href: '/settings/plan', label: 'Plan & usage' },
          ...(can('ADMIN') ? [{ href: '/settings/audit-log', label: 'Audit log' }] : []),
        ]}
      />
      {children}
    </>
  );
}
