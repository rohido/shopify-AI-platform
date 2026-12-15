'use client';

import type { PlanUsageDto } from '@qa/core';
import { useQuery } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

/**
 * The workspace's plan and this month's use (P13-01). Audits, stores and people change it from many
 * places, so every view that opens on it asks again.
 */
export function usePlanUsage() {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.planUsage(orgId),
    queryFn: ({ signal }) => api<PlanUsageDto>(`/organizations/${orgId}/plan`, { orgId, signal }),
    refetchOnMount: 'always',
  });
}
