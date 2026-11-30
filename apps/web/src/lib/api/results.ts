'use client';

import {
  type AuditModule,
  isTerminalRunStatus,
  type ModuleResultsDto,
  type RunResultsDto,
  type TestRunStatus,
} from '@qa/core';
import { useQuery } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

/**
 * Results of a run. Polled while the run is active so module cards fill in as modules finish;
 * the run status is part of the key, so reaching a final status always fetches the final scores.
 */
export function useRunResults(runId: string, status: TestRunStatus | undefined) {
  const { orgId } = useActiveOrg();
  const live = status !== undefined && !isTerminalRunStatus(status);
  return useQuery({
    queryKey: [...queryKeys.runResults(orgId, runId), status],
    queryFn: ({ signal }) => api<RunResultsDto>(`/test-runs/${runId}/results`, { orgId, signal }),
    enabled: status !== undefined,
    refetchInterval: live ? 3_000 : false,
  });
}

export function useModuleResults(runId: string, module: AuditModule) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.moduleResults(orgId, runId, module),
    queryFn: ({ signal }) =>
      api<ModuleResultsDto>(`/test-runs/${runId}/results/${module}`, { orgId, signal }),
  });
}
