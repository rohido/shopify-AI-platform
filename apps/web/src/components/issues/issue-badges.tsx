import type { FindingType, IssueStatus, ModuleState, Severity } from '@qa/core';
import { SparklesIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  FINDING_TYPE_LABELS,
  ISSUE_STATUS_META,
  MODULE_STATE_META,
  SCORE_TEXT,
  SEVERITY_META,
  scoreTone,
} from '@/lib/issues';
import { TONE_CLASSES } from '@/lib/tones';
import { cn } from '@/lib/utils';

export function SeverityBadge({ severity }: { severity: Severity }) {
  const { label, tone } = SEVERITY_META[severity];
  return <Badge className={TONE_CLASSES[tone]}>{label}</Badge>;
}

export function IssueStatusBadge({ status }: { status: IssueStatus }) {
  const { label, tone } = ISSUE_STATUS_META[status];
  return <Badge className={TONE_CLASSES[tone]}>{label}</Badge>;
}

export function FindingTypeBadge({ findingType }: { findingType: FindingType }) {
  return <Badge variant="outline">{FINDING_TYPE_LABELS[findingType]}</Badge>;
}

/** Marks what an AI review suggested, as opposed to what a check found (P12-04). */
export function AdviceBadge() {
  return (
    <Badge variant="outline" title="Suggested by an AI review: never counts towards a score">
      <SparklesIcon data-icon="inline-start" />
      AI advice
    </Badge>
  );
}

export function ModuleStateBadge({ state }: { state: ModuleState }) {
  const { label, tone } = MODULE_STATE_META[state];
  return <Badge className={TONE_CLASSES[tone]}>{label}</Badge>;
}

/** A 0–100 health score; "—" (never 0) when nothing was scored. */
export function ScoreValue({ score, className }: { score: number | null; className?: string }) {
  return (
    <span
      className={cn(
        'font-heading font-semibold tabular-nums',
        SCORE_TEXT[scoreTone(score)],
        className,
      )}
    >
      <span aria-hidden>{score ?? '—'}</span>
      <span className="sr-only">{score === null ? 'Not scored' : `${score} out of 100`}</span>
    </span>
  );
}
