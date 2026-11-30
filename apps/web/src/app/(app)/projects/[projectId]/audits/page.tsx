'use client';

import { useParams } from 'next/navigation';
import { RunsTable } from '@/components/audits/runs-table';

export default function ProjectAuditsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return <RunsTable projectId={projectId} />;
}
