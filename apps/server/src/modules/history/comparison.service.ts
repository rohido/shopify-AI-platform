import { Injectable } from '@nestjs/common';
import {
  AUDIT_MODULES,
  type ComparisonIssueDto,
  type ModuleFacts,
  moduleFactsSchema,
  type RunComparisonDto,
  SEVERITIES,
  type SeverityCounts,
} from '@qa/core';
import { emptySeverityCounts, overallScore } from '@qa/engine';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';

const FINISHED = ['COMPLETED', 'PARTIAL'] as const;
const SEVERITY_RANK = new Map(SEVERITIES.map((severity, index) => [severity, index]));
const TOP = 20;

interface RunRef {
  id: string;
  projectId: string;
  createdAt: Date;
  summaries: { module: string; score: number | null }[];
  jobs: { result: unknown }[];
}

const factsOf = (run: RunRef | null): ModuleFacts[] =>
  (run?.jobs ?? []).flatMap((job) => {
    const facts = moduleFactsSchema.safeParse((job.result as { facts?: unknown } | null)?.facts);
    return facts.success ? [facts.data] : [];
  });

/**
 * Two audits of one project side by side (P6-01): score deltas, issues new / fixed / reopened /
 * unchanged between them (also across audits in between: "fixed" means verified fixed by an audit
 * after the older one), and store snapshot changes from the content facts.
 */
@Injectable()
export class ComparisonService {
  constructor(private readonly prisma: PrismaService) {}

  async compare(
    organizationId: string,
    testRunId: string,
    againstId?: string,
  ): Promise<RunComparisonDto> {
    const current = await this.load(organizationId, testRunId);
    if (!current) {
      throw AppError.notFound('Audit');
    }
    const previous = againstId
      ? await this.load(organizationId, againstId)
      : await this.previousOf(current);
    if (againstId && (!previous || previous.projectId !== current.projectId)) {
      throw AppError.notFound('Audit to compare with');
    }
    const [older, newer] =
      previous && previous.createdAt > current.createdAt
        ? [current, previous]
        : [previous, current];

    const occurrences = async (runId: string) =>
      new Map(
        (
          await this.prisma.issueOccurrence.findMany({
            where: { testRunId: runId, issue: { findingType: { not: 'INFO' } } },
            select: { issueId: true, severity: true },
          })
        ).map((row) => [row.issueId, row.severity]),
      );
    const now = await occurrences(newer.id);
    const before = older ? await occurrences(older.id) : new Map<string, keyof SeverityCounts>();
    const between = older
      ? (
          await this.prisma.testRun.findMany({
            where: {
              projectId: newer.projectId,
              createdAt: { gt: older.createdAt, lte: newer.createdAt },
            },
            select: { id: true },
          })
        ).map((run) => run.id)
      : [newer.id];
    const transitions = await this.prisma.issueHistory.findMany({
      where: { testRunId: { in: between }, reason: { in: ['AUTO_RESOLVED', 'AUTO_REOPENED'] } },
      select: { issueId: true, reason: true },
    });
    const reopenedIds = new Set(
      transitions
        .filter((t) => t.reason === 'AUTO_REOPENED' && now.has(t.issueId))
        .map((t) => t.issueId),
    );
    const resolvedIds = new Set(
      transitions.filter((t) => t.reason === 'AUTO_RESOLVED').map((t) => t.issueId),
    );
    const newIds = [...now.keys()].filter((id) => !before.has(id) && !reopenedIds.has(id));
    const fixedIds = older
      ? [...before.keys()].filter((id) => !now.has(id) && resolvedIds.has(id))
      : [];
    const unchanged = [...now.keys()].filter((id) => before.has(id) && !reopenedIds.has(id)).length;

    const counts = (map: Map<string, keyof SeverityCounts>): SeverityCounts => {
      const result = emptySeverityCounts();
      for (const severity of map.values()) {
        result[severity] += 1;
      }
      return result;
    };
    const describe = async (ids: string[]): Promise<ComparisonIssueDto[]> =>
      (
        await this.prisma.issue.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            ruleId: true,
            module: true,
            severity: true,
            title: true,
            pageUrl: true,
          },
        })
      )
        .sort((a, b) => (SEVERITY_RANK.get(a.severity) ?? 9) - (SEVERITY_RANK.get(b.severity) ?? 9))
        .slice(0, TOP);

    const score = (run: RunRef | null, module: string) =>
      run?.summaries.find((summary) => summary.module === module)?.score ?? null;
    const overall = (run: RunRef | null) =>
      run ? overallScore(run.summaries.map((summary) => summary.score)) : null;

    return {
      current: {
        id: newer.id,
        createdAt: newer.createdAt.toISOString(),
        overallScore: overall(newer),
      },
      previous: older
        ? { id: older.id, createdAt: older.createdAt.toISOString(), overallScore: overall(older) }
        : null,
      scores: AUDIT_MODULES.filter(
        (module) => score(newer, module) !== null || score(older, module) !== null,
      ).map((module) => {
        const a = score(newer, module);
        const b = score(older, module);
        return { module, current: a, previous: b, delta: a !== null && b !== null ? a - b : null };
      }),
      issues: {
        new: newIds.length,
        fixed: fixedIds.length,
        reopened: reopenedIds.size,
        unchanged,
        bySeverity: { current: counts(now), previous: older ? counts(before) : null },
      },
      newIssues: await describe(newIds),
      fixedIssues: await describe(fixedIds),
      store: storeChanges(factsOf(newer), factsOf(older)),
    };
  }

  private load(organizationId: string, testRunId: string): Promise<RunRef | null> {
    return this.prisma.testRun.findFirst({
      where: { id: testRunId, organizationId, project: { deletedAt: null } },
      select: {
        id: true,
        projectId: true,
        createdAt: true,
        summaries: { select: { module: true, score: true } },
        jobs: { where: { module: 'CONTENT' }, select: { result: true } },
      },
    });
  }

  private previousOf(run: RunRef): Promise<RunRef | null> {
    return this.prisma.testRun.findFirst({
      where: {
        projectId: run.projectId,
        status: { in: [...FINISHED] },
        createdAt: { lt: run.createdAt },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        projectId: true,
        createdAt: true,
        summaries: { select: { module: true, score: true } },
        jobs: { where: { module: 'CONTENT' }, select: { result: true } },
      },
    });
  }
}

