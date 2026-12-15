import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import Stripe from 'stripe';

interface MockSubscription {
  id: string;
  object: 'subscription';
  customer: string;
  status: string;
  metadata: Record<string, string>;
  cancel_at: number | null;
  cancel_at_period_end: boolean;
  items: { data: { id: string; price: MockPrice; current_period_end: number }[] };
}

interface MockPrice {
  id: string;
  object: 'price';
  currency: string;
  unit_amount: number;
  recurring: { interval: 'month' | 'year' };
}

interface MockSession {
  id: string;
  object: 'checkout.session';
  status: 'open' | 'complete' | 'expired';
  customer: string;
  client_reference_id: string;
  subscription: string | null;
  url: string;
  /** What the request asked for, as sent (form fields). */
  asked: Record<string, string>;
}

export interface MockStripe {
  /** `STRIPE_API_URL` of a deployment that uses it. */
  apiUrl: string;
  prices: Map<string, MockPrice>;
  customers: { id: string; email: string; name: string }[];
  sessions: Map<string, MockSession>;
  subscriptions: Map<string, MockSubscription>;
  /** Every request: method and path. */
  requests: string[];
  /** The payment page was paid: its subscription, running for a month. */
  pay(sessionId: string, status?: string): MockSubscription;
  /** A signed message about a subscription, as Stripe posts it to the webhook. */
  message(type: string, object: { id: string }): { body: string; signature: string };
  /** Answer everything with an error, as when Stripe is down. */
  down(on: boolean): void;
  close(): Promise<void>;
}

const MONTH_SECONDS = 30 * 24 * 60 * 60;

