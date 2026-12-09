import { Injectable } from '@nestjs/common';
import type { MenuItemPlan } from '@qa/browser';
import { SHOPIFY_SYNC_JOB_TYPE } from '@qa/core';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/** The handle of the menu Shopify themes show in the header by default. */
const MAIN_MENU = 'main-menu';

interface StoredItem {
  title: string;
  url: string | null;
  items: StoredItem[];
}

/** The stored menu tree (`StoreMenuItem[]` from the sync), read defensively. */
const storedItems: z.ZodType<StoredItem[]> = z.array(
  z.object({
    title: z.string(),
    url: z.string().nullable(),
    items: z.lazy(() => storedItems),
  }),
);

/** The menu tree flattened, each item with its depth; parents are kept but marked as such. */
export function flattenMenu(items: readonly StoredItem[], depth = 0): MenuItemPlan[] {
  return items.flatMap((item) => [
    ...(item.url
      ? [{ title: item.title, url: item.url, depth, leaf: item.items.length === 0 }]
      : []),
    ...flattenMenu(item.items, depth + 1),
  ]);
}

/**
 * The store's main menu for the navigation journeys (P9-04): with the store connected and synced
 * in this audit, the mobile menu must reach every item of it. Null otherwise; the journey then
 * goes by the desktop header's own menu.
 */
@Injectable()
export class MenuLoader {
  constructor(private readonly prisma: PrismaService) {}

  async load(testRunId: string, projectId: string): Promise<MenuItemPlan[] | null> {
    const sync = await this.prisma.testJob.findFirst({
      where: { testRunId, jobType: SHOPIFY_SYNC_JOB_TYPE },
      select: { status: true },
    });
    if (sync?.status !== 'COMPLETED') {
      return null;
    }
    const menu = await this.prisma.storeMenu.findFirst({
      where: { projectId, handle: MAIN_MENU },
      select: { items: true },
    });
    const parsed = storedItems.safeParse(menu?.items);
    return parsed.success ? flattenMenu(parsed.data) : null;
  }
}