function storeChanges(current: ModuleFacts[], previous: ModuleFacts[]): RunComparisonDto['store'] {
  const pick = <K extends ModuleFacts['kind']>(list: ModuleFacts[], kind: K) =>
    list.find((facts): facts is Extract<ModuleFacts, { kind: K }> => facts.kind === kind) ?? null;
  const products = [pick(current, 'CONTENT_PRODUCTS'), pick(previous, 'CONTENT_PRODUCTS')] as const;
  const collections = [
    pick(current, 'CONTENT_COLLECTIONS'),
    pick(previous, 'CONTENT_COLLECTIONS'),
  ] as const;
  const blogs = [pick(current, 'CONTENT_BLOGS'), pick(previous, 'CONTENT_BLOGS')] as const;
  const inventory = [
    pick(current, 'CONTENT_INVENTORY'),
    pick(previous, 'CONTENT_INVENTORY'),
  ] as const;
  if (![...products, ...collections, ...blogs, ...inventory].some(Boolean)) {
    return null;
  }
  const locations = new Map<
    string,
    { location: string; current: number | null; previous: number | null }
  >();
  for (const [index, facts] of inventory.entries()) {
    for (const location of facts?.byLocation ?? []) {
      const entry = locations.get(location.externalId) ?? {
        location: location.name,
        current: null,
        previous: null,
      };
      entry[index === 0 ? 'current' : 'previous'] = location.available;
      locations.set(location.externalId, entry);
    }
  }
  return {
    products: {
      current: products[0]?.totalProducts ?? null,
      previous: products[1]?.totalProducts ?? null,
    },
    variants: {
      current: products[0]?.totalVariants ?? null,
      previous: products[1]?.totalVariants ?? null,
    },
    collections: {
      current: collections[0]?.total ?? null,
      previous: collections[1]?.total ?? null,
    },
    articles: { current: blogs[0]?.articles ?? null, previous: blogs[1]?.articles ?? null },
    inventory: [...locations.values()],
  };
}
