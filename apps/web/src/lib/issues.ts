import {
  type FindingType,
  type IssueStatus,
  type ModuleState,
  type ScoreBand,
  type Severity,
  scoreBand,
} from '@qa/core';
import type { Tone } from './tones';

export const SEVERITY_META: Record<Severity, { label: string; tone: Tone }> = {
  CRITICAL: { label: 'Critical', tone: 'danger' },
  HIGH: { label: 'High', tone: 'warning' },
  MEDIUM: { label: 'Medium', tone: 'info' },
  LOW: { label: 'Low', tone: 'neutral' },
  INFO: { label: 'Info', tone: 'muted' },
};

export const FINDING_TYPE_LABELS: Record<FindingType, string> = {
  DEFECT: 'Defect',
  WARNING: 'Warning',
  RECOMMENDATION: 'Recommendation',
  INFO: 'Info',
};

export const ISSUE_STATUS_META: Record<IssueStatus, { label: string; tone: Tone }> = {
  OPEN: { label: 'Open', tone: 'warning' },
  IN_PROGRESS: { label: 'In progress', tone: 'info' },
  FIXED: { label: 'Fixed', tone: 'success' },
  VERIFIED: { label: 'Verified', tone: 'success' },
  IGNORED: { label: 'Ignored', tone: 'muted' },
  REOPENED: { label: 'Reopened', tone: 'danger' },
};

export const MODULE_STATE_META: Record<ModuleState, { label: string; tone: Tone }> = {
  NOT_RUN: { label: 'Not run', tone: 'muted' },
  PENDING: { label: 'Waiting', tone: 'neutral' },
  RUNNING: { label: 'Running', tone: 'info' },
  SCORED: { label: 'Scored', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  SKIPPED: { label: 'Skipped', tone: 'muted' },
  CANCELLED: { label: 'Cancelled', tone: 'muted' },
};

const BAND_TONES: Record<ScoreBand, Tone> = { GOOD: 'success', FAIR: 'warning', POOR: 'danger' };

export const scoreTone = (score: number | null): Tone =>
  score === null ? 'muted' : BAND_TONES[scoreBand(score)];

export const SCORE_TEXT: Record<Tone, string> = {
  neutral: 'text-foreground',
  info: 'text-sky-700 dark:text-sky-300',
  success: 'text-emerald-700 dark:text-emerald-300',
  warning: 'text-amber-700 dark:text-amber-300',
  danger: 'text-destructive',
  muted: 'text-muted-foreground',
};

/** Human label for a rule area (`meta_description` → "Meta description"). */
export function areaLabel(area: string): string {
  const special: Record<string, string> = {
    h1: 'H1',
    html: 'HTML',
    url: 'URLs',
    tls: 'TLS',
    robots_txt: 'robots.txt',
    third_party: 'Third parties',
    ai: 'AI review (advisory)',
  };
  const label = special[area] ?? area.replace(/_/g, ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}
