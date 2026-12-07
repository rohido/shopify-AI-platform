import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../src/common/prisma/prisma.service.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { VariantProductsLoader } from '../src/modules/browser-audit/variant-products.loader.js';

const ORIGIN = 'https://variants-store.com';
const ONLINE_STORE = [
  { channelId: 'gid://shopify/Publication/1', channelName: 'Online Store', isPublished: true },
];
const gid = (id: number) => `gid://shopify/ProductVariant/${id}`;

const variant = (id: number, price: string, quantity: number) => ({
  externalId: gid(id),
  title: `Variant ${id}`,
  price: new Prisma.Decimal(price),
  inventoryTracked: true,
  inventoryPolicy: 'DENY' as const,
  inventoryQuantity: quantity,
});

function loader(options: { synced: boolean; products: unknown[] }) {
  const prisma = {
    testJob: { findFirst: async () => ({ status: options.synced ? 'COMPLETED' : 'FAILED' }) },
    projectIntegration: { findUnique: async () => ({ shopInfo: { currencyCode: 'INR' } }) },
    product: { findMany: async () => options.products },
  };
  return new VariantProductsLoader(prisma as unknown as PrismaService);
}

describe('variant matrix products (P9-01)', () => {
  const products = [
    {
      handle: 'scarf',
      title: 'Scarf',
      publications: ONLINE_STORE,
      variants: [variant(1, '10', 1), variant(2, '12', 1)],
    },
    {
      handle: 'sneaker',
      title: 'Sneaker',
      publications: ONLINE_STORE,
      variants: [variant(81, '89', 5), variant(82, '89', 0), variant(83, '94.5', 5)],
    },
    // Not on the Online Store, or a single variant: nothing to pick.
    {
      handle: 'hidden',
      title: 'Hidden',
      publications: [],
      variants: [variant(3, '1', 1), variant(4, '1', 1)],
    },
    { handle: 'tee', title: 'Tee', publications: ONLINE_STORE, variants: [variant(5, '9', 1)] },
  ];

  it('puts sampled product pages first, then live products with the most variants, with admin truth', async () => {
    const plans = await loader({ synced: true, products }).load('run', 'project', ORIGIN, [
      `${ORIGIN}/collections/all/products/scarf`,
    ]);
    expect(plans.map((plan) => plan.url)).toEqual([
      `${ORIGIN}/collections/all/products/scarf`,
      `${ORIGIN}/products/sneaker`,
    ]);
    expect(plans[1]?.admin).toEqual({
      title: 'Sneaker',
      currency: 'INR',
      variants: [
        { id: 81, title: 'Variant 81', price: '89.00', available: true },
        { id: 82, title: 'Variant 82', price: '89.00', available: false },
        { id: 83, title: 'Variant 83', price: '94.50', available: true },
      ],
    });
  });

  it('falls back to the sampled pages without admin data when the store wasn’t synced', async () => {
    const plans = await loader({ synced: false, products }).load('run', 'project', ORIGIN, [
      `${ORIGIN}/products/tee`,
      `${ORIGIN}/pages/about`,
    ]);
    expect(plans).toEqual([{ url: `${ORIGIN}/products/tee`, admin: null }]);
  });
});
