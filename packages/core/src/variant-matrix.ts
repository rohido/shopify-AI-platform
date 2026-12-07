import { z } from 'zod';

/**
 * The variant matrix of a UX audit (P9-01): per product and variant, what the platform serves
 * (the reference), what the page showed after the variant was picked, and the verdict for price,
 * link, stock state and photo. Stored as JSON with the `variant.matrix` UX result.
 */

export const variantCheckSchema = z.enum(['PASS', 'FAIL', 'NA']);
export type VariantCheckDto = z.infer<typeof variantCheckSchema>;

export const variantMatrixSchema = z.object({
  rows: z.array(
    z.object({
      productUrl: z.string(),
      product: z.string(),
      variantId: z.number(),
      variant: z.string(),
      admin: z
        .object({ price: z.string(), currency: z.string(), available: z.boolean() })
        .nullable(),
      expected: z.object({
        price: z.string(),
        currency: z.string().nullable(),
        available: z.boolean(),
        image: z.string().nullable(),
      }),
      shown: z
        .object({
          price: z.string().nullable(),
          url: z.string(),
          addToCart: z.enum(['ENABLED', 'DISABLED']),
          image: z.string().nullable(),
        })
        .nullable(),
      checks: z.object({
        price: variantCheckSchema,
        url: variantCheckSchema,
        availability: variantCheckSchema,
        image: variantCheckSchema,
      }),
      note: z.string().nullable(),
    }),
  ),
  deepLinks: z.array(
    z.object({
      productUrl: z.string(),
      variantId: z.number(),
      variant: z.string(),
      preselected: z.boolean(),
      price: variantCheckSchema,
    }),
  ),
  skipped: z.array(z.object({ productUrl: z.string(), reason: z.string() })),
});
export type VariantMatrixDto = z.infer<typeof variantMatrixSchema>;
