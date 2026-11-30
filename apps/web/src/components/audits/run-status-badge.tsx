import type { TestJobStatus, TestRunStatus } from '@qa/core';
import { Badge } from '@/components/ui/badge';
import { TONE_CLASSES, type Tone } from '@/lib/tones';
import { cn } from '@/lib/utils';

const RUN_STATUS: Record<TestRunStatus, { label: string; tone: Tone }> = {
  PENDING: { label: 'Queued', tone: 'neutral' },
  DISCOVERING: { label: 'Discovering pages', tone: 'info' },
  SYNCING: { label: 'Syncing store data', tone: 'info' },
  RUNNING: { label: 'Running', tone: 'info' },
  ANALYZING: { label: 'Analyzing', tone: 'info' },
  GENERATING_REPORT: { label: 'Generating report', tone: 'info' },
  COMPLETED: { label: 'Completed', tone: 'success' },
  PARTIAL: { label: 'Partially completed', tone: 'warning' },
  FAILED: { label: 'Failed', tone: 'danger' },
  CANCELLED: { label: 'Cancelled', tone: 'muted' },
};

const JOB_STATUS: Record<TestJobStatus, { label: string; tone: Tone }> = {
  PENDING: { label: 'Waiting', tone: 'neutral' },
  RUNNING: { label: 'Running', tone: 'info' },
  COMPLETED: { label: 'Completed', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  SKIPPED: { label: 'Skipped', tone: 'muted' },
  CANCELLED: { label: 'Cancelled', tone: 'muted' },
};

function StatusBadge({ label, tone, pulse }: { label: string; tone: Tone; pulse: boolean }) {
  return (
    <Badge className={cn('gap-1.5', TONE_CLASSES[tone])}>
      {pulse ? (
        <span className="size-1.5 animate-pulse rounded-full bg-current" aria-hidden />
      ) : null}
      {label}
    </Badge>
  );
}

export function RunStatusBadge({ status }: { status: TestRunStatus }) {
  const { label, tone } = RUN_STATUS[status];
  return <StatusBadge label={label} tone={tone} pulse={tone === 'info'} />;
}

export function JobStatusBadge({ status }: { status: TestJobStatus }) {
  const { label, tone } = JOB_STATUS[status];
  return <StatusBadge label={label} tone={tone} pulse={status === 'RUNNING'} />;
}
