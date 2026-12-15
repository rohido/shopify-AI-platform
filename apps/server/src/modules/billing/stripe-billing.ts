import { createHash } from 'node:crypto';
import {
  BILLING_INTERVALS,
  type BillingInterval,
  type PriceDto,
  type SubscriptionStatus,
} from '@qa/core';
import Stripe from 'stripe';
import type { AppConfig } from '../../common/config/app-config.js';
import {
  type BillingProvider,
  BillingSignatureError,
  type CheckoutRequest,
  type ProviderSubscription,
} from './billing-provider.js';

type StripeConfig = NonNullable<AppConfig['billing']>['stripe'];

const PRICE_CACHE_MS = 10 * 60_000;

const STATUS: Record<string, SubscriptionStatus | null> = {
  trialing: 'TRIAL',
  active: 'ACTIVE',
  past_due: 'PAST_DUE',
  // Stripe gave up on the payment, or it was cancelled or paused: the plan isn't paid for.
  unpaid: 'ENDED',
  canceled: 'ENDED',
  incomplete_expired: 'ENDED',
  paused: 'ENDED',
  // The first payment is still open.
  incomplete: null,
};

const dateOf = (seconds: number | null | undefined): Date | null =>
  seconds ? new Date(seconds * 1000) : null;
const idOf = (value: string | { id: string }): string =>
  typeof value === 'string' ? value : value.id;

function priceOf(price: Stripe.Price | undefined): PriceDto | null {
  const interval = BILLING_INTERVALS.find((each) => each === price?.recurring?.interval);
  return price && interval && price.unit_amount !== null
    ? { interval, amount: price.unit_amount, currency: price.currency.toUpperCase() }
    : null;
}

/** Payments through Stripe (P13-02): its hosted checkout and customer portal, so no card data here. */
export class StripeBilling implements BillingProvider {
  private readonly stripe: Stripe;
  private cached: { at: number; prices: Promise<ReadonlyMap<string, PriceDto[]>> } | null = null;

  constructor(private readonly config: StripeConfig) {
    const { protocol, hostname, port } = new URL(config.apiUrl);
    this.stripe = new Stripe(config.secretKey, {
      host: hostname,
      protocol: protocol === 'http:' ? 'http' : 'https',
      ...(port ? { port } : {}),
      maxNetworkRetries: 2,
      timeout: 15_000,
      telemetry: false,
    });
  }

  prices(): Promise<ReadonlyMap<string, PriceDto[]>> {
    if (!this.cached || Date.now() - this.cached.at > PRICE_CACHE_MS) {
      const prices = this.readPrices();
      this.cached = { at: Date.now(), prices };
      // A failed read isn't kept.
      prices.catch(() => {
        this.cached = null;
      });
    }
    return this.cached.prices;
  }

  private async readPrices(): Promise<ReadonlyMap<string, PriceDto[]>> {
    const plans = Object.entries(this.config.prices).map(async ([planId, byInterval]) => {
      const offered = BILLING_INTERVALS.flatMap((interval) => byInterval[interval]?.[0] ?? []);
      const prices = await Promise.all(offered.map((id) => this.stripe.prices.retrieve(id)));
      return [planId, prices.flatMap((price) => priceOf(price) ?? [])] as const;
    });
    return new Map(await Promise.all(plans));
  }

  async createCustomer(customer: {
    organizationId: string;
    name: string;
    email: string;
  }): Promise<string> {
    const { id } = await this.stripe.customers.create(
      {
        name: customer.name,
        email: customer.email,
        metadata: { organizationId: customer.organizationId },
      },
      // Asked twice for the same, Stripe answers with the same customer.
      { idempotencyKey: createHash('sha256').update(JSON.stringify(customer)).digest('hex') },
    );
    return id;
  }

  async runningSubscription(customerId: string): Promise<string | null> {
    // Cancelled ones aren't listed.
    const { data } = await this.stripe.subscriptions.list({ customer: customerId });
    const running = data.find(({ status }) => (STATUS[status] ?? 'ENDED') !== 'ENDED');
    return running?.id ?? null;
  }

