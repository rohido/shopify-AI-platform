import type { AiUsage } from '@qa/ai';
import type { AiPrice } from '../../common/config/app-config.js';

/**
 * What a request costs in micro-dollars, rounded up: prices are US dollars per million tokens, so
 * a token at price p costs p micro-dollars. Cached input bills at its own lower price.
 */
export function costMicroUsd(usage: AiUsage, price: AiPrice): number {
  const fresh = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  return Math.ceil(
    fresh * price.input +
      usage.cachedInputTokens * price.cachedInput +
      usage.outputTokens * price.output,
  );
}

/** The first moment of the current calendar month (UTC): budgets are monthly. */
export function monthStartOf(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export const microUsdToUsd = (micro: number) => micro / 1_000_000;
