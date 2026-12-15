'use client';

import type { AuditLogEntryDto, AuditLogPersonDto, AuditLogQuery, Paginated } from '@qa/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

export type AuditLogFilters = Pick<AuditLogQuery, 'area' | 'actor' | 'days'>;

/** Where the log and its CSV live; both take the same filters. */
export const auditLogPath = (orgId: string) => `/organizations/${orgId}/audit-log`;

export function useAuditLog({
  page,
  pageSize,
  ...filters
}: AuditLogFilters & { page: number; pageSize: number }) {
  const { orgId } = useActiveOrg();
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }
  return useQuery({
    queryKey: queryKeys.auditLog(orgId, { page, pageSize, ...filters }),
    queryFn: ({ signal }) =>
      api<Paginated<AuditLogEntryDto>>(`${auditLogPath(orgId)}?${params}`, { orgId, signal }),
    placeholderData: keepPreviousData,
    // Anything done in the workspace adds to it, so opening it always asks again.
    refetchOnMount: 'always',
  });
}

export function useAuditLogPeople() {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.auditLogPeople(orgId),
    queryFn: ({ signal }) =>
      api<AuditLogPersonDto[]>(`${auditLogPath(orgId)}/people`, { orgId, signal }),
    refetchOnMount: 'always',
  });
}
