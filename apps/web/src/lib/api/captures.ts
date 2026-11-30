'use client';

import type { UiCaptureDetailDto, UiCaptureDto } from '@qa/core';
import { useQuery } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';

/** Screenshot URL for <img>: same-origin, cookie-authenticated, org in the query. */
export function captureImageUrl(
  orgId: string,
  testRunId: string,
  captureId: string,
  variant: 'full' | 'thumb',
): string {
  return `/api/v1/test-runs/${testRunId}/ui-captures/${captureId}/image/${variant}?organizationId=${orgId}`;
}

export function useUiCaptures(testRunId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: ['org', orgId, 'run', testRunId, 'ui-captures'],
    queryFn: ({ signal }) =>
      api<UiCaptureDto[]>(`/test-runs/${testRunId}/ui-captures`, { orgId, signal }),
  });
}

export function useUiCapture(testRunId: string, captureId: string | null) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: ['org', orgId, 'run', testRunId, 'ui-captures', captureId],
    queryFn: ({ signal }) =>
      api<UiCaptureDetailDto>(`/test-runs/${testRunId}/ui-captures/${captureId}`, {
        orgId,
        signal,
      }),
    enabled: captureId !== null,
  });
}
