'use client';

import { Suspense } from 'react';
import { PageHeader } from '@/components/common/page-header';
import { LoadingRows } from '@/components/common/query-state';
import { IssuesView } from '@/components/issues/issues-view';

export default function IssuesPage() {
  return (
    <>
      <PageHeader
        title="Issues"
        description="Every finding across projects, deduplicated by fingerprint and tracked over time."
      />
      <Suspense fallback={<LoadingRows rows={8} />}>
        <IssuesView showProjectFilter />
      </Suspense>
    </>
  );
}
