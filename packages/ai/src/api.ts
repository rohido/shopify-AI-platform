import { z } from 'zod';

/** The fields of an OpenAI-compatible chat completion we read (Model Studio, checked 2026-12-14). */
export const chatCompletionResponse = z.object({
  id: z.string().nullish(),
  model: z.string().nullish(),
  choices: z.array(
    z.object({
      /** `stop`, or `length` when the answer hit the output limit. */
      finish_reason: z.string().nullish(),
      message: z.object({ content: z.string().nullish() }),
    }),
  ),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative(),
      completion_tokens: z.number().int().nonnegative(),
      prompt_tokens_details: z
        .object({ cached_tokens: z.number().int().nonnegative().nullish() })
        .nullish(),
    })
    .nullish(),
});

/** An error answer's code and message: `{error: {code, message}}` or `{code, message}`. */
export function errorDetails(text: string): { code: string | null; message: string | null } {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { code: null, message: text.trim().slice(0, 300) || null };
  }
  const read = (value: unknown) => {
    if (typeof value !== 'object' || value === null) {
      return { code: null, message: null };
    }
    const { code, message } = value as { code?: unknown; message?: unknown };
    return {
      code: typeof code === 'string' ? code : null,
      message: typeof message === 'string' ? message : null,
    };
  };
  const nested = read((body as { error?: unknown } | null)?.error);
  return nested.code !== null || nested.message !== null ? nested : read(body);
}
