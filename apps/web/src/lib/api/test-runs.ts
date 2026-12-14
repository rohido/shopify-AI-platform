'use client';

import type {
  CreatedResponse,
  CreateTestRunInput,
  Paginated,
  TestRunDetailDto,
  TestRunDto,
} from '@qa/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

export function useTestRuns(filters: { projectId?: string; page: number; pageSize: number }) {
  const { orgId } = useActiveOrg();
  const params = new URLSearchParams({
    page: String(filters.page),
    pageSize: String(filters.pageSize),
  });
  if (filters.projectId) {
    params.set('projectId', filters.projectId);
  }
  return useQuery({
    queryKey: queryKeys.runs(orgId, filters),
    queryFn: ({ signal }) => api<Paginated<TestRunDto>>(`/test-runs?${params}`, { orgId, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useTestRun(runId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.run(orgId, runId),
    queryFn: ({ signal }) => api<TestRunDetailDto>(`/test-runs/${runId}`, { orgId, signal }),
    // The AI summary is written after the audit finished: look again until it's there.
    refetchInterval: (query) => (query.state.data?.aiSummary?.status === 'PENDING' ? 3_000 : false),
  });
}

function useInvalidateRuns() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.allRuns(orgId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.projects(orgId) }),
    ]);
}

export function useStartTestRun(projectId: string) {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateRuns();
  return useMutation({
    mutationFn: (input: CreateTestRunInput) =>
      api<CreatedResponse>(`/projects/${projectId}/test-runs`, {
        method: 'POST',
        body: input,
        orgId,
      }),
    onSuccess: invalidate,
  });
}

export function useCancelTestRun(runId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  const invalidate = useInvalidateRuns();
  return useMutation({
    mutationFn: () =>
      api<TestRunDetailDto>(`/test-runs/${runId}/cancel`, { method: 'POST', orgId }),
    onSuccess: (run) => {
      queryClient.setQueryData(queryKeys.run(orgId, runId), run);
      return invalidate();
    },
  });
}

export function useRetryTestRun(runId: string) {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateRuns();
  return useMutation({
    mutationFn: () => api<CreatedResponse>(`/test-runs/${runId}/retry`, { method: 'POST', orgId }),
    onSuccess: invalidate,
  });
}
