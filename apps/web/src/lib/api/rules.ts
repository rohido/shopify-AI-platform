'use client';

import type { ProjectRuleDto, RuleOverride } from '@qa/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

/** The project's rule settings: catalogue defaults merged with its overrides (P4-01). */
export function useProjectRules(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.projectRules(orgId, projectId),
    queryFn: ({ signal }) =>
      api<ProjectRuleDto[]>(`/projects/${projectId}/rules`, { orgId, signal }),
  });
}

function useRefreshRules(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.projectRules(orgId, projectId) });
}

export function useUpdateRule(projectId: string) {
  const { orgId } = useActiveOrg();
  const refresh = useRefreshRules(projectId);
  return useMutation({
    mutationFn: ({ ruleId, override }: { ruleId: string; override: RuleOverride }) =>
      api<ProjectRuleDto>(`/projects/${projectId}/rules/${ruleId}`, {
        method: 'PUT',
        body: override,
        orgId,
      }),
    onSuccess: refresh,
  });
}

export function useResetRule(projectId: string) {
  const { orgId } = useActiveOrg();
  const refresh = useRefreshRules(projectId);
  return useMutation({
    mutationFn: (ruleId: string) =>
      api<void>(`/projects/${projectId}/rules/${ruleId}`, { method: 'DELETE', orgId }),
    onSuccess: refresh,
  });
}
