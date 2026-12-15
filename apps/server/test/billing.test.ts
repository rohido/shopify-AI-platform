import type { INestApplicationContext } from '@nestjs/common';
import type { BillingDto, PlanUsageDto, RedirectDto } from '@qa/core';
import type { Job } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APP_CONFIG, type AppConfig } from '../src/common/config/app-config.js';
import { PlansService } from '../src/modules/plans/plans.service.js';
import {
  MAINTENANCE_JOB,
  MaintenanceHandler,
} from '../src/modules/retention/maintenance.handler.js';
import { type MockStripe, startMockStripe } from './helpers/mock-stripe.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
} from './helpers/test-app.js';
import { API, registerUser, type TestUser } from './helpers/users.js';

const WEBHOOK_SECRET = 'whsec_test';

describe('buying plans through Stripe (P13-02)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let stripe: MockStripe;
  let config: AppConfig;
  let owner: TestUser;

  beforeAll(async () => {
    stripe = await startMockStripe({
      webhookSecret: WEBHOOK_SECRET,
      prices: {
        starter_month: { amount: 1900 },
        pro_month: { amount: 4900 },
        pro_year: { amount: 49_000, interval: 'year' },
        pro_month_2025: { amount: 3900 },
        of_something_else: { amount: 100 },
      },
    });
    config = testConfig({
      DEFAULT_PLAN: 'FREE',
      STRIPE_SECRET_KEY: 'sk_test_key',
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      STRIPE_API_URL: stripe.apiUrl,
      STRIPE_PRICES: JSON.stringify({
        STARTER: { month: 'starter_month' },
        PRO: { month: ['pro_month', 'pro_month_2025'], year: 'pro_year' },
      }),
      BILLING_TRIAL_DAYS: '14',
    });
    t = await createTestApp([[APP_CONFIG, config]]);
    worker = await createTestWorker([[APP_CONFIG, config]]);
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
    await stripe.close();
  });
  beforeEach(async () => {
    await resetState(t);
    stripe.down(false);
    owner = await registerUser(t.http, 'Olive Owner');
  });

  const path = (rest = '', user = owner) => `${API}/organizations/${user.orgId}/billing${rest}`;
  const billing = async (user = owner) =>
    (await user.agent.get(path('', user)).expect(200)).body as BillingDto;
  const planName = async () =>
    (
      (await owner.agent.get(`${API}/organizations/${owner.orgId}/plan`).expect(200))
        .body as PlanUsageDto
    ).plan.name;
  const open = async (plan = 'PRO', interval = 'month') => {
    const { url } = (await owner.agent.post(path('/checkout')).send({ plan, interval }).expect(200))
      .body as RedirectDto;
    return new URL(url).pathname.replace('/pay/', '');
  };
  const confirm = async (checkoutId: string, user = owner) =>
    (await user.agent.post(path('/checkout/result', user)).send({ checkoutId }).expect(200))
      .body as BillingDto;
  const notify = (type: string, object: { id: string }) => {
    const { body, signature } = stripe.message(type, object);
    return owner.agent
      .post(`${API}/webhooks/stripe`)
      .set('content-type', 'application/json')
      .set('stripe-signature', signature)
      .send(body);
  };
  /** A workspace on Pro, by month, its trial over. */
  const subscribed = async () => {
    const subscription = stripe.pay(await open());
    subscription.status = 'active';
    await notify('checkout.session.completed', { id: 'x' }).expect(200);
    await notify('customer.subscription.created', subscription).expect(200);
    return subscription;
  };

  it('offers the configured plans at the provider’s prices', async () => {
    const { enabled, subscription, offers, trialDays } = await billing();
    expect({ enabled, subscription, trialDays }).toEqual({
      enabled: true,
      subscription: null,
      trialDays: 14,
    });
    expect(offers.map(({ plan, prices }) => [plan.id, plan.name, prices])).toEqual([
      ['STARTER', 'Starter', [{ interval: 'month', amount: 1900, currency: 'USD' }]],
      [
        'PRO',
        'Pro',
        [
          { interval: 'month', amount: 4900, currency: 'USD' },
          { interval: 'year', amount: 49_000, currency: 'USD' },
        ],
      ],
    ]);
    // Prices are read once, not for every visitor.
    const before = stripe.requests.length;
    await billing();
    expect(stripe.requests.length).toBe(before);
  });

  it('puts the workspace on the plan once it is paid, trial first', async () => {
    expect(await planName()).toBe('Free');
    const checkoutId = await open('PRO', 'year');
    const asked = stripe.sessions.get(checkoutId)?.asked;
    expect(asked).toMatchObject({
      mode: 'subscription',
      client_reference_id: owner.orgId,
      'line_items[0][price]': 'pro_year',
      'subscription_data[trial_period_days]': '14',
      success_url: 'http://localhost:3000/settings/plan?checkout={CHECKOUT_SESSION_ID}',
    });
    expect(stripe.customers.at(-1)).toMatchObject({ email: owner.email });

    // Back without paying: nothing changes.
    expect((await confirm(checkoutId)).subscription).toBeNull();
    expect(await planName()).toBe('Free');

    stripe.pay(checkoutId);
    const { subscription, trialDays } = await confirm(checkoutId);
    expect(subscription).toMatchObject({
      planName: 'Pro',
      status: 'TRIAL',
      price: { interval: 'year', amount: 49_000, currency: 'USD' },
      endsAt: null,
    });
    const days = (Date.parse(subscription?.periodEnd ?? '') - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(14);
    expect(trialDays).toBe(0);
    expect(await planName()).toBe('Pro');

    await owner.agent
      .post(path('/checkout'))
      .send({ plan: 'STARTER', interval: 'month' })
      .expect(409);
  });

  it('keeps one payment page open per workspace, for one customer', async () => {
    const customers = stripe.customers.length;
    const [first, second] = [await open('STARTER'), await open('PRO')];
    expect(stripe.sessions.get(first)?.status).toBe('expired');
    expect(stripe.sessions.get(second)?.status).toBe('open');
    expect(stripe.customers.length).toBe(customers + 1);
    for (const body of [
      { plan: 'AGENCY', interval: 'month' },
      { plan: 'STARTER', interval: 'year' },
      { plan: 'nonsense', interval: 'month' },
    ]) {
      await owner.agent.post(path('/checkout')).send(body).expect(400);
    }
  });

  it('sells no second subscription when nobody said the first one was paid', async () => {
    // Paid, then the tab was closed, and Stripe's message hasn't come yet.
    stripe.pay(await open('STARTER'));
    expect(await planName()).toBe('Free');
    await owner.agent.post(path('/checkout')).send({ plan: 'PRO', interval: 'month' }).expect(409);
    expect(await planName()).toBe('Starter');
  });

  it('follows the subscription, whatever order the messages come in', async () => {
    const subscription = await subscribed();
    expect((await billing()).subscription).toMatchObject({ status: 'ACTIVE', planName: 'Pro' });

    // Moved to Starter on Stripe's own page.
    const [item] = subscription.items.data;
    const starter = stripe.prices.get('starter_month');
    if (!item || !starter) {
      throw new Error('mock incomplete');
    }
    item.price = starter;
    await notify('customer.subscription.updated', subscription).expect(200);
    expect(await planName()).toBe('Starter');

    // A payment fails: the plan stays while Stripe tries again.
    subscription.status = 'past_due';
    await notify('customer.subscription.updated', subscription).expect(200);
    expect((await billing()).subscription?.status).toBe('PAST_DUE');
    expect(await planName()).toBe('Starter');

    // Cancelled; a late message about it being updated changes nothing back.
    subscription.status = 'canceled';
    await notify('customer.subscription.deleted', subscription).expect(200);
    await notify('customer.subscription.updated', subscription).expect(200);
    const ended = await billing();
    expect(ended.subscription).toMatchObject({ status: 'ENDED', planName: 'Starter' });
    expect(ended.trialDays).toBe(0);
    expect(await planName()).toBe('Free');

    // The next one belongs to the same customer and has no second trial.
    const customers = stripe.customers.length;
    const again = await open();
    expect(stripe.customers.length).toBe(customers);
    expect(stripe.sessions.get(again)?.asked).not.toHaveProperty(
      'subscription_data[trial_period_days]',
    );
    stripe.pay(again);
    await confirm(again);
    expect(await planName()).toBe('Pro');
    // The old subscription's end arrives once more: it says nothing about the new one.
    await notify('customer.subscription.deleted', subscription).expect(200);
    expect(await planName()).toBe('Pro');
  });

  it('keeps plans of customers on an older price, and on one nobody configured', async () => {
    const subscription = await subscribed();
    const [item] = subscription.items.data;
    for (const id of ['pro_month_2025', 'of_something_else']) {
      const price = stripe.prices.get(id);
      if (!item || !price) {
        throw new Error('mock incomplete');
      }
      item.price = price;
      await notify('customer.subscription.updated', subscription).expect(200);
      expect(await planName(), id).toBe('Pro');
    }
  });

  it('leaves a plan the operator set by hand alone', async () => {
    const subscription = await subscribed();
    await t.app.get(PlansService).assign(owner.orgId, 'AGENCY');
    await notify('customer.subscription.updated', subscription).expect(200);
    expect(await planName()).toBe('Agency');
    subscription.status = 'canceled';
    await notify('customer.subscription.deleted', subscription).expect(200);
    expect(await planName()).toBe('Agency');
  });

  it('takes no message that isn’t Stripe’s, and ignores subscriptions of others', async () => {
    const subscription = stripe.pay(await open());
    const { body } = stripe.message('customer.subscription.created', subscription);
    const send = (signature: string | null) => {
      const request = owner.agent
        .post(`${API}/webhooks/stripe`)
        .set('content-type', 'application/json');
      return (signature ? request.set('stripe-signature', signature) : request).send(body);
    };
    await send(null).expect(401);
    await send('t=1,v1=abc').expect(401);
    expect(await planName()).toBe('Free');

    // Another deployment on the same account, and a paid page of somebody else.
    subscription.metadata.organizationId = crypto.randomUUID();
    await notify('customer.subscription.created', subscription).expect(200);
    subscription.metadata.organizationId = owner.orgId;
    const other = await registerUser(t.http, 'Oscar Other');
    const [checkoutId] = [...stripe.sessions].find(
      ([, session]) => session.subscription === subscription.id,
    ) ?? [''];
    expect((await confirm(checkoutId, other)).subscription).toBeNull();
    expect(await planName()).toBe('Free');
    expect(await t.prisma.organization.count({ where: { plan: { not: null } } })).toBe(0);
  });

  it('shows everyone the subscription, and lets only owners touch it', async () => {
    const subscription = await subscribed();
    const admin = await registerUser(t.http, 'Ada Admin');
    await t.prisma.organizationMember.create({
      data: { organizationId: owner.orgId, userId: admin.me.user.id, role: 'ADMIN' },
    });
    await admin.agent.get(path()).expect(200);
    await admin.agent.post(path('/checkout')).send({ plan: 'PRO', interval: 'month' }).expect(403);
    await admin.agent.post(path('/manage')).expect(403);
    const outsider = await registerUser(t.http, 'Outsider');
    await outsider.agent.get(path()).expect(403);

    const page = async (which: string) =>
      ((await owner.agent.post(path(which)).expect(200)).body as RedirectDto).url;
    expect(await page('/manage')).toBe(
      `${stripe.apiUrl}/portal/${subscription.customer}?flow=home`,
    );
    expect(await page('/change-plan')).toContain('flow=subscription_update');
    await outsider.agent.post(path('/manage', outsider)).expect(404);
  });

  it('shows the subscription also while Stripe can’t be reached', async () => {
    // An API that has just started: it hasn't read the prices yet.
    const started = await createTestApp([[APP_CONFIG, config]]);
    try {
      stripe.down(true);
      const user = await registerUser(started.http, 'Una Unlucky');
      await t.prisma.subscription.create({
        data: {
          organizationId: user.orgId,
          provider: 'STRIPE',
          customerId: 'cus_x',
          subscriptionId: 'sub_x',
          status: 'ACTIVE',
          planId: 'PRO',
        },
      });
      expect(await billing(user)).toMatchObject({
        enabled: true,
        offers: [],
        subscription: { planName: 'Pro', status: 'ACTIVE', price: null },
      });
      stripe.down(false);
      expect((await billing(user)).offers).toHaveLength(2);
    } finally {
      await started.close();
    }
  }, 30_000);

  it('stops charging for a deleted workspace, and erases none it can’t stop charging for', async () => {
    const subscription = await subscribed();
    const name = owner.me.organizations[0]?.name;
    await owner.agent.delete(`${API}/organizations/${owner.orgId}`).send({ name }).expect(204);
    expect(subscription).toMatchObject({ status: 'active', cancel_at_period_end: true });

    await t.prisma.organization.update({
      where: { id: owner.orgId },
      data: { deletedAt: new Date(Date.now() - 31 * 86_400_000) },
    });
    const maintain = () => worker.get(MaintenanceHandler).handle({ name: MAINTENANCE_JOB } as Job);
    stripe.down(true);
    await expect(maintain()).rejects.toThrow('Maintenance failed for: workspaces');
    expect(await t.prisma.organization.count({ where: { id: owner.orgId } })).toBe(1);
    stripe.down(false);
    await maintain();
    expect(subscription.status).toBe('canceled');
    expect(await t.prisma.organization.count({ where: { id: owner.orgId } })).toBe(0);
  }, 30_000);

  it('has nothing to sell without Stripe', async () => {
    const plain = await createTestApp();
    try {
      const user = await registerUser(plain.http, 'Pat Plain');
      expect(await billing(user)).toEqual({
        enabled: false,
        subscription: null,
        offers: [],
        trialDays: 0,
      });
    } finally {
      await plain.close();
    }
  });
});
