import type { StoreAuditInput } from '@qa/engine';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../../common/config/app-config.js';
import type { AiGatewayRequest, AiGatewayService, AiOutcome } from './ai-gateway.service.js';
import { ContentReviewService } from './content-review.service.js';

const SCOPE = { organizationId: 'org', projectId: 'project', testRunId: 'run' };

/** Three published articles and a draft, newest first. */
const input = {
  products: [],
  articles: ['a', 'b', 'c', 'draft'].map((externalId, index) => ({
    externalId,
    title: externalId,
    blogTitle: 'Journal',
    body: { text: `Article ${externalId}`, wordCount: 2 },
    isPublished: externalId !== 'draft',
    updatedAt: `2026-12-${20 - index}T10:00:00Z`,
  })),
} as unknown as StoreAuditInput;

/** Reviews one text at a time against a gateway that answers like `answer`, after `delayMs`. */
async function review(
  answer: (request: AiGatewayRequest<unknown>) => Partial<AiOutcome<unknown>>,
  limits: { maxRequests?: number; maxMs?: number; delayMs?: number } = {},
) {
  const asked: { cacheOnly: boolean | undefined; dataClass: string }[] = [];
  const gateway = {
    run: async (_task: string, _scope: unknown, request: AiGatewayRequest<unknown>) => {
      asked.push({ cacheOnly: request.cacheOnly, dataClass: request.dataClass });
      await new Promise((resolve) => setTimeout(resolve, limits.delayMs ?? 0));
      return request.cacheOnly ? { status: 'SKIPPED', reason: 'LIMIT' } : answer(request);
    },
  } as unknown as AiGatewayService;
  const config = {
    ai: {
      apiKey: 'key',
      concurrency: 1,
      contentMaxRequests: limits.maxRequests ?? 100,
      contentMaxMs: limits.maxMs ?? 60_000,
    },
  } as AppConfig;
  const { reviews, unreviewed } = await new ContentReviewService(config, gateway).review(
    input,
    SCOPE,
  );
  return { asked, reviewed: reviews.map((entry) => entry.externalId), unreviewed };
}

const done = (cached: boolean) => () =>
  ({ status: 'DONE', data: { issues: [] }, model: 'm', cached, costMicroUsd: 0 }) as const;
const failed = () => ({ status: 'FAILED', kind: 'INVALID_OUTPUT', message: 'Unusable' }) as const;

describe('AI content review limits (P12-03, P12-04)', () => {
  it('asks about what the storefront shows as such, and drafts as private', async () => {
    const { asked, reviewed } = await review(done(false));
    expect(asked.map((request) => request.dataClass)).toEqual([
      'STOREFRONT',
      'STOREFRONT',
      'STOREFRONT',
      'PRIVATE',
    ]);
    expect(reviewed).toHaveLength(4);
  });

  it('counts every request sent toward the allowance, failed ones too, cached answers not', async () => {
    const limited = {
      asked: [false, false, true, true],
      unreviewed: { reason: 'LIMIT', count: 2 },
    };
    const answered = await review(done(false), { maxRequests: 2 });
    expect(answered.asked.map((request) => request.cacheOnly)).toEqual(limited.asked);
    expect(answered.unreviewed).toEqual([limited.unreviewed]);

    const broken = await review(failed, { maxRequests: 2 });
    expect(broken.asked.map((request) => request.cacheOnly)).toEqual(limited.asked);
    expect(broken.unreviewed).toEqual([{ reason: 'FAILED', count: 2 }, limited.unreviewed]);

    const cached = await review(done(true), { maxRequests: 2 });
    expect(cached.reviewed).toHaveLength(4);
  });

  it('stops asking a slow provider once its time is up', async () => {
    const { asked, reviewed, unreviewed } = await review(done(false), { maxMs: 30, delayMs: 50 });
    expect(asked.map((request) => request.cacheOnly)).toEqual([false, true, true, true]);
    expect(reviewed).toEqual(['a']);
    expect(unreviewed).toEqual([{ reason: 'LIMIT', count: 3 }]);
  });
});
