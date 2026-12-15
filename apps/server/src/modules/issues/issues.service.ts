import { Injectable } from '@nestjs/common';
import {
  ACTIVE_ISSUE_STATUSES,
  type BulkUpdateIssuesInput,
  type BulkUpdateResultDto,
  type IssueCommentDto,
  type IssueDetailDto,
  type IssueDto,
  type IssueSort,
  type IssueStatus,
  type IssueStatusFilter,
  type ListIssuesQuery,
  type Paginated,
  type UpdateIssueInput,
} from '@qa/core';
import { isAdvisoryRule } from '@qa/engine';
import { AppError } from '../../common/errors/app-error.js';
import { pages } from '../../common/http/csv.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  commentSelect,
  issueDetailSelect,
  issueSelect,
  toCommentDto,
  toIssueDetailDto,
  toIssueDto,
} from './issue.mapper.js';

const RESOLVED_STATUSES: IssueStatus[] = ['FIXED', 'VERIFIED'];

function statusWhere(filter: IssueStatusFilter | undefined): Prisma.IssueWhereInput {
  switch (filter) {
    case undefined:
      return {};
    case 'ACTIVE':
      return { status: { in: [...ACTIVE_ISSUE_STATUSES] } };
    case 'RESOLVED':
      return { status: { in: RESOLVED_STATUSES } };
    default:
      return { status: filter };
  }
}

const ORDER: Record<IssueSort, Prisma.IssueOrderByWithRelationInput[]> = {
  // Severity is a Postgres enum declared CRITICAL → INFO, so ascending = most severe first.
  severity: [{ severity: 'asc' }, { lastDetectedAt: 'desc' }, { id: 'asc' }],
  recent: [{ lastDetectedAt: 'desc' }, { id: 'asc' }],
  oldest: [{ firstDetectedAt: 'asc' }, { id: 'asc' }],
  occurrences: [{ occurrenceCount: 'desc' }, { severity: 'asc' }, { id: 'asc' }],
};

/** Status changes keep `resolvedAt` in step: set when resolved, cleared when work resumes. */
const resolvedAtFor = (status: IssueStatus, now: Date): Date | null =>
  RESOLVED_STATUSES.includes(status) ? now : null;

