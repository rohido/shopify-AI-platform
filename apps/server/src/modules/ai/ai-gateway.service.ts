import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AiError, type AiErrorKind, responseSchemaOf } from '@qa/ai';
import type { AiTask } from '@qa/core';
import { type AiPrice, APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { toJsonValue } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { redactPrivate } from '../../common/privacy/redaction.js';
import { DAY_MS } from '../../common/time/day.js';
import { AiService, type AiTaskRequest } from './ai.service.js';
import { AiBudgetService, type AiScope } from './ai-budget.service.js';
import { costMicroUsd } from './ai-costs.js';

/**
 * Who may see what a request holds (D-063, D-072). PUBLIC: nothing of the store's own, such as
 * which checks failed. STOREFRONT: what visitors of the storefront see, so public unless the store
 * sits behind a password. PRIVATE: what only the store's admin sees.
 */
export type AiDataClass = 'PUBLIC' | 'STOREFRONT' | 'PRIVATE';

export interface AiGatewayRequest<T> extends AiTaskRequest<T> {
  dataClass: AiDataClass;
  /** Answer only from the cache: the caller's request allowance is used up (skipped as LIMIT). */
  cacheOnly?: boolean;
}

export type AiSkipReason = 'DISABLED' | 'PRIVATE_DATA' | 'BUDGET' | 'TOO_LARGE' | 'LIMIT';

/** AI never stops an audit (P12-04): callers get an answer, or a reason they got none. */
export type AiOutcome<T> =
  | { status: 'DONE'; data: T; model: string; cached: boolean; costMicroUsd: number }
  | { status: 'SKIPPED'; reason: AiSkipReason; message: string }
  | { status: 'FAILED'; kind: AiErrorKind; message: string };

/** Failures of the provider or the account, whatever the request. */
const OUTAGE: ReadonlySet<AiErrorKind> = new Set([
  'UNAVAILABLE',
  'RATE_LIMITED',
  'AUTH',
  'ACCOUNT',
]);

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

/**
 * Every AI use case goes through here (P12-02, D-063): data that isn't public stays home until the
 * provider's terms are confirmed, credentials and personal data are masked, an answer for content
 * already analysed comes from the cache, and the workspace's and audit's budgets hold before
 * anything is sent. Each request leaves a metering row. While the provider is down, requests fail
 * at once instead of waiting it out one by one (P12-04).
 */
@Injectable()
export class AiGatewayService {
  private readonly logger = new Logger(AiGatewayService.name);
  /** Provider failures in a row, and until when requests pause; per process. */
  private outages = 0;
  private pausedUntil = 0;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly ai: AiService,
    private readonly budgets: AiBudgetService,
    private readonly prisma: PrismaService,
  ) {}

  async run<T>(task: AiTask, scope: AiScope, request: AiGatewayRequest<T>): Promise<AiOutcome<T>> {
    if (!this.ai.enabled) {
      return skipped('DISABLED', 'No AI provider is configured');
    }
    if (!(await this.budgets.includesAi(scope.organizationId))) {
      return skipped('DISABLED', 'The workspace’s plan doesn’t include AI');
    }
    const { dataClass, cacheOnly, ...rest } = request;
    const held = await this.heldBack(dataClass, scope);
    if (held) {
      return skipped('PRIVATE_DATA', held);
    }
    const prepared: AiTaskRequest<T> = {
      ...rest,
      input: redactPrivate(rest.input).text,
      maxOutputTokens: rest.maxOutputTokens ?? this.config.ai.maxOutputTokens,
    };
    const model = this.ai.modelFor(task);
    const key = cacheKeyOf(this.config.ai.baseUrl, task, model, prepared);
    const hit = await this.cached(scope.organizationId, key, prepared);
    if (hit !== undefined) {
      await this.budgets.recordCached(scope, task, model);
      return { status: 'DONE', data: hit, model, cached: true, costMicroUsd: 0 };
    }
    if (cacheOnly) {
      return skipped('LIMIT', 'The request allowance of this run is used up');
    }
    const estimated = this.ai.estimate(task, prepared);
    if (estimated > this.config.ai.maxInputTokens) {
      return skipped(
        'TOO_LARGE',
        `About ${estimated} input tokens; requests stay under ${this.config.ai.maxInputTokens}`,
      );
    }
    if (Date.now() < this.pausedUntil) {
      return {
        status: 'FAILED',
        kind: 'UNAVAILABLE',
        message: 'The AI provider isn’t answering; requests are paused for a moment',
      };
    }
    const price = this.priceOf(model);
    const callId = await this.budgets.reserve(
      scope,
      task,
      model,
      costMicroUsd(
        {
          inputTokens: estimated,
          cachedInputTokens: 0,
          outputTokens: prepared.maxOutputTokens ?? 0,
        },
        price,
      ),
    );
    if (callId === null) {
      return skipped('BUDGET', 'The AI budget of the workspace or the audit is used up');
    }
    try {
      const result = await this.ai.complete(task, prepared);
      this.outages = 0;
      const cost = costMicroUsd(result.usage, price);
      await this.budgets.settle(callId, {
        status: 'SUCCEEDED',
        usage: result.usage,
        costMicroUsd: cost,
      });
      await this.store(scope.organizationId, task, key, result.data);
      return { status: 'DONE', data: result.data, model, cached: false, costMicroUsd: cost };
    } catch (error) {
      const failure = error instanceof AiError ? error : null;
      await this.budgets.settle(callId, {
        status: 'FAILED',
        usage: failure?.usage ?? null,
        costMicroUsd: failure?.usage ? costMicroUsd(failure.usage, price) : 0,
        error: failure?.kind ?? 'UNEXPECTED',
      });
      if (!failure) {
        throw error;
      }
      this.noteFailure(failure);
      return { status: 'FAILED', kind: failure.kind, message: failure.message };
    }
  }

  /** Whether content of this class may be sent now, for callers that can ask with less. */
  async maySend(dataClass: AiDataClass, scope: AiScope): Promise<boolean> {
    return (await this.heldBack(dataClass, scope)) === null;
  }

  /** Why this content can't be sent yet, or null when it may. */
  private async heldBack(dataClass: AiDataClass, scope: AiScope): Promise<string | null> {
    if (dataClass === 'PUBLIC' || this.config.ai.privateDataAllowed) {
      return null;
    }
    const until = 'isn’t sent to the AI provider until its data-processing terms are confirmed';
    if (dataClass === 'PRIVATE') {
      return `Data only the store’s admin sees ${until}`;
    }
    // A saved storefront password says the store sits behind one; the same sign keeps its address
    // from Google's PageSpeed (P7-04).
    const project = scope.projectId
      ? await this.prisma.project.findFirst({
          where: { id: scope.projectId, organizationId: scope.organizationId },
          select: { storefrontPasswordEncrypted: true },
        })
      : null;
    return project && project.storefrontPasswordEncrypted === null
      ? null
      : `The store sits behind a password, so its content isn’t public and ${until}`;
  }

  /** Counts failures that asking again at once would only repeat, and pauses after a few. */
  private noteFailure(failure: AiError): void {
    if (!OUTAGE.has(failure.kind)) {
      // The provider answered; only this request didn't work out.
      this.outages = 0;
      return;
    }
    this.outages += 1;
    if (this.outages >= this.config.ai.outageFailures) {
      this.pausedUntil = Date.now() + this.config.ai.outagePauseMs;
      this.logger.warn(
        { kind: failure.kind, failures: this.outages, pauseMs: this.config.ai.outagePauseMs },
        'The AI provider keeps failing: requests pause, audits go on without AI',
      );
    }
  }

  private priceOf(model: string): AiPrice {
    const price = this.config.ai.prices[model];
    if (!price) {
      // Config loading refuses unpriced models; reaching this is a programming error.
      throw new Error(`No AI price configured for ${model}`);
    }
    return price;
  }

  /** A stored answer for the same request, still fresh and still matching the schema. */
  private async cached<T>(
    organizationId: string,
    cacheKey: string,
    request: AiTaskRequest<T>,
  ): Promise<T | undefined> {
    const row = await this.prisma.aiResult.findUnique({
      where: { organizationId_cacheKey: { organizationId, cacheKey } },
      select: { data: true, expiresAt: true },
    });
    if (!row || row.expiresAt <= new Date()) {
      return undefined;
    }
    const parsed = request.schema.safeParse(row.data);
    return parsed.success ? parsed.data : undefined;
  }

  private async store(organizationId: string, task: AiTask, cacheKey: string, data: unknown) {
    const values = {
      task,
      data: toJsonValue(data as object),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + this.config.ai.cacheDays * DAY_MS),
    };
    await this.prisma.aiResult.upsert({
      where: { organizationId_cacheKey: { organizationId, cacheKey } },
      create: { organizationId, cacheKey, ...values },
      update: values,
    });
  }
}

const skipped = <T>(reason: AiSkipReason, message: string): AiOutcome<T> => ({
  status: 'SKIPPED',
  reason,
  message,
});

/**
 * Same provider, task, model, schema, instructions and (redacted) content → same answer. The
 * provider's address keeps another provider's (or a mock's) answers under the same model name out.
 */
function cacheKeyOf(
  provider: string,
  task: AiTask,
  model: string,
  request: AiTaskRequest<unknown>,
): string {
  return sha256(
    JSON.stringify({
      provider,
      task,
      model,
      schemaName: request.schemaName,
      schema: responseSchemaOf(request.schema),
      instructions: request.instructions,
      input: request.input,
      images: (request.images ?? []).map((image) => sha256(image.data)),
      temperature: request.temperature ?? null,
    }),
  );
}
