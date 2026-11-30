'use client';

import type {
  CreatedShareLinkDto,
  CreateShareLinkInput,
  ReportDto,
  ReportScope,
  ShareLinkDto,
} from '@qa/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { API_BASE, api } from './client';

export const reportDownloadUrl = (orgId: string, reportId: string) =>
  `${API_BASE}/reports/${reportId}/download?organizationId=${orgId}`;

export const reportPreviewUrl = (orgId: string, testRunId: string, scope: ReportScope) =>
  `${API_BASE}/test-runs/${testRunId}/report/preview?scope=${scope}&organizationId=${orgId}`;

const keys = {
  reports: (orgId: string, runId: string) => ['org', orgId, 'run', runId, 'reports'] as const,
  links: (orgId: string, runId: string) => ['org', orgId, 'run', runId, 'share-links'] as const,
};

/** PDF reports of an audit; polled while one is being generated. */
export function useReports(testRunId: string | null) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: keys.reports(orgId, testRunId ?? ''),
    queryFn: ({ signal }) => api<ReportDto[]>(`/test-runs/${testRunId}/reports`, { orgId, signal }),
    enabled: testRunId !== null,
    refetchInterval: (query) =>
      query.state.data?.some((report) => report.status === 'PENDING' || report.status === 'RUNNING')
        ? 2_000
        : false,
  });
}

export function useCreateReport(testRunId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (scope: ReportScope) =>
      api<ReportDto>(`/test-runs/${testRunId}/reports`, { method: 'POST', body: { scope }, orgId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.reports(orgId, testRunId) }),
  });
}

export function useShareLinks(testRunId: string | null) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: keys.links(orgId, testRunId ?? ''),
    queryFn: ({ signal }) =>
      api<ShareLinkDto[]>(`/test-runs/${testRunId}/share-links`, { orgId, signal }),
    enabled: testRunId !== null,
  });
}

export function useCreateShareLink(testRunId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateShareLinkInput) =>
      api<CreatedShareLinkDto>(`/test-runs/${testRunId}/share-links`, {
        method: 'POST',
        body: input,
        orgId,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.links(orgId, testRunId) }),
  });
}

export function useRevokeShareLink(testRunId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (shareLinkId: string) =>
      api<void>(`/share-links/${shareLinkId}`, { method: 'DELETE', orgId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.links(orgId, testRunId) }),
  });
}
