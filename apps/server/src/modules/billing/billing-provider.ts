import type { BillingInterval, PriceDto, SubscriptionStatus } from '@qa/core';

/** A subscription as the provider holds it now, in our words. */
export interface ProviderSubscription {
  id: string;
  customerId: string;
  /** The workspace it was bought for. */
  organizationId: string | null;
  /** Null while its first payment isn't through: nothing was bought yet. */
  status: SubscriptionStatus | null;
  /** The plan of the price it runs on; null when no configured plan has that price. */
  planId: string | null;
  price: PriceDto | null;
  periodEnd: Date | null;
  endsAt: Date | null;
}

export interface CheckoutRequest {
  organizationId: string;
  customerId: string;
  planId: string;
  interval: BillingInterval;
  trialDays: number;
  /** Where the browser returns; the provider adds the checkout's id to the first. */
  returnUrl: (checkoutId: string) => string;
  cancelUrl: string;
}

/**
 * Who takes the money (D-079). Stripe today; Shopify's own pricing is the second one, if the platform
 * is ever listed in its App Store. Everything about a subscription is read from the provider when
 * needed, never believed from a message.
 */
export interface BillingProvider {
  /** Current prices by plan id. */
  prices(): Promise<ReadonlyMap<string, PriceDto[]>>;
  createCustomer(customer: {
    organizationId: string;
    name: string;
    email: string;
  }): Promise<string>;
  /** The customer's subscription that runs now, if there is one. */
  runningSubscription(customerId: string): Promise<string | null>;
  /** Opens a payment page; pages opened earlier for this customer stop working. */
  startCheckout(request: CheckoutRequest): Promise<string>;
  /** What a finished checkout bought, or null while it isn't finished. */
  checkoutResult(checkoutId: string): Promise<ProviderSubscription | null>;
  subscription(id: string): Promise<ProviderSubscription>;
  /** The provider's page to change the plan, or for invoices, payment method and cancelling. */
  manageUrl(request: {
    customerId: string;
    changePlanOf: string | null;
    returnUrl: string;
  }): Promise<string>;
  endAtPeriodEnd(subscriptionId: string): Promise<void>;
  endNow(subscriptionId: string): Promise<void>;
  /** The subscription a signed message is about; null for messages about something else. */
  subscriptionOf(rawBody: Buffer, signature: string | undefined): string | null;
}

export const BILLING_PROVIDER = Symbol('BILLING_PROVIDER');

/** A message that isn't the provider's, or was changed on the way. */
export class BillingSignatureError extends Error {
  constructor() {
    super('The signature doesn’t match');
    this.name = 'BillingSignatureError';
  }
}
