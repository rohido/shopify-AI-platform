'use client';

import type { UxResultDto } from '@qa/core';
import { useQuery } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';

export function uxImageUrl(orgId: string, testRunId: string, resultId: string): string {
  return `/api/v1/test-runs/${testRunId}/ux-results/${resultId}/image?organizationId=${orgId}`;
}

export function useUxResults(testRunId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: ['org', orgId, 'run', testRunId, 'ux-results'],
    queryFn: ({ signal }) =>
      api<UxResultDto[]>(`/test-runs/${testRunId}/ux-results`, { orgId, signal }),
  });
}
