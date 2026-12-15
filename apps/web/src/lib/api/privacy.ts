'use client';

import type { PrivacyDto } from '@qa/core';
import { useQuery } from '@tanstack/react-query';
import { api } from './client';
import { queryKeys } from './query-keys';

/** The deployment's privacy policy; 404 where nobody published one. It changes with a release. */
export function usePrivacy() {
  return useQuery({
    queryKey: queryKeys.privacy,
    queryFn: ({ signal }) => api<PrivacyDto>('/privacy', { signal }),
    staleTime: Number.POSITIVE_INFINITY,
  });
}
