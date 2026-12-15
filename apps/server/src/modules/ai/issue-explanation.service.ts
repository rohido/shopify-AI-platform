import { HttpStatus, Injectable } from '@nestjs/common';
import type { EvidenceItem, IssueDetailDto, IssueExplanationDto, RuleScope } from '@qa/core';
import { findRule, type IssueSubject, issueExplanationRequest } from '@qa/engine';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { IssuesService } from '../issues/issues.service.js';
import { AiGatewayService } from './ai-gateway.service.js';

/** Issues about store records: their data may not be public, so none of it is sent (D-067). */
const RECORD_SCOPES: ReadonlySet<RuleScope> = new Set([
  'PRODUCT',
  'VARIANT',
  'INVENTORY_LEVEL',
  'COLLECTION',
  'ARTICLE',
  'MEDIA',
]);

const MAX_LIST_ITEMS = 10;

/** Evidence a model can read as text: labels with values, no records, tables or screenshots. */
export function evidenceLines(items: readonly EvidenceItem[]): { label: string; value: string }[] {
  return items.flatMap((item) => {
    switch (item.kind) {
      case 'text':
        return [{ label: item.label, value: item.value }];
      case 'url':
        return [{ label: item.label, value: item.url }];
      case 'code':
        return [{ label: item.label, value: item.code }];
      case 'list':
        return [{ label: item.label, value: item.items.slice(0, MAX_LIST_ITEMS).join(', ') }];
      default:
        return [];
    }
  });
}

/**
 * What the model may know of an issue: the check, plus the page when the issue is about one and
 * the store's pages may be shared (`pages`: anyone can open them, or private data is allowed).
 */
export function issueSubjectOf(
  issue: IssueDetailDto,
  store: { shopify: boolean; pages: boolean },
): IssueSubject {
  const publicPage = store.pages && issue.pageUrl !== null && !RECORD_SCOPES.has(issue.entityType);
  return {
    ruleId: issue.ruleId,
    module: issue.module,
    title: findRule(issue.ruleId)?.title ?? issue.title,
    description: issue.description,
    recommendation: issue.recommendation,
    severity: issue.severity,
    findingType: issue.findingType,
    shopify: store.shopify,
    page:
      publicPage && issue.pageUrl
        ? {
            url: issue.pageUrl,
            detail: issue.detail,
            evidence: evidenceLines(issue.occurrences[0]?.evidence ?? []),
          }
        : null,
  };
}

/**
 * Plain-language explanations of issues on demand (P12-03, D-067), through the AI gateway: the
 * same issue asked again comes from the cache for free, and the workspace's budget holds.
 */
@Injectable()
export class IssueExplanationService {
  constructor(
    private readonly issues: IssuesService,
    private readonly gateway: AiGatewayService,
    private readonly prisma: PrismaService,
  ) {}

  async explain(organizationId: string, issueId: string): Promise<IssueExplanationDto> {
    const issue = await this.issues.get(organizationId, issueId);
    const scope = { organizationId, projectId: issue.projectId, testRunId: null };
    const [project, pages] = await Promise.all([
      this.prisma.project.findFirst({
        where: { id: issue.projectId, organizationId },
        select: { platform: true },
      }),
      this.gateway.maySend('STOREFRONT', scope),
    ]);
    const outcome = await this.gateway.run('ISSUE_EXPLANATION', scope, {
      ...issueExplanationRequest(
        issueSubjectOf(issue, { shopify: project?.platform === 'SHOPIFY', pages }),
      ),
      // Locked pages are left out above, so what remains is fit for anyone.
      dataClass: 'PUBLIC',
    });
    switch (outcome.status) {
      case 'DONE':
        return {
          explanation: outcome.data.explanation,
          steps: outcome.data.steps,
          model: outcome.model,
          cached: outcome.cached,
        };
      case 'SKIPPED':
        throw new AppError(HttpStatus.CONFLICT, 'AI_UNAVAILABLE', outcome.message);
      case 'FAILED':
        throw new AppError(
          HttpStatus.BAD_GATEWAY,
          'AI_UNAVAILABLE',
          'The AI provider couldn’t explain this issue just now. Try again later.',
        );
    }
  }
}
