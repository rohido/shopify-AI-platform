'use client';

import { Suspense } from 'react';
import { AiUsageCard } from '@/components/ai/ai-usage-card';
import { BillingCard } from '@/components/plans/billing-card';
import { PlanUsageCard } from '@/components/plans/plan-usage-card';
import { useActiveOrg } from '@/lib/org-context';

export default function PlanPage() {
  const { can } = useActiveOrg();
  return (
    <>
      <PlanUsageCard />
      <Suspense>
        <BillingCard />
      </Suspense>
      <AiUsageCard editable={can('ADMIN')} />
    </>
  );
}
