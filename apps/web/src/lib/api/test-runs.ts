'use client';

import {
  type CreatedResponse,
  type CreateTestRunInput,
  isTerminalRunStatus,
  type Paginated,
  type TestRunDetailDto,
  type TestRunDto,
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

/**
 * A running audit reports its progress live (`useRunProgress`), but a proxy on the way may hold
 * that back until the audit is over: the page looks for itself as well.
 */
const RUNNING_REFRESH_MS = 5_000;
/** The AI summary is written after the audit finished: look again until it's there. */
const SUMMARY_REFRESH_MS = 3_000;

export function useTestRun(runId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.run(orgId, runId),
    queryFn: ({ signal }) => api<TestRunDetailDto>(`/test-runs/${runId}`, { orgId, signal }),
    refetchInterval: (query) => {
      const run = query.state.data;
      if (run && !isTerminalRunStatus(run.status)) {
        return RUNNING_REFRESH_MS;
      }
      return run?.aiSummary?.status === 'PENDING' ? SUMMARY_REFRESH_MS : false;
    },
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
