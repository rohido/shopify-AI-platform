'use client';

import { useParams } from 'next/navigation';
import { PageHeader } from '@/components/common/page-header';
import { RuleSettings } from '@/components/rules/rule-settings';

export default function ProjectRulesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return (
    <>
      <PageHeader
        title="Audit rules"
        description="Choose which checks run for this store, how severe they are and their thresholds. Changes apply from the next audit."
      />
      <RuleSettings projectId={projectId} />
    </>
  );
}
