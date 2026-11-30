'use client';

import { useParams } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingRows } from '@/components/common/query-state';
import { IssuesView } from '@/components/issues/issues-view';

export default function ProjectIssuesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return (
    <Suspense fallback={<LoadingRows rows={8} />}>
      <IssuesView projectId={projectId} />
    </Suspense>
  );
}
