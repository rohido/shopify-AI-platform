import { Injectable } from '@nestjs/common';
import type { CatalogKind, LinkSuggestionDto, UpdateLinkSuggestionInput } from '@qa/core';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

const select = {
  id: true,
  sourceKind: true,
  sourceTitle: true,
  sourcePath: true,
  targetKind: true,
  targetTitle: true,
  targetPath: true,
  targetReason: true,
  anchorText: true,
  excerpt: true,
  reason: true,
  model: true,
  status: true,
  decidedAt: true,
  updatedAt: true,
} as const satisfies Prisma.LinkSuggestionSelect;

type Row = Prisma.LinkSuggestionGetPayload<{ select: typeof select }>;

const toDto = (row: Row): LinkSuggestionDto => ({
  id: row.id,
  source: { kind: row.sourceKind as CatalogKind, title: row.sourceTitle, path: row.sourcePath },
  target: {
    kind: row.targetKind as CatalogKind,
    title: row.targetTitle,
    path: row.targetPath,
    reason: row.targetReason === 'DEEP' ? 'DEEP' : 'ORPHAN',
  },
  anchorText: row.anchorText,
  excerpt: row.excerpt,
  reason: row.reason,
  model: row.model,
  status: row.status,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  updatedAt: row.updatedAt.toISOString(),
});

/** Reading and deciding linking suggestions, inside the caller's workspace (P12-03). */
@Injectable()
export class LinkSuggestionsQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async list(organizationId: string, projectId: string): Promise<LinkSuggestionDto[]> {
    await this.project(organizationId, projectId);
    const rows = await this.prisma.linkSuggestion.findMany({
      where: { organizationId, projectId },
      // Open first (enum order), newest first.
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }, { id: 'asc' }],
      select,
    });
    return rows.map(toDto);
  }

  async decide(
    organizationId: string,
    userId: string,
    projectId: string,
    suggestionId: string,
    input: UpdateLinkSuggestionInput,
  ): Promise<LinkSuggestionDto> {
    await this.project(organizationId, projectId);
    const existing = await this.prisma.linkSuggestion.findFirst({
      where: { id: suggestionId, organizationId, projectId },
      select: { id: true },
    });
    if (!existing) {
      throw AppError.notFound('Link suggestion');
    }
    const open = input.status === 'OPEN';
    const row = await this.prisma.linkSuggestion.update({
      where: { id: suggestionId },
      data: {
        status: input.status,
        decidedById: open ? null : userId,
        decidedAt: open ? null : new Date(),
      },
      select,
    });
    return toDto(row);
  }

  private async project(organizationId: string, projectId: string): Promise<void> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
  }
}
