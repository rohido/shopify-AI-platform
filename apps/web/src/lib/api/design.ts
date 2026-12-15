'use client';

import type {
  AddFigmaFileInput,
  ConnectFigmaInput,
  DesignedPageType,
  FigmaConnectionDto,
  FigmaFileDto,
  ProjectDesignDto,
  SelectFigmaFramesInput,
} from '@qa/core';
import { type Query, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { API_BASE, api } from './client';
import { queryKeys } from './query-keys';

/** A file is being read from Figma: poll until it is done. */
const reading = (design: ProjectDesignDto | undefined) =>
  design?.files.some((file) => file.status === 'PENDING' || file.status === 'SYNCING') ?? false;

export function useProjectDesign(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.design(orgId, projectId),
    queryFn: ({ signal }) =>
      api<ProjectDesignDto>(`/projects/${projectId}/design`, { orgId, signal }),
    refetchInterval: (query) => (reading(query.state.data) ? 2_000 : false),
  });
}

/** Frame render URL for <img>: same-origin, cookie-authenticated, org in the query. */
export function frameImageUrl(
  orgId: string,
  projectId: string,
  frameId: string,
  variant: 'full' | 'thumb',
): string {
  return `${API_BASE}/projects/${projectId}/design/frames/${frameId}/image/${variant}?organizationId=${orgId}`;
}

/** Picture of what a kind of page is compared with, for <img>. */
export function referenceImageUrl(
  orgId: string,
  projectId: string,
  referenceId: string,
  variant: 'full' | 'thumb',
): string {
  return `${API_BASE}/projects/${projectId}/design/references/${referenceId}/image/${variant}?organizationId=${orgId}`;
}

/** A change of what the store is compared with. */
export type DesignReferenceChange =
  | { kind: 'FRAME'; pageType: DesignedPageType; viewport: string; frameId: string }
  | { kind: 'SCREENSHOT'; pageType: DesignedPageType; viewport: string; file: File }
  | { kind: 'REMOVE'; pageType: DesignedPageType; viewport: string }
  | { kind: 'PAGE'; pageType: DesignedPageType; pageUrl: string | null }
  | { kind: 'SUGGESTIONS' };

function referenceRequest(change: DesignReferenceChange): [path: string, options: object] {
  switch (change.kind) {
    case 'SUGGESTIONS':
      return ['references/suggestions', { method: 'POST' }];
    case 'PAGE':
      return [`pages/${change.pageType}`, { method: 'PUT', body: { pageUrl: change.pageUrl } }];
    default: {
      const place = `references/${change.pageType}/${encodeURIComponent(change.viewport)}`;
      if (change.kind === 'REMOVE') {
        return [place, { method: 'DELETE' }];
      }
      return change.kind === 'FRAME'
        ? [place, { method: 'PUT', body: { frameId: change.frameId } }]
        : [
            `${place}/screenshot?name=${encodeURIComponent(change.file.name)}`,
            { method: 'PUT', file: change.file },
          ];
    }
  }
}

/** Every change answers with the project's design as it is now. */
export function useChangeDesignReference(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: DesignReferenceChange) => {
      const [path, options] = referenceRequest(change);
      return api<ProjectDesignDto>(`/projects/${projectId}/design/${path}`, { ...options, orgId });
    },
    onSuccess: (design) => queryClient.setQueryData(queryKeys.design(orgId, projectId), design),
  });
}

/** The connection shows on every project's design view. */
function useInvalidateDesigns() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      predicate: ({ queryKey }: Query) =>
        queryKey[0] === 'org' && queryKey[1] === orgId && queryKey[4] === 'design',
    });
}

export function useConnectFigma() {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateDesigns();
  return useMutation({
    mutationFn: (input: ConnectFigmaInput) =>
      api<FigmaConnectionDto>(`/organizations/${orgId}/figma`, { method: 'PUT', body: input }),
    onSuccess: invalidate,
  });
}

export function useDisconnectFigma() {
  const { orgId } = useActiveOrg();
  const invalidate = useInvalidateDesigns();
  return useMutation({
    mutationFn: () => api<void>(`/organizations/${orgId}/figma`, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
}

function useFileMutation<Input>(
  projectId: string,
  request: (input: Input) => { path: string; method: 'POST' | 'PUT' | 'DELETE'; body?: unknown },
) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input) => {
      const { path, method, body } = request(input);
      return api<FigmaFileDto | undefined>(`/projects/${projectId}/design${path}`, {
        method,
        orgId,
        ...(body === undefined ? {} : { body }),
      });
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.design(orgId, projectId) }),
  });
}

export function useAddFigmaFile(projectId: string) {
  return useFileMutation(projectId, (input: AddFigmaFileInput) => ({
    path: '/files',
    method: 'POST',
    body: input,
  }));
}

export function useSyncFigmaFile(projectId: string) {
  return useFileMutation(projectId, (fileId: string) => ({
    path: `/files/${fileId}/sync`,
    method: 'POST',
  }));
}

export function useSelectFigmaFrames(projectId: string) {
  return useFileMutation(
    projectId,
    ({ fileId, ...input }: SelectFigmaFramesInput & { fileId: string }) => ({
      path: `/files/${fileId}/frames`,
      method: 'PUT',
      body: input,
    }),
  );
}

export function useRemoveFigmaFile(projectId: string) {
  return useFileMutation(projectId, (fileId: string) => ({
    path: `/files/${fileId}`,
    method: 'DELETE',
  }));
}
