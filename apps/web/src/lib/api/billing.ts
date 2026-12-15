'use client';

import type { BillingDto, CheckoutInput, RedirectDto } from '@qa/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveOrg } from '../org-context';
import { api } from './client';
import { queryKeys } from './query-keys';

export function useBilling() {
  const { orgId } = useActiveOrg();
  return useQuery({
    queryKey: queryKeys.billing(orgId),
    queryFn: ({ signal }) => api<BillingDto>(`/organizations/${orgId}/billing`, { signal }),
    refetchOnMount: 'always',
  });
}

/** Opens the payment provider's page: to pay for a plan, change it, or manage the subscription. */
export function useBillingPage() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (page: CheckoutInput | 'change-plan' | 'manage') =>
      typeof page === 'string'
        ? api<RedirectDto>(`/organizations/${orgId}/billing/${page}`, { method: 'POST' })
        : api<RedirectDto>(`/organizations/${orgId}/billing/checkout`, {
            method: 'POST',
            body: page,
          }),
    onSuccess: ({ url }) => window.location.assign(url),
    // Most likely the subscription isn't what this page showed.
    onError: () => queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) }),
  });
}

/** Back from the payment page: applies what was bought without waiting for the provider's message. */
export function useConfirmCheckout() {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (checkoutId: string) =>
      api<BillingDto>(`/organizations/${orgId}/billing/checkout/result`, {
        method: 'POST',
        body: { checkoutId },
      }),
    onSuccess: (billing) => {
      queryClient.setQueryData(queryKeys.billing(orgId), billing);
      return queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}
