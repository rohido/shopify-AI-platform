'use client';

import type {
  AiUsageDto,
  DescriptionSuggestionDto,
  IssueExplanationDto,
  LinkSuggestionDto,
  LinkSuggestionStatus,
  UpdateAiBudgetInput,
} from '@qa/core';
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

/** "Explain" on an issue (P12-03): a plain-language explanation and fix steps. */
export function useExplainIssue() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (issueId: string) =>
      api<IssueExplanationDto>(`/issues/${issueId}/explain`, { method: 'POST', orgId }),
    // A new explanation may have spent some of the budget.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.aiUsage(orgId) }),
  });
}

/** A better description for one product (P12-03), from its synced data. */
export function useSuggestDescription(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (externalId: string) =>
      api<DescriptionSuggestionDto>(`/projects/${projectId}/products/description-suggestion`, {
        method: 'POST',
        body: { externalId },
        orgId,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.aiUsage(orgId) }),
  });
}

const linkSuggestionsKey = (orgId: string, projectId: string) =>
  ['org', orgId, 'projects', projectId, 'link-suggestions'] as const;

/** The project's internal-linking suggestions (P12-03): open first. */
export function useLinkSuggestions(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: linkSuggestionsKey(orgId, projectId),
    queryFn: ({ signal }) =>
      api<LinkSuggestionDto[]>(`/projects/${projectId}/link-suggestions`, { orgId, signal }),
  });
}

export function useDecideLinkSuggestion(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: LinkSuggestionStatus }) =>
      api<LinkSuggestionDto>(`/projects/${projectId}/link-suggestions/${id}`, {
        method: 'PATCH',
        body: { status },
        orgId,
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: linkSuggestionsKey(orgId, projectId) }),
  });
}
