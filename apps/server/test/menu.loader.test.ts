import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../src/common/prisma/prisma.service.js';
import { MenuLoader } from '../src/modules/browser-audit/menu.loader.js';

function loader(options: { synced: boolean; items: unknown }) {
  const prisma = {
    testJob: { findFirst: async () => ({ status: options.synced ? 'COMPLETED' : 'FAILED' }) },
    storeMenu: {
      findFirst: async ({ where }: { where: { handle: string } }) =>
        where.handle === 'main-menu' && options.items !== undefined
          ? { items: options.items }
          : null,
    },
  };
  return new MenuLoader(prisma as unknown as PrismaService);
}

const item = (title: string, url: string | null, items: unknown[] = []) => ({
  externalId: `gid://shopify/MenuItem/${title}`,
  title,
  kind: 'HTTP',
  url,
  resourceExternalId: null,
  items,
});

describe('main menu for the navigation journeys (P9-04)', () => {
  it('flattens the synced main menu with depths, keeping parents marked as such', async () => {
    const menu = await loader({
      synced: true,
      items: [
        item('Home', '/'),
        item('Shop', '/collections/all', [
          item('Shirts', '/collections/shirts'),
          item('Sale', null, [item('Last pieces', '/collections/last-pieces')]),
        ]),
      ],
    }).load('run', 'project');
    expect(menu).toEqual([
      { title: 'Home', url: '/', depth: 0, leaf: true },
      { title: 'Shop', url: '/collections/all', depth: 0, leaf: false },
      { title: 'Shirts', url: '/collections/shirts', depth: 1, leaf: true },
      { title: 'Last pieces', url: '/collections/last-pieces', depth: 2, leaf: true },
    ]);
  });

  it('gives nothing without a sync in this audit, a main menu, or readable data', async () => {
    expect(await loader({ synced: false, items: [item('Home', '/')] }).load('run', 'p')).toBeNull();
    expect(await loader({ synced: true, items: undefined }).load('run', 'p')).toBeNull();
    expect(await loader({ synced: true, items: { broken: true } }).load('run', 'p')).toBeNull();
  });
});
