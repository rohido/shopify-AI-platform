import {
  createSafeFetcher,
  FetchBlockedError,
  type FetchResult,
  type SafeFetcherOptions,
} from '@qa/crawler';
import type { z } from 'zod';
import { chatCompletionResponse, errorDetails } from './api.js';
import { AiError, type AiErrorKind, type AiUsage } from './errors.js';
import { type JsonSchema, responseSchemaOf } from './schema.js';
import {
  estimateImageTokens,
  estimateTextTokens,
  type ImageTokenRule,
  MESSAGE_OVERHEAD_TOKENS,
  QWEN_IMAGE_TOKENS,
} from './tokens.js';

export interface AiImage {
  data: Buffer;
  mimeType: 'image/webp' | 'image/png' | 'image/jpeg';
  /** Size in pixels: the request's token estimate depends on it. */
  width: number;
  height: number;
}

export interface AiRequest<T> {
  model: string;
  /** Stable instructions first: providers cache a repeated prefix (D-026). */
  instructions: string;
  /** The content to analyse. */
  input: string;
  images?: readonly AiImage[];
  /** Shape of the answer: sent as JSON Schema and checked again on the way back. */
  schema: z.ZodType<T>;
  /** Names the answer for the provider (letters, digits, `_` and `-`). */
  schemaName: string;
  /** Cap on the answer's tokens; an answer cut off there is `INVALID_OUTPUT`. */
  maxOutputTokens?: number;
  temperature?: number;
}

export interface AiResult<T> {
  data: T;
  /** The model that answered, as the provider names it. */
  model: string;
  /** The provider's id of the call, for support requests. */
  requestId: string | null;
  usage: AiUsage;
  /** The estimate the request was checked against before sending. */
  estimatedInputTokens: number;
}

export interface AiClientOptions {
  /** An OpenAI-compatible API base, e.g. Model Studio's `…/compatible-mode/v1` (`AI_BASE_URL`). */
  baseUrl: string;
  apiKey: string;
  userAgent: string;
  /** A request estimated above this many input tokens is refused unsent (`AI_MAX_INPUT_TOKENS`). */
  maxInputTokens: number;
  /** Provider-specific fields sent with every request (Model Studio: `enable_thinking: false`). */
  extraBody?: Readonly<Record<string, unknown>>;
  /** Per attempt. */
  timeoutMs?: number;
  /** Retries of throttled or failed requests; an answer that came back invalid is never repeated. */
  maxRetries?: number;
  imageTokens?: ImageTokenRule;
  network?: Pick<SafeFetcherOptions, 'allowPrivateNetworks' | 'connectOverrides' | 'lookup'>;
  /** Test seam for the waits between retries. */
  sleep?: (ms: number) => Promise<void>;
}

