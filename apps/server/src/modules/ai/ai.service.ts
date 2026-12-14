import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { type AiClient, AiError, type AiRequest, type AiResult, createAiClient } from '@qa/ai';
import type { AiTask } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';

/** An AI request as a task asks for it: the task decides the model. */
export type AiTaskRequest<T> = Omit<AiRequest<T>, 'model'>;

/**
 * The platform's one AI provider (D-026): an OpenAI-compatible API, a model per task from config,
 * structured answers checked against their schema, every request sized before it is sent. Without
 * `AI_API_KEY` it is disabled, and every AI feature skips itself (P12-04).
 */
@Injectable()
export class AiService implements OnModuleDestroy {
  private client: AiClient | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  get enabled(): boolean {
    return this.config.ai.apiKey !== null;
  }

  modelFor(task: AiTask): string {
    return this.config.ai.models[task];
  }

  /** One structured answer for `task`, from the task's model. */
  async complete<T>(task: AiTask, request: AiTaskRequest<T>): Promise<AiResult<T>> {
    return this.completeOn(this.modelFor(task), request);
  }

  /** One structured answer from a named model: the model eval compares them (P12-05). */
  async completeOn<T>(model: string, request: AiTaskRequest<T>): Promise<AiResult<T>> {
    return this.clientOrThrow().complete({ ...request, model });
  }

  /** Input tokens the request is estimated at, before deciding to send it (budgets, P12-02). */
  estimate(task: AiTask, request: AiTaskRequest<unknown>): number {
    return this.clientOrThrow().estimate({ ...request, model: this.modelFor(task) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.close();
  }

  private clientOrThrow(): AiClient {
    const { apiKey, baseUrl, maxInputTokens, timeoutMs, maxRetries, extraBody } = this.config.ai;
    if (apiKey === null) {
      throw new AiError('DISABLED', 'No AI provider is configured (AI_API_KEY is not set)');
    }
    this.client ??= createAiClient({
      baseUrl,
      apiKey,
      userAgent: this.config.crawlerUserAgent,
      maxInputTokens,
      timeoutMs,
      maxRetries,
      extraBody,
      network: this.network,
    });
    return this.client;
  }
}
