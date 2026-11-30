'use client';

import type {
  BulkUpdateIssuesInput,
  BulkUpdateResultDto,
  IssueCommentDto,
  IssueDetailDto,
  IssueDto,
  ListIssuesQuery,
  Paginated,
  UpdateIssueInput,
} from '@qa/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

/** Filters as they live in the URL: everything optional except paging and sort. */
export type IssueFilters = Pick<ListIssuesQuery, 'page' | 'pageSize' | 'sort'> &
  Partial<Omit<ListIssuesQuery, 'page' | 'pageSize' | 'sort'>>;

export function useIssues(filters: IssueFilters) {
  const { orgId } = useActiveOrg();
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') {
      params.set(key, String(value));
    }
  }
  return useQuery({
    queryKey: queryKeys.issues(orgId, filters),
    queryFn: ({ signal }) => api<Paginated<IssueDto>>(`/issues?${params}`, { orgId, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useIssue(issueId: string | null) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.issue(orgId, issueId ?? 'none'),
    queryFn: ({ signal }) => api<IssueDetailDto>(`/issues/${issueId}`, { orgId, signal }),
    enabled: issueId !== null,
  });
}

function useInvalidateIssues() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: queryKeys.allIssues(orgId) });
}

export function useUpdateIssue(issueId: string) {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateIssues();
  return useMutation({
    mutationFn: (input: UpdateIssueInput) =>
      api<IssueDto>(`/issues/${issueId}`, { method: 'PATCH', body: input, orgId }),
    onSuccess: invalidate,
  });
}

export function useBulkUpdateIssues() {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateIssues();
  return useMutation({
    mutationFn: (input: BulkUpdateIssuesInput) =>
      api<BulkUpdateResultDto>('/issues/bulk-status', { method: 'POST', body: input, orgId }),
    onSuccess: invalidate,
  });
}

export function useAddIssueComment(issueId: string) {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateIssues();
  return useMutation({
    mutationFn: (body: string) =>
      api<IssueCommentDto>(`/issues/${issueId}/comments`, {
        method: 'POST',
        body: { body },
        orgId,
      }),
    onSuccess: invalidate,
  });
}
