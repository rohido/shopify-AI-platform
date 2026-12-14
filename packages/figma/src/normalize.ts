import {
  DESIGN_TEXT_ALIGNS,
  DESIGN_TEXT_CASES,
  DESIGN_TEXT_DECORATIONS,
  type DesignBox,
  type DesignFrame,
  type DesignNode,
  type DesignNodeKind,
  type DesignShadow,
} from '@qa/core';
import type { FigmaColor, FigmaEffect, FigmaFile, FigmaNode, FigmaPaint } from './api.js';

/** What a design shows as a screen on a page (inside sections too). */
const SCREEN_TYPES = new Set(['FRAME', 'COMPONENT']);
/** Drawn shapes; everything else that paints itself is a container (frame, instance…). */
const SHAPE_TYPES = new Set([
  'RECTANGLE',
  'ELLIPSE',
  'VECTOR',
  'LINE',
  'STAR',
  'REGULAR_POLYGON',
  'BOOLEAN_OPERATION',
]);

type Rectangle = NonNullable<FigmaNode['absoluteBoundingBox']>;

/**
 * Every screen of a Figma file, normalized (D-056): top-level frames and components of each page,
 * those in sections included, with the visible layers that paint something. Boxes are relative to
 * the screen; hidden layers and pages are left out with everything in them.
 */
export function designFramesOf(file: FigmaFile): DesignFrame[] {
  const frames: DesignFrame[] = [];
  for (const page of file.document.children ?? []) {
    if (page.type === 'CANVAS' && page.visible !== false) {
      collectScreens(page.children ?? [], page.name, null, frames);
    }
  }
  return frames;
}

function collectScreens(
  nodes: readonly FigmaNode[],
  page: string,
  section: string | null,
  out: DesignFrame[],
): void {
  for (const node of nodes) {
    if (node.visible === false) {
      continue;
    }
    if (node.type === 'SECTION') {
      collectScreens(node.children ?? [], page, node.name, out);
    } else if (SCREEN_TYPES.has(node.type) && node.absoluteBoundingBox) {
      out.push(frameOf(node, node.absoluteBoundingBox, page, section));
    }
  }
}

function frameOf(
  node: FigmaNode,
  origin: Rectangle,
  page: string,
  section: string | null,
): DesignFrame {
  const nodes: DesignNode[] = [];
  for (const child of node.children ?? []) {
    collectLayers(child, origin, nodes);
  }
  return {
    id: node.id,
    name: node.name,
    page,
    section,
    width: round(origin.width),
    height: round(origin.height),
    background: solidFills(node.fills).at(-1) ?? null,
    nodes,
  };
}

/** Depth first, in paint order (bottom to top), like the design tool draws them. */
function collectLayers(node: FigmaNode, origin: Rectangle, out: DesignNode[]): void {
  if (node.visible === false) {
    return;
  }
  const kind = kindOf(node);
  if (kind && node.absoluteBoundingBox) {
    out.push(layerOf(node, kind, boxIn(node.absoluteBoundingBox, origin)));
  }
  for (const child of node.children ?? []) {
    collectLayers(child, origin, out);
  }
}

/** What the layer is, or null when it only holds others and paints nothing itself. */
function kindOf(node: FigmaNode): DesignNodeKind | null {
  if (node.type === 'TEXT') {
    return 'TEXT';
  }
  const fills = visible(node.fills);
  if (fills.some((paint) => paint.type === 'IMAGE')) {
    return 'IMAGE';
  }
  const paints = fills.length > 0 || stroke(node) !== null || shadowsOf(node.effects).length > 0;
  if (!paints) {
    return null;
  }
  return SHAPE_TYPES.has(node.type) ? 'SHAPE' : 'CONTAINER';
}

function layerOf(node: FigmaNode, kind: DesignNodeKind, box: DesignBox): DesignNode {
  return {
    id: node.id,
    name: node.name,
    kind,
    box,
    opacity: round(node.opacity ?? 1, 3),
    // A text's fill is the color of its letters: that is in its style.
    fills: kind === 'TEXT' ? [] : solidFills(node.fills),
    gradient: visible(node.fills).some((paint) => paint.type.startsWith('GRADIENT_')),
    stroke: stroke(node),
    radius: radiusOf(node),
    shadows: shadowsOf(node.effects),
    text: kind === 'TEXT' ? textOf(node) : null,
  };
}

