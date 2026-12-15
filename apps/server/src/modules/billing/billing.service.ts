import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type {
  BillingDto,
  CheckoutInput,
  PriceDto,
  RedirectDto,
  SubscriptionDto,
  SubscriptionStatus,
} from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import type { OrgContext } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { withLock } from '../../common/redis/lock.js';
import { RedisService } from '../../common/redis/redis.module.js';
import { PlansService } from '../plans/plans.service.js';
import {
  BILLING_PROVIDER,
  type BillingProvider,
  type ProviderSubscription,
} from './billing-provider.js';

/** The page of the app people come back to. */
const PLAN_PAGE = '/settings/plan';

const RUNNING: ReadonlySet<SubscriptionStatus> = new Set(['TRIAL', 'ACTIVE', 'PAST_DUE']);

/**
 * Buying, changing and ending a workspace's plan (P13-02, D-079). The provider's subscription is the
 * truth: whatever happens there is read from it again and then laid over the workspace's plan.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(BILLING_PROVIDER) private readonly provider: BillingProvider | null,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly plans: PlansService,
  ) {}

  async overview(organizationId: string): Promise<BillingDto> {
    const row = await this.prisma.subscription.findUnique({ where: { organizationId } });
    const subscription: SubscriptionDto | null = row?.status
      ? {
          planName: this.plans.byId(row.planId).name,
          status: row.status,
          price: this.priceOf(row),
          periodEnd: row.periodEnd?.toISOString() ?? null,
          endsAt: row.endsAt?.toISOString() ?? null,
        }
      : null;
    if (!this.provider) {
      return { enabled: false, subscription, offers: [], trialDays: 0 };
    }
    const prices = await this.provider.prices().catch((error: unknown) => {
      // The page still shows the plan and its use; only buying has to wait.
      this.logger.error({ err: error }, 'Prices could not be read');
      return new Map<string, PriceDto[]>();
    });
    return {
      enabled: true,
      subscription,
      offers: [...prices].flatMap(([planId, offered]) =>
        offered.length > 0 ? [{ plan: this.plans.byId(planId), prices: offered }] : [],
      ),
      trialDays: row?.status ? 0 : (this.config.billing?.trialDays ?? 0),
    };
  }

  private priceOf(row: {
    interval: string | null;
    amount: number | null;
    currency: string | null;
  }): PriceDto | null {
    const interval = row.interval === 'month' || row.interval === 'year' ? row.interval : null;
    return interval && row.amount !== null && row.currency
      ? { interval, amount: row.amount, currency: row.currency }
      : null;
  }

  /** The provider's payment page for a plan. */
  async checkout(org: OrgContext, userId: string, input: CheckoutInput): Promise<RedirectDto> {
    const provider = this.selling();
    const { organizationId } = org;
    const offered = (await provider.prices()).get(input.plan) ?? [];
    if (!offered.some(({ interval }) => interval === input.interval)) {
      const message = 'This plan can’t be bought';
      throw AppError.validation([{ path: 'plan', message }], message);
    }
    // One at a time, or two payment pages stay open and both can be paid.
    return withLock(this.redis.client, `qa:billing:checkout:${organizationId}`, async () => {
      const row = await this.prisma.subscription.findUnique({ where: { organizationId } });
      // The provider is asked: what was paid a moment ago may not have reached us yet.
      const running = row ? await provider.runningSubscription(row.customerId) : null;
      if (running) {
        await this.refresh(running);
        throw AppError.conflict('CONFLICT', 'This workspace has a plan already: change it instead');
      }
      const customerId =
        row?.customerId ?? (await this.newCustomer(provider, organizationId, userId));
      const url = await provider.startCheckout({
        organizationId,
        customerId,
        planId: input.plan,
        interval: input.interval,
        trialDays: row?.status ? 0 : (this.config.billing?.trialDays ?? 0),
        returnUrl: (checkoutId) => `${this.config.webOrigin}${PLAN_PAGE}?checkout=${checkoutId}`,
        cancelUrl: `${this.config.webOrigin}${PLAN_PAGE}`,
      });
      return { url };
    });
  }

  private async newCustomer(
    provider: BillingProvider,
    organizationId: string,
    userId: string,
  ): Promise<string> {
    const [workspace, owner] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { name: true },
      }),
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } }),
    ]);
    const customerId = await provider.createCustomer({
      organizationId,
      name: workspace.name,
      email: owner.email,
    });
    await this.prisma.subscription.upsert({
      where: { organizationId },
      create: { organizationId, provider: 'STRIPE', customerId },
      update: {},
    });
    return customerId;
  }

  /** The browser came back from the payment: don't make it wait for the provider's message. */
  async confirm(org: OrgContext, checkoutId: string): Promise<BillingDto> {
    const subscription = await this.selling()
      .checkoutResult(checkoutId)
      .catch((error: unknown) => {
        // The provider's message brings it later.
        this.logger.warn({ err: error }, 'A finished checkout could not be read');
        return null;
      });
    if (subscription?.organizationId === org.organizationId) {
      await this.refresh(subscription.id);
    }
    return this.overview(org.organizationId);
  }

  /** The provider's page for invoices, payment method and cancelling, or to change the plan. */
  async manage(org: OrgContext, changePlan: boolean): Promise<RedirectDto> {
    const provider = this.selling();
    const row = await this.prisma.subscription.findUnique({
      where: { organizationId: org.organizationId },
    });
    if (!row?.subscriptionId) {
      throw AppError.notFound('Subscription');
    }
    const running = row.status !== null && RUNNING.has(row.status);
    return {
      url: await provider.manageUrl({
        customerId: row.customerId,
        changePlanOf: changePlan && running ? row.subscriptionId : null,
        returnUrl: `${this.config.webOrigin}${PLAN_PAGE}`,
      }),
    };
  }

  /** A message of the provider. Throws when it isn't signed by it, or couldn't be dealt with. */
  async notified(rawBody: Buffer, signature: string | undefined): Promise<void> {
    const subscriptionId = this.selling().subscriptionOf(rawBody, signature);
    if (subscriptionId) {
      await this.refresh(subscriptionId);
    }
  }

  /**
   * Reads the subscription as it is now and applies it. One at a time per subscription: messages
   * come in any order, and an older reading must not be written over a newer one.
   */
  private async refresh(subscriptionId: string): Promise<void> {
    await withLock(this.redis.client, `qa:billing:${subscriptionId}`, async () =>
      this.apply(await this.selling().subscription(subscriptionId)),
    );
  }

  private async apply(subscription: ProviderSubscription): Promise<void> {
    const { organizationId, status } = subscription;
    if (!organizationId || status === null) {
      return;
    }
    const row = await this.prisma.subscription.findUnique({ where: { organizationId } });
    if (!row || row.customerId !== subscription.customerId) {
      // Another deployment's workspace on the same account, or one that was erased.
      this.logger.warn({ subscriptionId: subscription.id }, 'A subscription of no workspace here');
      return;
    }
    const replaced = row.subscriptionId !== null && row.subscriptionId !== subscription.id;
    if (replaced && status === 'ENDED') {
      // The end of an earlier subscription says nothing about the present one.
      return;
    }
    if (status !== 'ENDED' && subscription.planId === null) {
      // A price nobody configured: keep the plan they have rather than take away what they pay for.
      this.logger.error(
        { subscriptionId: subscription.id, organizationId },
        'A subscription runs on a price that belongs to no plan (STRIPE_PRICES)',
      );
    }
    const planId = subscription.planId ?? row.planId;
    await this.prisma.subscription.update({
      where: { organizationId },
      data: {
        subscriptionId: subscription.id,
        status,
        planId,
        interval: subscription.price?.interval ?? null,
        amount: subscription.price?.amount ?? null,
        currency: subscription.price?.currency ?? null,
        periodEnd: subscription.periodEnd,
        endsAt: subscription.endsAt,
      },
    });
    const wasRunning = !replaced && row.status !== null && RUNNING.has(row.status);
    if (status === 'ENDED') {
      await this.leavePlan(organizationId, planId);
    } else if (planId !== null && (!wasRunning || planId !== row.planId)) {
      // Only when it changed: a plan the operator set by hand outlives the next renewal.
      await this.plans.assign(organizationId, planId);
    }
  }

  /** Back to the deployment's default plan, unless the operator has put the workspace on another. */
  private async leavePlan(organizationId: string, planId: string | null): Promise<void> {
    const { plan } = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { plan: true },
    });
    if (plan !== null && plan === planId) {
      await this.plans.assign(organizationId, null);
    }
  }

  /**
   * The workspace was deleted: nothing more is charged after the paid period. If the provider can't
   * be reached now, erasing the workspace ends the subscription for good.
   */
  async workspaceDeleted(organizationId: string): Promise<void> {
    const id = await this.runningSubscription(organizationId);
    if (id && this.provider) {
      await this.provider
        .endAtPeriodEnd(id)
        .catch((error: unknown) =>
          this.logger.error(
            { err: error, organizationId },
            'The subscription could not be ended yet',
          ),
        );
    }
  }

  /** Before a workspace is erased: throws when its subscription can't be ended, so it stays. */
  async workspaceErased(organizationId: string): Promise<void> {
    const id = await this.runningSubscription(organizationId);
    if (id) {
      await this.selling().endNow(id);
    }
  }

  private async runningSubscription(organizationId: string): Promise<string | null> {
    const row = await this.prisma.subscription.findUnique({
      where: { organizationId },
      select: { subscriptionId: true, status: true },
    });
    return row?.status && RUNNING.has(row.status) ? row.subscriptionId : null;
  }

  private selling(): BillingProvider {
    if (!this.provider) {
      throw new AppError(
        HttpStatus.CONFLICT,
        'CONFLICT',
        'Plans aren’t sold here. Ask whoever runs the platform.',
      );
    }
    return this.provider;
  }
}
