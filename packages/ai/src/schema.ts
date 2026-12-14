import { z } from 'zod';

/** A JSON Schema document, as sent in `response_format`. */
export type JsonSchema = Record<string, unknown>;

/**
 * Keywords Model Studio's structured output rejects with a 400 (checked 2026-12-14). zod emits
 * some of them (`z.record` → `propertyNames`), so schemas are checked before any request.
 */
const REJECTED_KEYWORDS = new Set([
  'multipleOf',
  'uniqueItems',
  'contains',
  'minContains',
  'maxContains',
  'additionalItems',
  'patternProperties',
  'propertyNames',
]);

/** Keywords that only describe and steer nothing: dropped to keep the prompt short. */
const DROPPED_KEYWORDS = new Set(['$schema', 'default']);

function clean(node: unknown, path: string, rejected: string[]): unknown {
  if (Array.isArray(node)) {
    return node.map((item, index) => clean(item, `${path}/${index}`, rejected));
  }
  if (typeof node !== 'object' || node === null) {
    return node;
  }
  // Keys under `properties`/`$defs` are field and definition names, not keywords.
  const naming = path.endsWith('/properties') || path.endsWith('/$defs');
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (!naming && DROPPED_KEYWORDS.has(key)) {
      continue;
    }
    if (!naming && REJECTED_KEYWORDS.has(key)) {
      rejected.push(`${path || '#'}: ${key}`);
    }
    result[key] = clean(value, `${path}/${key}`, rejected);
  }
  return result;
}

/**
 * The JSON Schema of the answer a zod schema describes, in the form structured output accepts.
 * Throws when the schema uses a keyword the provider rejects: a programming error, found by the
 * use case's tests rather than by a failed request.
 */
export function responseSchemaOf(schema: z.ZodType): JsonSchema {
  const rejected: string[] = [];
  const json = clean(z.toJSONSchema(schema), '', rejected) as JsonSchema;
  if (rejected.length > 0) {
    throw new Error(`Structured output can't use these schema keywords: ${rejected.join(', ')}`);
  }
  return json;
}
