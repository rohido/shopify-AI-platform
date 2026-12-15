import type {
  EvidenceItem,
  IssueCommentDto,
  IssueDetailDto,
  IssueDto,
  IssueHistoryDto,
  IssueOccurrenceDto,
} from '@qa/core';
import { isAdvisoryRule } from '@qa/engine';
import type { Prisma } from '../../generated/prisma/client.js';

const userSelect = { id: true, name: true, email: true } as const;

export const issueSelect = {
  id: true,
  projectId: true,
  ruleId: true,
  module: true,
  category: true,
  severity: true,
  findingType: true,
  title: true,
  detail: true,
  description: true,
  recommendation: true,
  entityType: true,
  entityKey: true,
  pageUrl: true,
  status: true,
  confidence: true,
  occurrenceCount: true,
  firstSeenRunId: true,
  lastSeenRunId: true,
  firstDetectedAt: true,
  lastDetectedAt: true,
  resolvedAt: true,
  project: { select: { name: true } },
  assignee: { select: userSelect },
} as const satisfies Prisma.IssueSelect;

/** Occurrences shown in the drawer's timeline (most recent runs). */
export const OCCURRENCE_LIMIT = 20;

export const issueDetailSelect = {
  ...issueSelect,
  occurrences: {
    select: { testRunId: true, severity: true, detail: true, evidence: true, detectedAt: true },
    orderBy: { detectedAt: 'desc' },
    take: OCCURRENCE_LIMIT,
  },
  comments: {
    select: { id: true, body: true, createdAt: true, author: { select: userSelect } },
    orderBy: { createdAt: 'asc' },
  },
  history: {
    select: {
      id: true,
      fromStatus: true,
      toStatus: true,
      reason: true,
      testRunId: true,
      createdAt: true,
      changedBy: { select: userSelect },
    },
    orderBy: { createdAt: 'asc' },
  },
} as const satisfies Prisma.IssueSelect;

export const commentSelect = issueDetailSelect.comments.select;

type IssueRow = Prisma.IssueGetPayload<{ select: typeof issueSelect }>;
type IssueDetailRow = Prisma.IssueGetPayload<{ select: typeof issueDetailSelect }>;
type CommentRow = Prisma.IssueCommentGetPayload<{ select: typeof commentSelect }>;
type OccurrenceRow = IssueDetailRow['occurrences'][number];
type HistoryRow = IssueDetailRow['history'][number];

export function toIssueDto(row: IssueRow): IssueDto {
  const { project, resolvedAt, firstDetectedAt, lastDetectedAt, ...rest } = row;
  return {
    ...rest,
    advisory: isAdvisoryRule(row.ruleId),
    projectName: project.name,
    firstDetectedAt: firstDetectedAt.toISOString(),
    lastDetectedAt: lastDetectedAt.toISOString(),
    resolvedAt: resolvedAt?.toISOString() ?? null,
  };
}

export function toCommentDto(row: CommentRow): IssueCommentDto {
  return { id: row.id, author: row.author, body: row.body, createdAt: row.createdAt.toISOString() };
}

function toOccurrenceDto(row: OccurrenceRow): IssueOccurrenceDto {
  return {
    testRunId: row.testRunId,
    severity: row.severity,
    detail: row.detail,
    detectedAt: row.detectedAt.toISOString(),
    // Written by IssueRecorder from the engine's EvidenceItem[]; never user input.
    evidence: Array.isArray(row.evidence) ? (row.evidence as unknown as EvidenceItem[]) : [],
  };
}

function toHistoryDto(row: HistoryRow): IssueHistoryDto {
  return {
    id: row.id,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    reason: row.reason,
    changedBy: row.changedBy,
    testRunId: row.testRunId,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toIssueDetailDto(row: IssueDetailRow): IssueDetailDto {
  const { occurrences, comments, history, ...issue } = row;
  return {
    ...toIssueDto(issue),
    occurrences: occurrences.map(toOccurrenceDto),
    comments: comments.map(toCommentDto),
    history: history.map(toHistoryDto),
  };
}
