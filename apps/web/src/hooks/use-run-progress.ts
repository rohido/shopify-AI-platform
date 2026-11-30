'use client';

import { isTerminalRunStatus, type RunProgressEvent, type TestRunStatus } from '@qa/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { API_BASE } from '@/lib/api/client';
import { queryKeys } from '@/lib/api/query-keys';
import { useActiveOrg } from '@/lib/org-context';

/**
 * Subscribes to the run's Server-Sent Events while it is active and refreshes the cached run
 * detail on every update. Closes itself once the run reaches a terminal status.
 */
export function useRunProgress(runId: string, status: TestRunStatus | undefined) {
  const { orgId } = useActiveOrg();
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<RunProgressEvent | null>(null);
  const active = status !== undefined && !isTerminalRunStatus(status);

  useEffect(() => {
    if (!active) {
      return;
    }
    const source = new EventSource(
      `${API_BASE}/test-runs/${runId}/progress?organizationId=${encodeURIComponent(orgId)}`,
    );
    const onProgress = (event: MessageEvent<string>) => {
      const data = JSON.parse(event.data) as RunProgressEvent;
      setProgress(data);
      void queryClient.invalidateQueries({ queryKey: queryKeys.run(orgId, runId) });
      if (isTerminalRunStatus(data.status)) {
        source.close();
        void queryClient.invalidateQueries({ queryKey: queryKeys.allRuns(orgId) });
      }
    };
    source.addEventListener('progress', onProgress);
    return () => {
      source.removeEventListener('progress', onProgress);
      source.close();
    };
  }, [active, orgId, queryClient, runId]);

  return progress;
}
