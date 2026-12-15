'use client';

import { AiUsageCard } from '@/components/ai/ai-usage-card';
import { PlanUsageCard } from '@/components/plans/plan-usage-card';
import { useActiveOrg } from '@/lib/org-context';

export default function PlanPage() {
  const { can } = useActiveOrg();
  return (
    <>
      <PlanUsageCard />
      <AiUsageCard editable={can('ADMIN')} />
    </>
  );
}
