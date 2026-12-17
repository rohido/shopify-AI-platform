import { z } from 'zod';
import type { PageType } from './enums.js';
import type { AuditConfiguration } from './schemas.js';

/**
 * Kinds of pages an audit visits, in the order a shopper meets them: each can have a reference
 * design per screen size (P10-02).
 */
export const DESIGNED_PAGE_TYPES = [
  'HOME',
  'COLLECTION',
  'PRODUCT',
  'CART',
  'COLLECTION_LIST',
  'SEARCH',
  'PAGE',
  'BLOG',
  'ARTICLE',
  'POLICY',
] as const satisfies readonly PageType[];
export type DesignedPageType = (typeof DESIGNED_PAGE_TYPES)[number];

export interface NamedViewport {
  name: string;
  width: number;
  height: number;
}

/** An audit's screen sizes with the names its screenshots and design references go by. */
export const namedViewports = ({
  viewports,
}: Pick<AuditConfiguration, 'viewports'>): NamedViewport[] =>
  viewports.map(({ name, width, height }, index) => ({
    name: name ?? `viewport-${index + 1}`,
    width,
    height,
  }));

/** A frame this much wider or narrower than a screen was drawn for another one. */
export const MAX_DESIGN_WIDTH_RATIO = 1.5;

/**
 * The screen a page is looked at on when a frame shows how it should look: as wide as the frame. Layouts
 * follow the width of the window, so a design drawn 1920 px wide says little about one of 1440 px.
 */
export const screenOfDesign = <Screen extends { width: number }>(
  screen: Screen,
  frame: { width: number },
): Screen =>
  Math.max(frame.width / screen.width, screen.width / frame.width) <= MAX_DESIGN_WIDTH_RATIO
    ? { ...screen, width: Math.round(frame.width) }
    : screen;

/** How one kind of page should look at one screen size. */
export interface DesignReferenceDto {
  id: string;
  pageType: DesignedPageType;
  viewport: string;
  /** A frame of a design file, or a picture somebody uploaded. */
  source: { kind: 'FRAME'; frameId: string } | { kind: 'SCREENSHOT' };
  /** The frame's or the file's name. */
  name: string;
  width: number;
  height: number;
  /** False until a frame's render has arrived from the design tool. */
  hasImage: boolean;
  /** The page of this kind that is compared; null: the first one an audit visits. */
  pageUrl: string | null;
}

/** A frame that looks meant for a kind of page at a screen size, by its name and width. */
export interface DesignSuggestionDto {
  pageType: DesignedPageType;
  viewport: string;
  frameId: string;
}

export const designedPageTypeSchema = z.enum(DESIGNED_PAGE_TYPES);
export const viewportNameSchema = z.string().trim().min(1).max(30);

/** The frame a kind of page is compared with. */
export const setDesignFrameSchema = z.object({ frameId: z.uuid() });
export type SetDesignFrameInput = z.infer<typeof setDesignFrameSchema>;

/** The page of a kind to compare: a product the design shows, for example. */
export const setDesignPageSchema = z.object({
  pageUrl: z.url({ protocol: /^https?$/, message: 'Enter the address of a page' }).nullable(),
});
export type SetDesignPageInput = z.infer<typeof setDesignPageSchema>;

export const designScreenshotQuerySchema = z.object({
  /** The file's name, to recognize it by. */
  name: z.string().trim().min(1).max(200).default('Screenshot'),
});
export type DesignScreenshotQuery = z.infer<typeof designScreenshotQuerySchema>;

/** Picture formats a reference can be uploaded in. */
export const DESIGN_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
