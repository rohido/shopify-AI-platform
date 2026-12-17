/**
 * A reference design, normalized (P10-01, D-056): what a design tool's frame says the store should
 * look like, independent of the tool. Boxes are CSS pixels relative to the frame's top-left
 * corner; colors are CSS hex (`#rrggbb`, or `#rrggbbaa` when not opaque).
 */

export interface DesignBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DESIGN_TEXT_CASES = [
  'ORIGINAL',
  'UPPER',
  'LOWER',
  'TITLE',
  'SMALL_CAPS',
  'SMALL_CAPS_FORCED',
] as const;
export type DesignTextCase = (typeof DESIGN_TEXT_CASES)[number];

export const DESIGN_TEXT_ALIGNS = ['LEFT', 'RIGHT', 'CENTER', 'JUSTIFIED'] as const;
export type DesignTextAlign = (typeof DESIGN_TEXT_ALIGNS)[number];

export const DESIGN_TEXT_DECORATIONS = ['NONE', 'UNDERLINE', 'STRIKETHROUGH'] as const;
export type DesignTextDecoration = (typeof DESIGN_TEXT_DECORATIONS)[number];

export interface DesignTextStyle {
  fontFamily: string;
  fontWeight: number;
  /** px */
  fontSize: number;
  italic: boolean;
  /** px; null when the line height follows the font (auto). */
  lineHeight: number | null;
  /** px */
  letterSpacing: number;
  textCase: DesignTextCase;
  decoration: DesignTextDecoration;
  align: DesignTextAlign;
  /** The text's color; null when it isn't one solid color (gradient, image). */
  color: string | null;
}

export interface DesignShadow {
  inset: boolean;
  color: string;
  x: number;
  y: number;
  blur: number;
  spread: number;
}

export const DESIGN_NODE_KINDS = ['TEXT', 'IMAGE', 'SHAPE', 'CONTAINER'] as const;
/**
 * TEXT: a text layer. IMAGE: a layer filled with a picture. SHAPE: a drawn shape (rectangle,
 * ellipse, vector). CONTAINER: a frame, group or component that paints something itself.
 */
export type DesignNodeKind = (typeof DESIGN_NODE_KINDS)[number];

/** One visible layer that paints something; layers that only group others are left out. */
export interface DesignNode {
  /** The design tool's id for the layer. */
  id: string;
  name: string;
  kind: DesignNodeKind;
  box: DesignBox;
  /** Below 1 when the layer, or a group it is in, is translucent. */
  opacity: number;
  /** Solid fills, bottom to top. */
  fills: string[];
  /** Painted with a gradient somewhere in its fills. */
  gradient: boolean;
  stroke: { color: string; weight: number } | null;
  /** One radius for all corners, or top-left, top-right, bottom-right, bottom-left. */
  radius: number | [number, number, number, number] | null;
  shadows: DesignShadow[];
  text: {
    characters: string;
    style: DesignTextStyle;
    /** Parts of the text are styled differently; `style` is the text's base style. */
    mixed: boolean;
  } | null;
}

/** A frame as stored: one screen of the design, e.g. the home page at phone width. */
export interface DesignFrame {
  id: string;
  name: string;
  page: string;
  /** The section the frame sits in on its page, if any (innermost). */
  section: string | null;
  width: number;
  height: number;
  /** The frame's own solid background, if it has one. */
  background: string | null;
  nodes: DesignNode[];
}
