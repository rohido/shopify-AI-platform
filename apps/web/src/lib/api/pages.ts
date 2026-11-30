'use client';

import type { ListPagesQuery, PageDetailDto, PageSummaryDto, Paginated } from '@qa/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

export type PageFilters = Pick<ListPagesQuery, 'page' | 'pageSize'> &
  Partial<Pick<ListPagesQuery, 'type' | 'status' | 'q'>>;

export function usePages(projectId: string, filters: PageFilters) {
  const { orgId } = useActiveOrg();
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') {
      params.set(key, String(value));
    }
  }
  return useQuery({
    queryKey: queryKeys.pages(orgId, projectId, filters),
    queryFn: ({ signal }) =>
      api<Paginated<PageSummaryDto>>(`/projects/${projectId}/pages?${params}`, { orgId, signal }),
    placeholderData: keepPreviousData,
  });
}

export function usePage(projectId: string, pageId: string | null) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.page(orgId, projectId, pageId ?? 'none'),
    queryFn: ({ signal }) =>
      api<PageDetailDto>(`/projects/${projectId}/pages/${pageId}`, { orgId, signal }),
    enabled: pageId !== null,
  });
}
