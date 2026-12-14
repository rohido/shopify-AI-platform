import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RuleOverrides } from '@qa/core';
import { extractFragment } from '@qa/crawler';
import {
  type LinkSource,
  linkCandidates,
  linkRankingRequest,
  linkTargetOptions,
  linkTargets,
  type StorefrontAuditInput,
  sourceLinksTo,
  verifiedLinkPicks,
} from '@qa/engine';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { AiScope } from './ai-budget.service.js';
import { AiGatewayService } from './ai-gateway.service.js';

/** Records per audit, candidates per record and in all: one small request. */
const MAX_TARGETS = 15;
const PER_TARGET = 4;
const MAX_CANDIDATES = 60;

type LinkScope = AiScope & { projectId: string; testRunId: string | null };

const pairKey = (sourceExternalId: string, targetExternalId: string) =>
  `${sourceExternalId}\n${targetExternalId}`;

/**
 * Internal-linking suggestions after each audit's storefront check (P12-03, D-069): records that
 * need links, candidate passages in the store's own published texts, one AI request to rank them,
 * and suggestions the merchant accepts or dismisses. Open suggestions are the latest audit's
 * ideas; decisions stay, and an accepted one goes once its link is in place.
 */
@Injectable()
export class LinkSuggestionService {
  private readonly logger = new Logger(LinkSuggestionService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly gateway: AiGatewayService,
  ) {}

  get enabled(): boolean {
    return this.config.ai.apiKey !== null;
  }

  /**
   * How many suggestions this audit made or refreshed; null when it couldn't judge. `rules` are
   * the audit's rule overrides: suggestions follow what its storefront rules flag.
   */
  async suggest(
    input: StorefrontAuditInput,
    scope: LinkScope,
    rules: RuleOverrides = {},
  ): Promise<number | null> {
    if (!input.crawlComplete) {
      // Only a complete crawl can tell what nothing links to.
      return null;
    }
    const sources = await this.sourcesOf(scope.projectId);
    const decided = await this.settle(scope, sources);
    const candidates = linkCandidates(linkTargets(input, linkTargetOptions(rules)), sources, {
      targets: MAX_TARGETS,
      perTarget: PER_TARGET,
      total: MAX_CANDIDATES,
      skip: (source, target) => decided.has(pairKey(source.externalId, target.externalId)),
    });
    if (candidates.length === 0) {
      await this.dropOpen(scope, []);
      return 0;
    }
    // Published texts and live records only: public data.
    const outcome = await this.gateway.run('LINK_SUGGESTIONS', scope, {
      ...linkRankingRequest(candidates),
      dataClass: 'PUBLIC',
    });
    if (outcome.status !== 'DONE') {
      // The last audit's ideas stay until one gets an answer.
      this.logger.warn(
        { testRunId: scope.testRunId, status: outcome.status, why: outcome.message },
        'No linking suggestions this audit',
      );
      return null;
    }
    const kept: string[] = [];
    for (const { candidate, anchorText, reason } of verifiedLinkPicks(candidates, outcome.data)) {
      const values = {
        testRunId: scope.testRunId,
        sourceKind: candidate.source.kind,
        sourceTitle: candidate.source.title,
        sourcePath: candidate.source.path,
        targetKind: candidate.target.kind,
        targetTitle: candidate.target.title,
        targetPath: candidate.target.path,
        targetReason: candidate.target.reason,
        anchorText,
        excerpt: candidate.excerpt,
        reason,
        model: outcome.model,
      };
      const row = await this.prisma.linkSuggestion.upsert({
        where: {
          projectId_sourceExternalId_targetExternalId: {
            projectId: scope.projectId,
            sourceExternalId: candidate.source.externalId,
            targetExternalId: candidate.target.externalId,
          },
        },
        create: {
          organizationId: scope.organizationId,
          projectId: scope.projectId,
          sourceExternalId: candidate.source.externalId,
          targetExternalId: candidate.target.externalId,
          ...values,
        },
        update: values,
        select: { id: true },
      });
      kept.push(row.id);
    }
    await this.dropOpen(scope, kept);
    return kept.length;
  }

  /**
   * Clears accepted suggestions that are done (the text links to the record now) or moot (the
   * text is gone), and returns the pairs the merchant decided on, which stay out of the request.
   */
  private async settle(scope: LinkScope, sources: LinkSource[]): Promise<Set<string>> {
    const rows = await this.prisma.linkSuggestion.findMany({
      where: {
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        status: { in: ['ACCEPTED', 'DISMISSED'] },
      },
      select: {
        id: true,
        status: true,
        sourceExternalId: true,
        targetExternalId: true,
        targetPath: true,
      },
    });
    const byId = new Map(sources.map((source) => [source.externalId, source]));
    const finished = rows
      .filter((row) => {
        const source = byId.get(row.sourceExternalId);
        return row.status === 'ACCEPTED' && (!source || sourceLinksTo(source, row.targetPath));
      })
      .map((row) => row.id);
    if (finished.length > 0) {
      await this.prisma.linkSuggestion.deleteMany({
        where: { organizationId: scope.organizationId, id: { in: finished } },
      });
    }
    return new Set(rows.map((row) => pairKey(row.sourceExternalId, row.targetExternalId)));
  }

  /** Open suggestions this audit didn't make again go: their record or passage changed. */
  private async dropOpen(scope: LinkScope, kept: string[]): Promise<void> {
    await this.prisma.linkSuggestion.deleteMany({
      where: {
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        status: 'OPEN',
        id: { notIn: kept },
      },
    });
  }

  /** The store's published texts a link could go in. */
  private async sourcesOf(projectId: string): Promise<LinkSource[]> {
    const [articles, pages, products] = await Promise.all([
      this.prisma.article.findMany({
        where: { projectId, isPublished: true },
        select: {
          externalId: true,
          title: true,
          handle: true,
          bodyHtml: true,
          blog: { select: { handle: true } },
        },
      }),
      this.prisma.shopPage.findMany({
        where: { projectId, isPublished: true },
        select: { externalId: true, title: true, handle: true, bodyHtml: true },
      }),
      this.prisma.product.findMany({
        where: { projectId, onlineStoreUrl: { not: null }, status: 'ACTIVE' },
        select: { externalId: true, title: true, handle: true, descriptionHtml: true },
      }),
    ]);
    const source = (
      kind: LinkSource['kind'],
      row: { externalId: string; title: string },
      path: string,
      html: string,
    ): LinkSource => {
      const facts = extractFragment(html);
      return {
        kind,
        externalId: row.externalId,
        title: row.title,
        path,
        text: facts.text,
        links: facts.links.map((link) => link.href),
      };
    };
    return [
      ...articles.map((row) =>
        source('ARTICLE', row, `/blogs/${row.blog.handle}/${row.handle}`, row.bodyHtml),
      ),
      ...pages.map((row) => source('PAGE', row, `/pages/${row.handle}`, row.bodyHtml)),
      ...products.map((row) =>
        source('PRODUCT', row, `/products/${row.handle}`, row.descriptionHtml),
      ),
    ].filter((entry) => entry.text.trim() !== '');
  }
}
