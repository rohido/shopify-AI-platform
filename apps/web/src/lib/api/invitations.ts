'use client';

import type { CreateInvitationInput, InvitationDto, InvitationPreviewDto } from '@qa/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

const keys = {
  pending: (orgId: string) => ['org', orgId, 'invitations'] as const,
  preview: (token: string) => ['invitation', token] as const,
};

/** Pending invitations of the active organization (admins only). */
export function useInvitations(enabled: boolean) {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: keys.pending(orgId),
    queryFn: ({ signal }) =>
      api<InvitationDto[]>(`/organizations/${orgId}/invitations`, { signal }),
    enabled,
  });
}

export function useCreateInvitation() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateInvitationInput) =>
      api<InvitationDto>(`/organizations/${orgId}/invitations`, { method: 'POST', body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.pending(orgId) }),
  });
}

export function useRevokeInvitation() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (invitationId: string) =>
      api<void>(`/organizations/${orgId}/invitations/${invitationId}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.pending(orgId) }),
  });
}

/** What the invitation link is for; public, so it works before signing in. */
export function useInvitationPreview(token: string) {
  return useQuery({
    queryKey: keys.preview(token),
    queryFn: ({ signal }) => api<InvitationPreviewDto>(`/invitations/${token}`, { signal }),
    retry: false,
  });
}

export function useAcceptInvitation(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<{ organizationId: string }>(`/invitations/${token}/accept`, { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.me }),
  });
}