/** One OpenAI-compatible provider for every AI task (D-026): structured answers, sized requests. */
export interface AiClient {
  complete<T>(request: AiRequest<T>): Promise<AiResult<T>>;
  /** Input tokens a request is estimated at, without sending it. */
  estimate(request: AiRequest<unknown>): number;
  close(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 2;
/** Structured answers are small; an error page or a runaway answer is cut off here. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Billing codes: waiting doesn't help (Model Studio error codes, checked 2026-12-14). */
const ACCOUNT_CODES = /arrearage|budgetlimitexceeded|billoverdue|out_of_service/i;
const REFUSED_CODES = /data_?inspection/i;
const TOO_LONG = /context_length|max_model_seq_len|range of input length/i;

/** What a refused request means, and whether trying again later can help. */
function classify(
  status: number,
  code: string | null,
  message: string | null,
): { kind: AiErrorKind; retry: boolean } {
  const codeText = code ?? '';
  if (status === 401) {
    return { kind: 'AUTH', retry: false };
  }
  if (ACCOUNT_CODES.test(codeText)) {
    return { kind: 'ACCOUNT', retry: false };
  }
  if (status === 403) {
    return { kind: 'AUTH', retry: false };
  }
  if (status === 429) {
    return { kind: 'RATE_LIMITED', retry: true };
  }
  if (status >= 500) {
    return { kind: 'UNAVAILABLE', retry: true };
  }
  if (REFUSED_CODES.test(codeText)) {
    return { kind: 'REFUSED', retry: false };
  }
  if (TOO_LONG.test(`${codeText} ${message ?? ''}`)) {
    return { kind: 'TOO_LARGE', retry: false };
  }
  return { kind: 'BAD_REQUEST', retry: false };
}

/** Seconds from a `Retry-After` header (not documented by Model Studio, honoured when sent). */
function retryAfterMs(response: FetchResult): number | null {
  const seconds = Number(response.headers['retry-after']);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

/** The answer's JSON, tolerating a Markdown code fence around it. */
function answerJson(content: string): unknown {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(content);
  return JSON.parse(fenced?.[1] ?? content);
}

export function createAiClient(options: AiClientOptions): AiClient {
  const fetcher = createSafeFetcher({
    userAgent: options.userAgent,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBodyBytes: MAX_RESPONSE_BYTES,
    // Retries are decided here: some 429s are billing problems that waiting doesn't fix.
    retries: 0,
    ...options.network,
  });
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const imageRule = options.imageTokens ?? QWEN_IMAGE_TOKENS;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const sleep = options.sleep ?? wait;

  /** Requests with images can't have their schema enforced (Model Studio falls back to JSON
   * mode), so the schema goes into the instructions and the answer is checked here as always. */
  function messagesOf(request: AiRequest<unknown>, schema: JsonSchema) {
    const images = request.images ?? [];
    const instructions =
      images.length === 0
        ? request.instructions
        : `${request.instructions}\n\nAnswer with one JSON object that matches this JSON Schema:\n${JSON.stringify(schema)}`;
    const user =
      images.length === 0
        ? request.input
        : [
            { type: 'text', text: request.input },
            ...images.map((image) => ({
              type: 'image_url',
              image_url: { url: `data:${image.mimeType};base64,${image.data.toString('base64')}` },
            })),
          ];
    return [
      { role: 'system', content: instructions },
      { role: 'user', content: user },
    ];
  }

  function estimateWith(request: AiRequest<unknown>, schema: JsonSchema): number {
    const images = request.images ?? [];
    return (
      2 * MESSAGE_OVERHEAD_TOKENS +
      estimateTextTokens(request.instructions) +
      estimateTextTokens(request.input) +
      estimateTextTokens(JSON.stringify(schema)) +
      images.reduce(
        (total, image) => total + estimateImageTokens(image.width, image.height, imageRule),
        0,
      )
    );
  }

  async function send(body: string): Promise<FetchResult> {
    for (let attempt = 0; ; attempt += 1) {
      let response: FetchResult;
      try {
        response = await fetcher.fetch(endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body,
          followRedirects: false,
        });
      } catch (error) {
        // A refused address (policy, not the network) won't change by waiting.
        if (!(error instanceof FetchBlockedError) && attempt < maxRetries) {
          await sleep(Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt));
          continue;
        }
        throw new AiError(
          'UNAVAILABLE',
          `The AI provider couldn't be reached: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (response.status === 200) {
        return response;
      }
      const { code, message } = errorDetails(response.body?.toString('utf8') ?? '');
      const { kind, retry } = classify(response.status, code, message);
      if (retry && attempt < maxRetries) {
        await sleep(
          Math.min(MAX_BACKOFF_MS, retryAfterMs(response) ?? BASE_BACKOFF_MS * 2 ** attempt),
        );
        continue;
      }
      throw new AiError(
        kind,
        `The AI provider answered ${response.status}${code ? ` ${code}` : ''}: ${message ?? 'no details'}`,
        response.status,
        code,
      );
    }
  }

  return {
    estimate(request) {
      return estimateWith(request, responseSchemaOf(request.schema));
    },

    async complete<T>(request: AiRequest<T>): Promise<AiResult<T>> {
      const schema = responseSchemaOf(request.schema);
      const estimated = estimateWith(request, schema);
      if (estimated > options.maxInputTokens) {
        throw new AiError(
          'TOO_LARGE',
          `The request is about ${estimated} input tokens; the limit is ${options.maxInputTokens}`,
        );
      }
      const withImages = (request.images ?? []).length > 0;
      const response = await send(
        JSON.stringify({
          ...options.extraBody,
          model: request.model,
          messages: messagesOf(request, schema),
          response_format: withImages
            ? { type: 'json_object' }
            : {
                type: 'json_schema',
                json_schema: { name: request.schemaName, strict: true, schema },
              },
          ...(request.maxOutputTokens === undefined
            ? {}
            : { max_completion_tokens: request.maxOutputTokens }),
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          stream: false,
        }),
      );
      let envelope: z.infer<typeof chatCompletionResponse>;
      try {
        envelope = chatCompletionResponse.parse(JSON.parse(response.body?.toString('utf8') ?? ''));
      } catch {
        throw new AiError('UNAVAILABLE', 'The AI provider sent an unexpected answer', 200);
      }
      const usage: AiUsage = {
        inputTokens: envelope.usage?.prompt_tokens ?? estimated,
        outputTokens: envelope.usage?.completion_tokens ?? 0,
        cachedInputTokens: envelope.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      };
      const invalid = (message: string) => new AiError('INVALID_OUTPUT', message, 200, null, usage);
      const choice = envelope.choices[0];
      if (!choice?.message.content) {
        throw invalid('The answer was empty');
      }
      if (choice.finish_reason === 'length') {
        throw invalid('The answer was cut off at the output limit');
      }
      let json: unknown;
      try {
        json = answerJson(choice.message.content);
      } catch {
        throw invalid('The answer wasn’t JSON');
      }
      const parsed = request.schema.safeParse(json);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw invalid(
          `The answer doesn’t match the schema${issue ? ` at ${issue.path.join('.') || 'the top'}: ${issue.message}` : ''}`,
        );
      }
      return {
        data: parsed.data,
        model: envelope.model ?? request.model,
        requestId: envelope.id ?? null,
        usage,
        estimatedInputTokens: estimated,
      };
    },

    close() {
      return fetcher.close();
    },
  };
}
