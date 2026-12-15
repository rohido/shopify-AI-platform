import { z } from 'zod';
import { type Plan, planIdSchema } from './plans.js';

/** How often a plan is paid for. */
export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

/**
 * What a subscription means for its workspace, whatever the payment provider calls it. PAST_DUE: a
 * payment failed and is being tried again; the plan stays meanwhile.
 */
export const SUBSCRIPTION_STATUSES = ['TRIAL', 'ACTIVE', 'PAST_DUE', 'ENDED'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface PriceDto {
  interval: BillingInterval;
  /** In the currency's smallest unit, as the provider charges it. */
  amount: number;
  /** ISO code, upper case. */
  currency: string;
}

/** A plan that can be bought, with what it covers. Prices come from the payment provider. */
export interface PlanOfferDto {
  plan: Plan & { id: string };
  prices: PriceDto[];
}

export interface SubscriptionDto {
  planName: string;
  status: SubscriptionStatus;
  price: PriceDto | null;
  /** End of what is paid (or of the trial): the next payment, unless it ends then. */
  periodEnd: string | null;
  /** Set when it was cancelled and runs out. */
  endsAt: string | null;
}

/** Buying a plan in the app (P13-02). */
export interface BillingDto {
  /** False on a deployment that doesn't sell plans: there is nothing to show. */
  enabled: boolean;
  /** The workspace's subscription, also one that ended; null when it never had one. */
  subscription: SubscriptionDto | null;
  offers: PlanOfferDto[];
  /** Days a first subscription is free; 0 without a trial or once it was used. */
  trialDays: number;
}

export const checkoutSchema = z.object({
  plan: planIdSchema,
  interval: z.enum(BILLING_INTERVALS),
});
export type CheckoutInput = z.infer<typeof checkoutSchema>;

/** What the provider's page hands back after the payment. */
export const checkoutResultSchema = z.object({ checkoutId: z.string().min(1).max(200) });
export type CheckoutResultInput = z.infer<typeof checkoutResultSchema>;

/** Where to send the browser: the provider's own page, so no card data ever reaches us. */
export interface RedirectDto {
  url: string;
}
