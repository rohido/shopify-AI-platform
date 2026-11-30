'use client';

import type {
  AddMemberInput,
  CreateOrganizationInput,
  MemberDto,
  OrganizationDto,
  UpdateMemberInput,
} from '@qa/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

export function useCreateOrganization() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateOrganizationInput) =>
      api<OrganizationDto>('/organizations', { method: 'POST', body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.me }),
  });
}

export function useMembers() {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.members(orgId),
    queryFn: ({ signal }) => api<MemberDto[]>(`/organizations/${orgId}/members`, { signal }),
  });
}

export function useAddMember() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AddMemberInput) =>
      api<MemberDto>(`/organizations/${orgId}/members`, { method: 'POST', body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.members(orgId) }),
  });
}

export function useUpdateMember() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ memberId, ...input }: UpdateMemberInput & { memberId: string }) =>
      api<MemberDto>(`/organizations/${orgId}/members/${memberId}`, {
        method: 'PATCH',
        body: input,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.members(orgId) }),
  });
}

export function useRemoveMember() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (memberId: string) =>
      api<void>(`/organizations/${orgId}/members/${memberId}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.members(orgId) }),
  });
}
