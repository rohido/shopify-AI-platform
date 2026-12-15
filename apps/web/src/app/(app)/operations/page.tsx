'use client';

import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/common/page-header';
import { QueuesView } from '@/components/operations/queues-view';
import { useMe } from '@/lib/api/auth';

/** The platform itself, for the people who run it (the API checks again). */
export default function OperationsPage() {
  const me = useMe();
  if (!me.data?.operator) {
    notFound();
  }
  return (
    <>
      <PageHeader
        title="Operations"
        description="Job queues of the whole platform, refreshed every few seconds."
      />
      <QueuesView />
    </>
  );
}
