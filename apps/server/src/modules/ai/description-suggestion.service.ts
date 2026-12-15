import { HttpStatus, Injectable } from '@nestjs/common';
import { ACTIVE_ISSUE_STATUSES, type DescriptionSuggestionDto } from '@qa/core';
import { extractFragment } from '@qa/crawler';
import {
  type DescriptionSubject,
  descriptionSuggestionRequest,
  findRule,
  unverifiedFigures,
} from '@qa/engine';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { AiGatewayService } from './ai-gateway.service.js';

const MAX_PROBLEMS = 8;

/** Variant options as name → distinct values, in first-seen order. */
function optionsOf(variants: { options: unknown }[]): DescriptionSubject['options'] {
  const byName = new Map<string, string[]>();
  for (const variant of variants) {
    const options = Array.isArray(variant.options) ? variant.options : [];
    for (const option of options as { name?: unknown; value?: unknown }[]) {
      if (typeof option.name !== 'string' || typeof option.value !== 'string') {
        continue;
      }
      const values = byName.get(option.name) ?? [];
      if (!values.includes(option.value) && option.value !== 'Default Title') {
        values.push(option.value);
      }
      byName.set(option.name, values);
    }
  }
  return [...byName]
    .filter(([, values]) => values.length > 0)
    .map(([name, values]) => ({ name, values }));
}

/**
 * A better description for one product, on request (P12-03, D-068): from the synced product's own
 * data and its open content findings, through the AI gateway. A product not on the online store
 * is private data and stays home until `AI_PRIVATE_DATA_ALLOWED`.
 */
@Injectable()
export class DescriptionSuggestionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: AiGatewayService,
  ) {}

  async suggest(
    organizationId: string,
    projectId: string,
    externalId: string,
  ): Promise<DescriptionSuggestionDto> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
    const [product, problems] = await Promise.all([
      this.prisma.product.findUnique({
        where: { projectId_externalId: { projectId, externalId } },
        select: {
          title: true,
          descriptionHtml: true,
          productType: true,
          vendor: true,
          status: true,
          onlineStoreUrl: true,
          variants: { select: { options: true }, orderBy: { position: 'asc' } },
        },
      }),
      this.prisma.issue.findMany({
        where: {
          projectId,
          entityType: 'PRODUCT',
          entityKey: externalId,
          module: 'CONTENT',
          status: { in: [...ACTIVE_ISSUE_STATUSES] },
        },
        orderBy: { severity: 'asc' },
        take: MAX_PROBLEMS,
        select: { ruleId: true, title: true, detail: true },
      }),
    ]);
    if (!product) {
      throw AppError.notFound('Product');
    }
    const subject: DescriptionSubject = {
      title: product.title,
      productType: product.productType,
      vendor: product.vendor,
      options: optionsOf(product.variants),
      description: extractFragment(product.descriptionHtml).text,
      problems: problems.map(
        (issue) =>
          `${findRule(issue.ruleId)?.title ?? issue.title}${issue.detail ? `: ${issue.detail}` : ''}`,
      ),
    };
    const published =
      product.onlineStoreUrl !== null &&
      (product.status === 'ACTIVE' || product.status === 'UNLISTED');
    const outcome = await this.gateway.run(
      'DESCRIPTION_SUGGESTIONS',
      { organizationId, projectId, testRunId: null },
      { ...descriptionSuggestionRequest(subject), dataClass: published ? 'STOREFRONT' : 'PRIVATE' },
    );
    switch (outcome.status) {
      case 'DONE':
        return {
          ...outcome.data,
          checkFigures: unverifiedFigures(subject, outcome.data.description),
          model: outcome.model,
          cached: outcome.cached,
        };
      case 'SKIPPED':
        throw new AppError(HttpStatus.CONFLICT, 'AI_UNAVAILABLE', outcome.message);
      case 'FAILED':
        throw new AppError(
          HttpStatus.BAD_GATEWAY,
          'AI_UNAVAILABLE',
          'The AI provider couldn’t write a suggestion just now. Try again later.',
        );
    }
  }
}