/** Issue tracking (PRD §12.5, §15.3): list/filter, detail with evidence, status, assignment, comments. */
@Injectable()
export class IssuesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(organizationId: string, query: ListIssuesQuery): Promise<Paginated<IssueDto>> {
    const where = this.where(organizationId, query);
    const [total, rows] = await Promise.all([
      this.prisma.issue.count({ where }),
      this.prisma.issue.findMany({
        where,
        select: issueSelect,
        orderBy: ORDER[query.sort],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return { items: rows.map(toIssueDto), total, page: query.page, pageSize: query.pageSize };
  }

  /** Every issue matching the filters, as CSV rows (P4-08), streamed page by page. */
  async *exportRows(organizationId: string, query: ListIssuesQuery): AsyncGenerator<unknown[]> {
    const where = this.where(organizationId, query);
    const rows = pages((afterId, take) =>
      this.prisma.issue.findMany({
        where,
        orderBy: { id: 'asc' },
        take,
        ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
        select: {
          id: true,
          ruleId: true,
          module: true,
          category: true,
          severity: true,
          findingType: true,
          status: true,
          title: true,
          detail: true,
          entityType: true,
          entityKey: true,
          pageUrl: true,
          occurrenceCount: true,
          firstDetectedAt: true,
          lastDetectedAt: true,
          recommendation: true,
        },
      }),
    );
    for await (const issue of rows) {
      yield [
        issue.id,
        issue.ruleId,
        issue.module,
        issue.category,
        issue.severity,
        issue.findingType,
        issue.status,
        issue.title,
        issue.detail,
        issue.entityType,
        issue.entityKey,
        issue.pageUrl,
        issue.occurrenceCount,
        issue.firstDetectedAt,
        issue.lastDetectedAt,
        issue.recommendation,
        isAdvisoryRule(issue.ruleId),
      ];
    }
  }

  private where(organizationId: string, query: ListIssuesQuery): Prisma.IssueWhereInput {
    const contains = (value: string) => ({ contains: value, mode: 'insensitive' as const });
    return {
      organizationId,
      project: { deletedAt: null },
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.testRunId ? { occurrences: { some: { testRunId: query.testRunId } } } : {}),
      ...(query.module ? { module: query.module } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.findingType ? { findingType: query.findingType } : {}),
      ...(query.ruleId ? { ruleId: query.ruleId } : {}),
      ...(query.pageUrl ? { pageUrl: query.pageUrl } : {}),
      ...statusWhere(query.status),
      ...(query.q
        ? {
            OR: [
              { title: contains(query.q) },
              { entityKey: contains(query.q) },
              { pageUrl: contains(query.q) },
              { ruleId: contains(query.q) },
            ],
          }
        : {}),
    };
  }

  async get(organizationId: string, issueId: string): Promise<IssueDetailDto> {
    const row = await this.prisma.issue.findFirst({
      where: { id: issueId, organizationId, project: { deletedAt: null } },
      select: issueDetailSelect,
    });
    if (!row) {
      throw AppError.notFound('Issue');
    }
    return toIssueDetailDto(row);
  }

  async update(
    organizationId: string,
    actorUserId: string,
    issueId: string,
    input: UpdateIssueInput,
  ): Promise<IssueDto> {
    const issue = await this.findOwned(organizationId, issueId);
    if (input.assigneeId) {
      await this.assertMember(organizationId, input.assigneeId);
    }
    const now = new Date();
    const statusChanged = input.status !== undefined && input.status !== issue.status;
    const row = await this.prisma.$transaction(async (tx) => {
      if (statusChanged && input.status) {
        await tx.issueHistory.create({
          data: {
            issueId,
            fromStatus: issue.status,
            toStatus: input.status,
            reason: 'USER',
            changedById: actorUserId,
          },
        });
      }
      return tx.issue.update({
        where: { id: issueId },
        data: {
          ...(statusChanged && input.status
            ? { status: input.status, resolvedAt: resolvedAtFor(input.status, now) }
            : {}),
          ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
        },
        select: issueSelect,
      });
    });
    return toIssueDto(row);
  }

  async bulkUpdateStatus(
    organizationId: string,
    actorUserId: string,
    input: BulkUpdateIssuesInput,
  ): Promise<BulkUpdateResultDto> {
    const issues = await this.prisma.issue.findMany({
      where: { id: { in: input.ids }, organizationId, project: { deletedAt: null } },
      select: { id: true, status: true },
    });
    const changing = issues.filter((issue) => issue.status !== input.status);
    if (changing.length === 0) {
      return { updated: 0 };
    }
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.issue.updateMany({
        where: { id: { in: changing.map((issue) => issue.id) } },
        data: { status: input.status, resolvedAt: resolvedAtFor(input.status, now) },
      }),
      this.prisma.issueHistory.createMany({
        data: changing.map((issue) => ({
          issueId: issue.id,
          fromStatus: issue.status,
          toStatus: input.status,
          reason: 'USER' as const,
          changedById: actorUserId,
          createdAt: now,
        })),
      }),
    ]);
    return { updated: changing.length };
  }

  async comment(
    organizationId: string,
    actorUserId: string,
    issueId: string,
    body: string,
  ): Promise<IssueCommentDto> {
    await this.findOwned(organizationId, issueId);
    const row = await this.prisma.issueComment.create({
      data: { issueId, userId: actorUserId, body },
      select: commentSelect,
    });
    return toCommentDto(row);
  }

  private async findOwned(organizationId: string, issueId: string) {
    const issue = await this.prisma.issue.findFirst({
      where: { id: issueId, organizationId, project: { deletedAt: null } },
      select: { id: true, status: true },
    });
    if (!issue) {
      throw AppError.notFound('Issue');
    }
    return issue;
  }

  private async assertMember(organizationId: string, userId: string): Promise<void> {
    const member = await this.prisma.organizationMember.findFirst({
      where: { organizationId, userId },
      select: { userId: true },
    });
    if (!member) {
      throw AppError.validation([
        { path: 'assigneeId', message: 'Assignee must be a member of this organization' },
      ]);
    }
  }
}
