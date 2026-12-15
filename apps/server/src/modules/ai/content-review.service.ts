import { Inject, Injectable } from '@nestjs/common';
import {
  type ContentReview,
  type ContentReviews,
  type ContentSubject,
  contentQualityRequest,
  liveProducts,
  type StoreAuditInput,
  verifiedContentIssues,
} from '@qa/engine';
import { inParallel } from '../../common/concurrency/in-parallel.js';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import type { AiScope } from './ai-budget.service.js';
import { type AiDataClass, AiGatewayService } from './ai-gateway.service.js';

interface Candidate {
  kind: ContentReview['kind'];
  externalId: string;
  subject: ContentSubject;
  /** Published: what the storefront shows; anything else only the store's admin sees. */
  dataClass: AiDataClass;
  updatedAt: string;
}

/** Live products and articles with text, most recently updated first (most likely changed). */
function candidatesOf(input: StoreAuditInput): Candidate[] {
  const products = liveProducts(input)
    .filter((product) => product.description.text.trim() !== '')
    .map(
      (product): Candidate => ({
        kind: 'PRODUCT',
        externalId: product.externalId,
        subject: {
          kind: 'PRODUCT',
          title: product.title,
          body: product.description.text,
          category: product.productType ?? product.category,
        },
        dataClass: product.onlineStoreUrl ? 'STOREFRONT' : 'PRIVATE',
        updatedAt: product.updatedAt,
      }),
    );
  const articles = input.articles
    .filter((article) => article.body.text.trim() !== '')
    .map(
      (article): Candidate => ({
        kind: 'ARTICLE',
        externalId: article.externalId,
        subject: {
          kind: 'ARTICLE',
          title: article.title,
          body: article.body.text,
          category: article.blogTitle,
        },
        dataClass: article.isPublished ? 'STOREFRONT' : 'PRIVATE',
        updatedAt: article.updatedAt,
      }),
    );
  return [...products, ...articles].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * The AI content review of one audit (P12-03, D-065): every live product description and article
 * goes through the AI gateway — unchanged texts come back from its cache for free, new requests
 * stop at `AI_CONTENT_MAX_REQUESTS`, after `AI_CONTENT_MAX_MINUTES` and at the budgets — and only
 * issues the text backs up are kept.
 */
@Injectable()
export class ContentReviewService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gateway: AiGatewayService,
  ) {}

  get enabled(): boolean {
    return this.config.ai.apiKey !== null;
  }

  async review(input: StoreAuditInput, scope: AiScope): Promise<ContentReviews> {
    const reviews: ContentReview[] = [];
    const unreviewed = new Map<string, number>();
    const skip = (reason: string) => unreviewed.set(reason, (unreviewed.get(reason) ?? 0) + 1);
    let sent = 0;
    const until = Date.now() + this.config.ai.contentMaxMs;
    await inParallel(candidatesOf(input), this.config.ai.concurrency, async (candidate) => {
      const outcome = await this.gateway.run('CONTENT_QUALITY', scope, {
        ...contentQualityRequest(candidate.subject),
        dataClass: candidate.dataClass,
        cacheOnly: sent >= this.config.ai.contentMaxRequests || Date.now() > until,
      });
      if (outcome.status === 'FAILED' || (outcome.status === 'DONE' && !outcome.cached)) {
        sent += 1;
      }
      if (outcome.status === 'DONE') {
        reviews.push({
          kind: candidate.kind,
          externalId: candidate.externalId,
          issues: verifiedContentIssues(candidate.subject, outcome.data),
          model: outcome.model,
          cached: outcome.cached,
        });
        return;
      }
      skip(outcome.status === 'SKIPPED' ? outcome.reason : 'FAILED');
    });
    return {
      reviews,
      unreviewed: [...unreviewed].map(([reason, count]) => ({ reason, count })),
    };
  }
}
