import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { waitFor } from './test-app.js';

export interface SentryEvent {
  event_id: string;
  level: string;
  platform: string;
  environment: string;
  release?: string;
  tags: Record<string, string>;
  exception: {
    values: {
      type: string;
      value: string;
      stacktrace?: { frames: { function: string; filename: string; in_app: boolean }[] };
    }[];
  };
}

export interface MockSentry {
  /** A DSN whose reports arrive here. */
  dsn: string;
  events: SentryEvent[];
  /** Path and auth header of every request. */
  requests: { path: string; auth: string }[];
  /** Answer the next reports with this status (429 asks for a pause). */
  answerWith(status: number): void;
  next(count?: number): Promise<SentryEvent[]>;
  close(): Promise<void>;
}

/** Takes error reports as Sentry does: envelopes of one header, one item header and one event. */
export async function startMockSentry(): Promise<MockSentry> {
  const events: SentryEvent[] = [];
  const requests: MockSentry['requests'] = [];
  let status = 200;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({ path: req.url ?? '', auth: String(req.headers['x-sentry-auth']) });
      if (status === 200) {
        const [, , event] = Buffer.concat(chunks).toString('utf8').split('\n');
        events.push(JSON.parse(event ?? '{}') as SentryEvent);
      }
      res.writeHead(status, status === 429 ? { 'retry-after': '60' } : {}).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    dsn: `http://public-key@127.0.0.1:${port}/42`,
    events,
    requests,
    answerWith: (next) => {
      status = next;
    },
    next: (count = 1) => waitFor(async () => (events.length >= count ? events : undefined)),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
