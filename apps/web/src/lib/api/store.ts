'use client';

import type {
  ConnectShopifyClientCredentialsInput,
  ConnectShopifyTokenInput,
  OAuthStartDto,
  Paginated,
  StartShopifyOAuthInput,
  StoreArticleDto,
  StoreCollectionDto,
  StoreConnectionDto,
  StoreLocationDto,
  StoreOverviewDto,
  StorePageDto,
  StoreProductDto,
  SyncRunDto,
} from '@qa/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

const isSyncing = (overview: StoreOverviewDto | undefined) =>
  overview?.connection?.lastSync?.status === 'PENDING' ||
  overview?.connection?.lastSync?.status === 'RUNNING';

/** Connection + counts; polls while a sync is running so counts fill in live. */
export function useStoreOverview(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.store(orgId, projectId),
    queryFn: ({ signal }) =>
      api<StoreOverviewDto>(`/projects/${projectId}/store`, { orgId, signal }),
    refetchInterval: (query) => (isSyncing(query.state.data) ? 2_000 : false),
  });
}

function useInvalidateStore(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.store(orgId, projectId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.project(orgId, projectId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.projects(orgId) }),
    ]);
}

export function useStartShopifyOAuth(projectId: string) {
  const { orgId } = useActiveOrg();
  return useMutation({
    mutationFn: (input: StartShopifyOAuthInput) =>
      api<OAuthStartDto>(`/projects/${projectId}/store/oauth`, {
        method: 'POST',
        body: input,
        orgId,
      }),
  });
}

export function useConnectClientCredentials(projectId: string) {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateStore(projectId);
  return useMutation({
    mutationFn: (input: ConnectShopifyClientCredentialsInput) =>
      api<StoreConnectionDto>(`/projects/${projectId}/store/client-credentials`, {
        method: 'POST',
        body: input,
        orgId,
      }),
    onSuccess: invalidate,
  });
}

export function useConnectToken(projectId: string) {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateStore(projectId);
  return useMutation({
    mutationFn: (input: ConnectShopifyTokenInput) =>
      api<StoreConnectionDto>(`/projects/${projectId}/store/token`, {
        method: 'POST',
        body: input,
        orgId,
      }),
    onSuccess: invalidate,
  });
}

export function useDisconnectStore(projectId: string) {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateStore(projectId);
  return useMutation({
    mutationFn: () => api<void>(`/projects/${projectId}/store`, { method: 'DELETE', orgId }),
    onSuccess: invalidate,
  });
}

export function useSyncStore(projectId: string) {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateStore(projectId);
  return useMutation({
    mutationFn: () =>
      api<SyncRunDto>(`/projects/${projectId}/store/sync`, { method: 'POST', orgId }),
    onSuccess: invalidate,
  });
}

export type StoreListKind = 'products' | 'collections' | 'articles' | 'pages';
type ListItem<K extends StoreListKind> = {
  products: StoreProductDto;
  collections: StoreCollectionDto;
  articles: StoreArticleDto;
  pages: StorePageDto;
}[K];

export function useStoreList<K extends StoreListKind>(
  projectId: string,
  kind: K,
  filters: { page: number; pageSize: number; q?: string; status?: string },
) {
  const { orgId } = useActiveOrg();
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') {
      params.set(key, String(value));
    }
  }
  return useQuery({
    queryKey: queryKeys.storeList(orgId, projectId, kind, filters),
    queryFn: ({ signal }) =>
      api<Paginated<ListItem<K>>>(`/projects/${projectId}/store/${kind}?${params}`, {
        orgId,
        signal,
      }),
    placeholderData: keepPreviousData,
  });
}

export function useStoreLocations(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.storeList(orgId, projectId, 'locations', {}),
    queryFn: ({ signal }) =>
      api<StoreLocationDto[]>(`/projects/${projectId}/store/locations`, { orgId, signal }),
  });
}
