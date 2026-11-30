'use client';

import { RunsTable } from '@/components/audits/runs-table';
import { PageHeader } from '@/components/common/page-header';

export default function AuditsPage() {
  return (
    <>
      <PageHeader
        title="Audits"
        description="Every audit run across this organization's stores, newest first."
      />
      <RunsTable />
    </>
  );
}
