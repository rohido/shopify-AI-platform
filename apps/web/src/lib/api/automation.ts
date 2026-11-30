'use client';

import type {
  AuditScheduleDto,
  AuditScheduleInput,
  NotificationSettingsDto,
  NotificationSettingsInput,
  ProjectScheduleDto,
} from '@qa/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';

const keys = {
  schedule: (orgId: string, projectId: string) =>
    ['org', orgId, 'projects', projectId, 'schedule'] as const,
  notifications: (orgId: string, projectId: string) =>
    ['org', orgId, 'projects', projectId, 'notifications'] as const,
};

/** The project's audit schedule, or null when it has none. */
export function useSchedule(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: keys.schedule(orgId, projectId),
    queryFn: async ({ signal }) =>
      (await api<ProjectScheduleDto>(`/projects/${projectId}/schedule`, { orgId, signal }))
        .schedule,
  });
}

export function useSaveSchedule(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AuditScheduleInput) =>
      api<AuditScheduleDto>(`/projects/${projectId}/schedule`, {
        method: 'PUT',
        body: input,
        orgId,
      }),
    onSuccess: (saved) => queryClient.setQueryData(keys.schedule(orgId, projectId), saved),
  });
}

export function useRemoveSchedule(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/projects/${projectId}/schedule`, { method: 'DELETE', orgId }),
    onSuccess: () => queryClient.setQueryData(keys.schedule(orgId, projectId), null),
  });
}

export function useNotificationSettings(projectId: string) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: keys.notifications(orgId, projectId),
    queryFn: ({ signal }) =>
      api<NotificationSettingsDto>(`/projects/${projectId}/notifications`, { orgId, signal }),
  });
}

export function useSaveNotificationSettings(projectId: string) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: NotificationSettingsInput) =>
      api<NotificationSettingsDto>(`/projects/${projectId}/notifications`, {
        method: 'PUT',
        body: input,
        orgId,
      }),
    onSuccess: (saved) => queryClient.setQueryData(keys.notifications(orgId, projectId), saved),
  });
}