/** The part of Stripe's API the billing module uses, with state, and its hosted payment page. */
export async function startMockStripe({
  prices,
  webhookSecret,
  port = 0,
}: {
  prices: Record<string, { amount: number; currency?: string; interval?: 'month' | 'year' }>;
  webhookSecret: string;
  port?: number;
}): Promise<MockStripe> {
  let sequence = 0;
  const next = (prefix: string) => {
    sequence += 1;
    return `${prefix}_${sequence}`;
  };
  let isDown = false;
  const requests: string[] = [];
  const customers: MockStripe['customers'] = [];
  const sessions: MockStripe['sessions'] = new Map();
  const subscriptions: MockStripe['subscriptions'] = new Map();
  const priceList: MockStripe['prices'] = new Map(
    Object.entries(prices).map(([id, { amount, currency = 'usd', interval = 'month' }]) => [
      id,
      { id, object: 'price', currency, unit_amount: amount, recurring: { interval } },
    ]),
  );
  const { webhooks } = new Stripe('sk_test_mock');

  const pay: MockStripe['pay'] = (sessionId, status = 'active') => {
    const session = sessions.get(sessionId);
    const price = priceList.get(session?.asked['line_items[0][price]'] ?? '');
    if (session?.status !== 'open' || !price) {
      throw new Error(`No open payment page ${sessionId}`);
    }
    const trial = session.asked['subscription_data[trial_period_days]'];
    const subscription: MockSubscription = {
      id: next('sub'),
      object: 'subscription',
      customer: session.customer,
      status: trial ? 'trialing' : status,
      metadata: {
        organizationId: session.asked['subscription_data[metadata][organizationId]'] ?? '',
      },
      cancel_at: null,
      cancel_at_period_end: false,
      items: {
        data: [
          {
            id: next('si'),
            price,
            current_period_end:
              Math.floor(Date.now() / 1000) + (trial ? Number(trial) * 86_400 : MONTH_SECONDS),
          },
        ],
      },
    };
    subscriptions.set(subscription.id, subscription);
    session.status = 'complete';
    session.subscription = subscription.id;
    return subscription;
  };

  const json = (res: ServerResponse, status: number, body: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const missing = (res: ServerResponse) =>
    json(res, 404, { error: { type: 'invalid_request_error', message: 'No such object' } });

  function handle(req: IncomingMessage, res: ServerResponse, body: string): void {
    const url = new URL(req.url ?? '/', origin());
    const form = Object.fromEntries(new URLSearchParams(body));
    requests.push(`${req.method} ${url.pathname}`);
    // The hosted payment page, for trying the flow by hand.
    const page = /^\/pay\/(\w+)$/.exec(url.pathname)?.[1];
    if (page) {
      const session = sessions.get(page);
      if (req.method === 'POST' && session) {
        pay(page);
        const back = (session.asked.success_url ?? '').replace('{CHECKOUT_SESSION_ID}', page);
        res.writeHead(303, { location: back }).end();
        return;
      }
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(`<h1>Mock payment page</h1><form method="post"><button>Pay</button></form>`);
      return;
    }
    if (isDown) {
      json(res, 500, { error: { type: 'api_error', message: 'Down' } });
      return;
    }
    const [, , resource = '', id = '', action = ''] = url.pathname.split('/');
    const route = `${req.method} ${resource}`;
    if (route === 'GET prices') {
      const price = priceList.get(id);
      price ? json(res, 200, price) : missing(res);
    } else if (route === 'POST customers') {
      const customer = { id: next('cus'), email: form.email ?? '', name: form.name ?? '' };
      customers.push(customer);
      json(res, 200, { ...customer, object: 'customer' });
    } else if (resource === 'checkout') {
      checkout(req, res, url, form);
    } else if (route === 'POST billing_portal') {
      const flow = form['flow_data[type]'] ?? 'home';
      json(res, 200, { id: next('bps'), url: `${origin()}/portal/${form.customer}?flow=${flow}` });
    } else if (route === 'GET subscriptions' && !id) {
      const data = [...subscriptions.values()].filter(
        ({ customer, status }) =>
          customer === url.searchParams.get('customer') && status !== 'canceled',
      );
      json(res, 200, { object: 'list', data, has_more: false, url: url.pathname });
    } else if (resource === 'subscriptions') {
      const subscription = subscriptions.get(id);
      if (!subscription) {
        missing(res);
        return;
      }
      if (req.method === 'POST' && action === '') {
        subscription.cancel_at_period_end = form.cancel_at_period_end === 'true';
      } else if (req.method === 'DELETE') {
        subscription.status = 'canceled';
      }
      json(res, 200, subscription);
    } else {
      missing(res);
    }
  }

  function checkout(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    form: Record<string, string>,
  ): void {
    const [, , , , id, action] = url.pathname.split('/');
    if (!id && req.method === 'POST') {
      const sessionId = next('cs');
      const session: MockSession = {
        id: sessionId,
        object: 'checkout.session',
        status: 'open',
        customer: form.customer ?? '',
        client_reference_id: form.client_reference_id ?? '',
        subscription: null,
        url: `${origin()}/pay/${sessionId}`,
        asked: form,
      };
      sessions.set(sessionId, session);
      json(res, 200, session);
      return;
    }
    if (!id) {
      const data = [...sessions.values()].filter(
        (session) =>
          session.customer === url.searchParams.get('customer') &&
          session.status === url.searchParams.get('status'),
      );
      json(res, 200, { object: 'list', data, has_more: false, url: url.pathname });
      return;
    }
    const session = sessions.get(id);
    if (!session) {
      missing(res);
      return;
    }
    if (action === 'expire') {
      session.status = 'expired';
    }
    json(res, 200, session);
  }

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => handle(req, res, Buffer.concat(chunks).toString('utf8')));
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  function origin(): string {
    return `http://127.0.0.1:${address.port}`;
  }

  return {
    apiUrl: origin(),
    prices: priceList,
    customers,
    sessions,
    subscriptions,
    requests,
    pay,
    message: (type, object) => {
      const body = JSON.stringify({
        id: next('evt'),
        object: 'event',
        type,
        data: { object },
      });
      return {
        body,
        signature: webhooks.generateTestHeaderString({ payload: body, secret: webhookSecret }),
      };
    },
    down: (on) => {
      isDown = on;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