function textOf(node: FigmaNode): DesignNode['text'] {
  const style = node.style ?? {};
  const fills = visible(node.fills);
  const solid = fills.every((paint) => paint.type === 'SOLID');
  return {
    characters: node.characters ?? '',
    style: {
      fontFamily: style.fontFamily ?? '',
      fontWeight: style.fontWeight ?? 400,
      fontSize: round(style.fontSize ?? 0),
      italic: style.italic ?? false,
      // "Auto" follows the font, like CSS `normal`.
      lineHeight:
        style.lineHeightUnit === 'INTRINSIC_%' || style.lineHeightPx === undefined
          ? null
          : round(style.lineHeightPx),
      letterSpacing: round(style.letterSpacing ?? 0),
      textCase: oneOf(DESIGN_TEXT_CASES, style.textCase, 'ORIGINAL'),
      decoration: oneOf(DESIGN_TEXT_DECORATIONS, style.textDecoration, 'NONE'),
      align: oneOf(DESIGN_TEXT_ALIGNS, style.textAlignHorizontal, 'LEFT'),
      color: solid ? (solidFills(fills).at(-1) ?? null) : null,
    },
    mixed: (node.characterStyleOverrides ?? []).some((override) => override !== 0),
  };
}

function boxIn(box: Rectangle, origin: Rectangle): DesignBox {
  return {
    x: round(box.x - origin.x),
    y: round(box.y - origin.y),
    width: round(box.width),
    height: round(box.height),
  };
}

function visible(paints: readonly FigmaPaint[] | undefined): FigmaPaint[] {
  return (paints ?? []).filter((paint) => paint.visible !== false && (paint.opacity ?? 1) > 0);
}

function solidFills(paints: readonly FigmaPaint[] | undefined): string[] {
  return visible(paints).flatMap((paint) =>
    paint.type === 'SOLID' && paint.color ? [hex(paint.color, paint.opacity ?? 1)] : [],
  );
}

function stroke(node: FigmaNode): DesignNode['stroke'] {
  const weight = node.strokeWeight ?? 0;
  const color = solidFills(node.strokes).at(-1);
  return color && weight > 0 ? { color, weight: round(weight) } : null;
}

function radiusOf(node: FigmaNode): DesignNode['radius'] {
  const corners = node.rectangleCornerRadii;
  if (corners?.length === 4 && corners.some((corner) => corner !== corners[0])) {
    const [topLeft = 0, topRight = 0, bottomRight = 0, bottomLeft = 0] = corners.map((corner) =>
      round(corner),
    );
    return [topLeft, topRight, bottomRight, bottomLeft];
  }
  const radius = node.cornerRadius ?? corners?.[0] ?? 0;
  return radius > 0 ? round(radius) : null;
}

function shadowsOf(effects: readonly FigmaEffect[] | undefined): DesignShadow[] {
  return (effects ?? []).flatMap((effect) =>
    effect.visible !== false &&
    (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') &&
    effect.color
      ? [
          {
            inset: effect.type === 'INNER_SHADOW',
            color: hex(effect.color),
            x: round(effect.offset?.x ?? 0),
            y: round(effect.offset?.y ?? 0),
            blur: round(effect.radius ?? 0),
            spread: round(effect.spread ?? 0),
          },
        ]
      : [],
  );
}

/** CSS hex: `#rrggbb`, with alpha (`#rrggbbaa`) when the paint isn't opaque. */
function hex(color: FigmaColor, paintOpacity = 1): string {
  const byte = (channel: number) =>
    Math.round(Math.min(1, Math.max(0, channel)) * 255)
      .toString(16)
      .padStart(2, '0');
  const alpha = color.a * paintOpacity;
  return `#${byte(color.r)}${byte(color.g)}${byte(color.b)}${alpha >= 0.995 ? '' : byte(alpha)}`;
}

function oneOf<T extends string>(values: readonly T[], value: string | undefined, fallback: T): T {
  return values.find((candidate) => candidate === value) ?? fallback;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
