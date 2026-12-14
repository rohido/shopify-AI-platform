'use client';

import type { AiUsageDto, UpdateAiBudgetInput } from '@qa/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

/** This month's AI spend and budget of the active workspace (P12-02). */
export function useAiUsage() {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.aiUsage(orgId),
    queryFn: ({ signal }) => api<AiUsageDto>(`/organizations/${orgId}/ai/usage`, { orgId, signal }),
  });
}

export function useUpdateAiBudget() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateAiBudgetInput) =>
      api<AiUsageDto>(`/organizations/${orgId}/ai/budget`, { method: 'PUT', body: input, orgId }),
    onSuccess: (usage) => queryClient.setQueryData(queryKeys.aiUsage(orgId), usage),
  });
}
