import { createServer, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for an OpenAI-compatible chat completions API (Model Studio's), for tests and the
 * local demo: it checks the API key, records every request, and answers from a queue of replies —
 * or, when the queue is empty, with the smallest answer the request's JSON Schema allows.
 */

const LOOPBACK = '127.0.0.1';
/** Where the API lives under the origin, like Model Studio's `/compatible-mode/v1`. */
const BASE_PATH = '/compatible-mode/v1';

export interface MockAiRequest {
  body: Record<string, unknown>;
  headers: IncomingHttpHeaders;
}

export interface MockAiReply {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  /** Answers only after this long, like a model still writing. */
  delayMs?: number;
}

export type MockAiHandler = (request: MockAiRequest) => MockAiReply;

export interface MockAiOptions {
  /** The one API key it accepts. */
  apiKey: string;
  /** Host in `baseUrl` (`http://<publicHost>`); its own address by default. */
  publicHost?: string;
  /** 0 or unset picks a free port. */
  port?: number;
}

export interface MockAi {
  /** The API base to configure (`AI_BASE_URL`). */
  baseUrl: string;
  address: string;
  port: number;
  /** Every chat completion request so far, in order. */
  requests(): MockAiRequest[];
  /** Replies for the next requests, in order; a handler builds its reply from the request. */
  queue(...replies: (MockAiReply | MockAiHandler)[]): void;
  close(): Promise<void>;
}

/** A successful answer whose content is `answer` (JSON-encoded unless already a string). */
export function completion(
  answer: unknown,
  usage: { input?: number; output?: number; cached?: number } = {},
  finishReason = 'stop',
): MockAiReply {
  return {
    status: 200,
    body: {
      id: `chatcmpl-mock-${Math.random().toString(36).slice(2, 10)}`,
      object: 'chat.completion',
      model: 'mock-model',
      choices: [
        {
          index: 0,
          finish_reason: finishReason,
          message: {
            role: 'assistant',
            content: typeof answer === 'string' ? answer : JSON.stringify(answer),
          },
        },
      ],
      usage: {
        prompt_tokens: usage.input ?? 100,
        completion_tokens: usage.output ?? 20,
        total_tokens: (usage.input ?? 100) + (usage.output ?? 20),
        prompt_tokens_details: { cached_tokens: usage.cached ?? 0 },
      },
    },
  };
}

/** An error answer in the OpenAI-compatible shape. */
export function apiError(
  status: number,
  code: string,
  message: string,
  headers?: Record<string, string>,
): MockAiReply {
  return {
    status,
    body: { error: { code, message, type: code } },
    ...(headers ? { headers } : {}),
  };
}

/** The smallest value a JSON Schema accepts: enough for a demo answer that validates. */
export function exampleOf(schema: unknown): unknown {
  if (typeof schema !== 'object' || schema === null) {
    return null;
  }
  const node = schema as Record<string, unknown>;
  if (Array.isArray(node.enum)) {
    return node.enum[0];
  }
  if ('const' in node) {
    return node.const;
  }
  const options = node.anyOf ?? node.oneOf;
  if (Array.isArray(options)) {
    return exampleOf(options[0]);
  }
  const type = Array.isArray(node.type) ? node.type[0] : node.type;
  switch (type) {
    case 'object': {
      const properties = (node.properties ?? {}) as Record<string, unknown>;
      const required = new Set(Array.isArray(node.required) ? node.required : []);
      return Object.fromEntries(
        Object.entries(properties)
          .filter(([name]) => required.has(name))
          .map(([name, property]) => [name, exampleOf(property)]),
      );
    }
    case 'array': {
      const count = typeof node.minItems === 'number' ? node.minItems : 0;
      return Array.from({ length: count }, () => exampleOf(node.items));
    }
    case 'string':
      return 'x'.repeat(typeof node.minLength === 'number' ? node.minLength : 0);
    case 'integer':
    case 'number':
      return typeof node.minimum === 'number' ? node.minimum : 0;
    case 'boolean':
      return false;
    default:
      return null;
  }
}

/** The default reply: the smallest answer the request's schema allows. */
function defaultReply(request: MockAiRequest): MockAiReply {
  const format = request.body.response_format as { json_schema?: { schema?: unknown } } | undefined;
  return completion(exampleOf(format?.json_schema?.schema ?? { type: 'object' }));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function startMockAi(options: MockAiOptions): Promise<MockAi> {
  const recorded: MockAiRequest[] = [];
  const pending: (MockAiReply | MockAiHandler)[] = [];

  const server = createServer((req, res) => {
    const send = (reply: MockAiReply) => {
      res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
      res.end(JSON.stringify(reply.body));
    };
    const path = (req.url ?? '/').split('?')[0];
    if (req.method !== 'POST' || path !== `${BASE_PATH}/chat/completions`) {
      return send(apiError(404, 'not_found', 'Unknown path'));
    }
    void readBody(req).then((text) => {
      if (req.headers.authorization !== `Bearer ${options.apiKey}`) {
        return send(apiError(401, 'invalid_api_key', 'Incorrect API key provided.'));
      }
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return send(apiError(400, 'invalid_request_error', 'The body is not JSON'));
      }
      const request = { body, headers: req.headers };
      recorded.push(request);
      const next = pending.shift() ?? defaultReply;
      const reply = typeof next === 'function' ? next(request) : next;
      setTimeout(() => send(reply), reply.delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, LOOPBACK, resolve));
  const { port } = server.address() as AddressInfo;
  const host = options.publicHost ?? `${LOOPBACK}:${port}`;

  return {
    baseUrl: `http://${host}${BASE_PATH}`,
    address: LOOPBACK,
    port,
    requests: () => [...recorded],
    queue: (...replies) => {
      pending.push(...replies);
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
