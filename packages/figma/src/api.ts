import { z } from 'zod';

/**
 * The parts of Figma's REST API responses this platform reads (developers.figma.com/docs/rest-api),
 * checked on arrival. Fields we don't use are dropped.
 */

/** The header a personal access token travels in. */
export const TOKEN_HEADER = 'x-figma-token';

const color = z.object({
  r: z.number(),
  g: z.number(),
  b: z.number(),
  a: z.number().default(1),
});
export type FigmaColor = z.infer<typeof color>;

const paint = z.object({
  type: z.string(),
  visible: z.boolean().optional(),
  opacity: z.number().optional(),
  color: color.optional(),
});
export type FigmaPaint = z.infer<typeof paint>;

const effect = z.object({
  type: z.string(),
  visible: z.boolean().optional(),
  color: color.optional(),
  offset: z.object({ x: z.number(), y: z.number() }).optional(),
  radius: z.number().optional(),
  spread: z.number().optional(),
});
export type FigmaEffect = z.infer<typeof effect>;

const rectangle = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

const typeStyle = z.object({
  fontFamily: z.string().optional(),
  fontWeight: z.number().optional(),
  fontSize: z.number().optional(),
  italic: z.boolean().optional(),
  textCase: z.string().optional(),
  textDecoration: z.string().optional(),
  textAlignHorizontal: z.string().optional(),
  letterSpacing: z.number().optional(),
  lineHeightPx: z.number().optional(),
  lineHeightUnit: z.string().optional(),
  fills: z.array(paint).optional(),
});
export type FigmaTypeStyle = z.infer<typeof typeStyle>;

const node = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  visible: z.boolean().optional(),
  absoluteBoundingBox: rectangle.nullish(),
  /** Cuts off what its layers have outside of it. */
  clipsContent: z.boolean().optional(),
  /** Isn't drawn itself: the layers in front of it show only where it is. */
  isMask: z.boolean().optional(),
  fills: z.array(paint).optional(),
  strokes: z.array(paint).optional(),
  strokeWeight: z.number().optional(),
  /** Only there when the sides differ. */
  individualStrokeWeights: z
    .object({ top: z.number(), right: z.number(), bottom: z.number(), left: z.number() })
    .optional(),
  cornerRadius: z.number().optional(),
  rectangleCornerRadii: z.array(z.number()).optional(),
  effects: z.array(effect).optional(),
  opacity: z.number().optional(),
  characters: z.string().optional(),
  style: typeStyle.optional(),
  characterStyleOverrides: z.array(z.number()).optional(),
  get children() {
    return z.array(node).optional();
  },
});
export type FigmaNode = z.infer<typeof node>;

export const meResponse = z.object({
  id: z.string(),
  handle: z.string(),
});

export const fileMetaResponse = z.object({
  file: z.object({
    name: z.string(),
    version: z.string(),
    last_touched_at: z.string().nullish(),
    editorType: z.string().nullish(),
  }),
});
export type FigmaFileMeta = z.infer<typeof fileMetaResponse>['file'];

export const fileResponse = z.object({
  name: z.string(),
  version: z.string(),
  lastModified: z.string().nullish(),
  editorType: z.string().nullish(),
  document: node,
});
export type FigmaFile = z.infer<typeof fileResponse>;

export const imagesResponse = z.object({
  err: z.string().nullish(),
  images: z.record(z.string(), z.string().nullable()),
});
