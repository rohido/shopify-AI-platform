'use client';

import type {
  CreateProjectInput,
  DeletedProjectDto,
  ProjectDto,
  ProjectOverviewDto,
  ProjectVerificationDto,
  UpdateProjectInput,
} from '@qa/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

export function useProjects() {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.projects(orgId),
    queryFn: ({ signal }) => api<ProjectDto[]>('/projects', { orgId, signal }),
  });
}

export function useProject(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.project(orgId, projectId),
    queryFn: ({ signal }) => api<ProjectDto>(`/projects/${projectId}`, { orgId, signal }),
  });
}

export function useProjectOverview(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.projectOverview(orgId, projectId),
    queryFn: ({ signal }) =>
      api<ProjectOverviewDto>(`/projects/${projectId}/overview`, { orgId, signal }),
  });
}

export function useCreateProject() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateProjectInput) =>
      api<ProjectDto>('/projects', { method: 'POST', body: input, orgId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.projects(orgId) }),
  });
}

export function useUpdateProject(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateProjectInput) =>
      api<ProjectDto>(`/projects/${projectId}`, { method: 'PATCH', body: input, orgId }),
    onSuccess: (project) => {
      queryClient.setQueryData(queryKeys.project(orgId, projectId), project);
      return queryClient.invalidateQueries({ queryKey: queryKeys.projects(orgId) });
    },
  });
}

export function useDeleteProject(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/projects/${projectId}`, { method: 'DELETE', orgId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) }),
  });
}

/** Deleted projects that can still come back (admins only). */
export function useDeletedProjects(enabled: boolean) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.deletedProjects(orgId),
    queryFn: ({ signal }) => api<DeletedProjectDto[]>('/deleted-projects', { orgId, signal }),
    enabled,
  });
}

export function useRestoreProject() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      api<ProjectDto>(`/deleted-projects/${projectId}/restore`, { method: 'POST', orgId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) }),
  });
}

export function useVerification(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.verification(orgId, projectId),
    queryFn: ({ signal }) =>
      api<ProjectVerificationDto>(`/projects/${projectId}/verification`, { orgId, signal }),
  });
}

export function useCheckVerification(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<ProjectVerificationDto>(`/projects/${projectId}/verification/check`, {
        method: 'POST',
        orgId,
      }),
    onSuccess: (verification) => {
      queryClient.setQueryData(queryKeys.verification(orgId, projectId), verification);
      return queryClient.invalidateQueries({ queryKey: queryKeys.project(orgId, projectId) });
    },
  });
}