  async startCheckout(request: CheckoutRequest): Promise<string> {
    const price = this.config.prices[request.planId]?.[request.interval]?.[0];
    if (!price) {
      throw new Error(`No price for ${request.planId} by ${request.interval}`);
    }
    // Two open payment pages could both be paid: the workspace would have two subscriptions.
    const open = await this.stripe.checkout.sessions.list({
      customer: request.customerId,
      status: 'open',
    });
    await Promise.all(open.data.map(({ id }) => this.stripe.checkout.sessions.expire(id)));
    const { url } = await this.stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: request.customerId,
      client_reference_id: request.organizationId,
      line_items: [{ price, quantity: 1 }],
      success_url: request.returnUrl('{CHECKOUT_SESSION_ID}'),
      cancel_url: request.cancelUrl,
      allow_promotion_codes: true,
      // Companies need their name and tax number on the invoice.
      tax_id_collection: { enabled: true },
      customer_update: { name: 'auto', address: 'auto' },
      automatic_tax: { enabled: this.config.tax },
      subscription_data: {
        metadata: { organizationId: request.organizationId },
        ...(request.trialDays > 0 ? { trial_period_days: request.trialDays } : {}),
      },
    });
    if (!url) {
      throw new Error('Stripe opened no payment page');
    }
    return url;
  }

  async checkoutResult(checkoutId: string): Promise<ProviderSubscription | null> {
    const session = await this.stripe.checkout.sessions.retrieve(checkoutId);
    return session.status === 'complete' && session.subscription
      ? this.subscription(idOf(session.subscription))
      : null;
  }

  async subscription(id: string): Promise<ProviderSubscription> {
    const subscription = await this.stripe.subscriptions.retrieve(id);
    const [item] = subscription.items.data;
    const known = Object.hasOwn(STATUS, subscription.status);
    if (!known) {
      throw new Error(`Unknown subscription status ${subscription.status}`);
    }
    return {
      id: subscription.id,
      customerId: idOf(subscription.customer),
      organizationId: subscription.metadata.organizationId ?? null,
      status: STATUS[subscription.status] ?? null,
      planId: item ? this.planOf(item.price.id) : null,
      price: priceOf(item?.price),
      periodEnd: dateOf(item?.current_period_end),
      endsAt: subscription.cancel_at_period_end
        ? dateOf(item?.current_period_end)
        : dateOf(subscription.cancel_at),
    };
  }

  private planOf(priceId: string): string | null {
    const has = (byInterval: Partial<Record<BillingInterval, string[]>>) =>
      Object.values(byInterval).some((ids) => ids.includes(priceId));
    return (
      Object.entries(this.config.prices).find(([, byInterval]) => has(byInterval))?.[0] ?? null
    );
  }

  async manageUrl(request: {
    customerId: string;
    changePlanOf: string | null;
    returnUrl: string;
  }): Promise<string> {
    const { url } = await this.stripe.billingPortal.sessions.create({
      customer: request.customerId,
      return_url: request.returnUrl,
      ...(request.changePlanOf
        ? {
            flow_data: {
              type: 'subscription_update' as const,
              subscription_update: { subscription: request.changePlanOf },
            },
          }
        : {}),
    });
    return url;
  }

  async endAtPeriodEnd(subscriptionId: string): Promise<void> {
    await this.stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
  }

  async endNow(subscriptionId: string): Promise<void> {
    const { status } = await this.stripe.subscriptions.retrieve(subscriptionId);
    if (status !== 'canceled' && status !== 'incomplete_expired') {
      await this.stripe.subscriptions.cancel(subscriptionId);
    }
  }

  subscriptionOf(rawBody: Buffer, signature: string | undefined): string | null {
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(
        rawBody,
        signature ?? '',
        this.config.webhookSecret,
      );
    } catch {
      throw new BillingSignatureError();
    }
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        return event.data.object.subscription ? idOf(event.data.object.subscription) : null;
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed':
        return event.data.object.id;
      default:
        return null;
    }
  }
}
