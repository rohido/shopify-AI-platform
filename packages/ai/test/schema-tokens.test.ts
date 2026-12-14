import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  estimateImageTokens,
  estimateTextTokens,
  QWEN_IMAGE_TOKENS,
  responseSchemaOf,
} from '../src/index.js';
import { exampleOf } from '../src/testing/mock-ai.js';

describe('response schemas', () => {
  it('drops what only describes, keeps what constrains', () => {
    const schema = responseSchemaOf(
      z.object({
        title: z.string().max(70),
        tone: z.enum(['plain', 'formal']),
        note: z.string().nullable(),
        weight: z.number().default(1),
      }),
    );
    expect(schema).toEqual({
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: 70 },
        tone: { type: 'string', enum: ['plain', 'formal'] },
        note: { type: ['string', 'null'] },
        weight: { type: 'number' },
      },
      required: ['title', 'tone', 'note', 'weight'],
      additionalProperties: false,
    });
  });

  it('refuses keywords the provider rejects, but not fields that share their names', () => {
    expect(() => responseSchemaOf(z.record(z.string(), z.number()))).toThrow('propertyNames');
    expect(() => responseSchemaOf(z.object({ n: z.number().multipleOf(5) }))).toThrow('multipleOf');
    expect(responseSchemaOf(z.object({ contains: z.string(), default: z.string() }))).toMatchObject(
      { required: ['contains', 'default'] },
    );
    // A field named like a keyword map still has its own schema checked and cleaned.
    expect(() =>
      responseSchemaOf(z.object({ properties: z.record(z.string(), z.string()) })),
    ).toThrow('#/properties/properties: propertyNames');
    expect(
      responseSchemaOf(z.object({ properties: z.object({ size: z.number().default(1) }) })),
    ).toMatchObject({
      properties: { properties: { properties: { size: { type: 'number' } } } },
    });
    expect(
      JSON.stringify(
        responseSchemaOf(z.object({ properties: z.object({ size: z.number().default(1) }) })),
      ),
    ).not.toContain('default');
  });

  it('builds the smallest valid answer for the mock', () => {
    const schema = z.object({
      label: z.enum(['ok', 'bad']),
      score: z.number().min(1),
      notes: z.array(z.string().min(2)).min(1),
      extra: z.string().optional(),
      flag: z.boolean(),
    });
    const example = exampleOf(responseSchemaOf(schema));
    expect(example).toEqual({ label: 'ok', score: 1, notes: ['xx'], flag: false });
    expect(schema.safeParse(example).success).toBe(true);
  });
});

describe('token estimates', () => {
  it('counts text at 3 UTF-8 bytes a token, rounding up', () => {
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens('abc')).toBe(1);
    expect(estimateTextTokens('a'.repeat(300))).toBe(100);
    // 4 characters of 3 bytes each.
    expect(estimateTextTokens('商品说明')).toBe(4);
  });

  it.each([
    // 32 × 32 patches of 32 px, plus the start and end markers.
    [1024, 1024, 1026],
    // Scaled down into 2,621,440 pixels: 50 × 50 patches.
    [4000, 4000, 2502],
    // Scaled up to at least 65,536 pixels: 8 × 8 patches.
    [100, 100, 66],
    // A wide strip keeps its shape: 40 × 6 patches (rounded to whole patches).
    [1280, 200, 242],
  ])('counts a %i × %i image as %i tokens', (width, height, tokens) => {
    expect(estimateImageTokens(width, height, QWEN_IMAGE_TOKENS)).toBe(tokens);
  });
});
