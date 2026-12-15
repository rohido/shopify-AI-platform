'use client';

import type { FailedJobDto, Paginated, QueueName, QueueStatusDto } from '@qa/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './client';
import { queryKeys } from './query-keys';

const REFRESH_MS = 5_000;
/** The worker that keeps watch looks once a minute. */
const PROBLEMS_REFRESH_MS = 60_000;

/** The platform's queues, for its operators; kept current while the page is open. */
export function useQueues() {
  return useQuery({
    queryKey: queryKeys.queues,
    queryFn: ({ signal }) => api<QueueStatusDto[]>('/operations/queues', { signal }),
    refetchInterval: REFRESH_MS,
  });
}

/** What needs attention on the server: late backups, a full disk, jobs that wait too long. */
export function useProblems() {
  return useQuery({
    queryKey: queryKeys.problems,
    queryFn: ({ signal }) => api<string[]>('/operations/problems', { signal }),
    refetchInterval: PROBLEMS_REFRESH_MS,
  });
}

export function useFailedJobs(queue: QueueName, page: number, pageSize: number) {
  return useQuery({
    queryKey: queryKeys.failedJobs(queue, page),
    queryFn: ({ signal }) =>
      api<Paginated<FailedJobDto>>(
        `/operations/queues/${queue}/failed?page=${page}&pageSize=${pageSize}`,
        { signal },
      ),
    placeholderData: keepPreviousData,
    refetchInterval: REFRESH_MS,
  });
}

/** Another try for a failed job, or its removal. */
export function useFailedJobAction(queue: QueueName) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ jobId, action }: { jobId: string; action: 'retry' | 'discard' }) => {
      const path = `/operations/queues/${queue}/failed/${encodeURIComponent(jobId)}`;
      return action === 'retry'
        ? api<void>(`${path}/retry`, { method: 'POST' })
        : api<void>(path, { method: 'DELETE' });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.queues }),
  });
}
