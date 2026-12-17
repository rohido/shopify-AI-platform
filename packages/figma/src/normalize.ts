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

/** What the groups and frames around a layer leave to see of it. */
interface Surroundings {
  opacity: number;
  /** Cut off what lies outside of them, the innermost last: the screen, frames and masks. */
  clips: readonly Rectangle[];
}

/**
 * Every screen of a Figma file, normalized (D-056): top-level frames and components of each page,
 * those in sections included, with the visible layers that paint something. Boxes are relative to
 * the screen; hidden layers and pages are left out with everything in them, and so is what a frame
 * or a mask cuts off.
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
  collectInside(node, origin, { opacity: 1, clips: [origin] }, nodes);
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
function collectLayers(
  node: FigmaNode,
  origin: Rectangle,
  around: Surroundings,
  out: DesignNode[],
): void {
  const opacity = round(around.opacity * (node.opacity ?? 1), 3);
  if (node.visible === false || opacity === 0) {
    return;
  }
  const bounds = node.absoluteBoundingBox;
  if (bounds && isSeen(bounds, around.clips)) {
    const kind = kindOf(node);
    if (kind) {
      const size = kind === 'IMAGE' ? around.clips.reduceRight(cropped, bounds) : bounds;
      out.push(layerOf(node, kind, boxIn(size, origin), opacity));
    }
    out.push(...linesOf(node, bounds, origin, opacity));
  }
  // The shapes a boolean layer is made of aren't drawn: it is.
  if (node.type !== 'BOOLEAN_OPERATION') {
    const clips = node.clipsContent && bounds ? [...around.clips, bounds] : around.clips;
    collectInside(node, origin, { opacity, clips }, out);
  }
}

function collectInside(
  node: FigmaNode,
  origin: Rectangle,
  around: Surroundings,
  out: DesignNode[],
): void {
  let inside = around;
  for (const child of node.children ?? []) {
    if (child.isMask && child.visible !== false && child.absoluteBoundingBox) {
      inside = { ...around, clips: [...around.clips, child.absoluteBoundingBox] };
    } else {
      collectLayers(child, origin, inside, out);
    }
  }
}

const rightOf = ({ x, width }: Rectangle) => x + width;
const bottomOf = ({ y, height }: Rectangle) => y + height;

function isSeen(bounds: Rectangle, clips: readonly Rectangle[]): boolean {
  const left = Math.max(bounds.x, ...clips.map(({ x }) => x));
  const top = Math.max(bounds.y, ...clips.map(({ y }) => y));
  const width = Math.min(rightOf(bounds), ...clips.map(rightOf)) - left;
  const height = Math.min(bottomOf(bounds), ...clips.map(bottomOf)) - top;
  // A line has no height of its own.
  return (
    (width > 0 || (width === 0 && bounds.width === 0)) &&
    (height > 0 || (height === 0 && bounds.height === 0))
  );
}

/**
 * The size a frame gives a picture that is larger than it. One that only leaves the frame at one side,
 * like the last card of a row, keeps its own.
 */
function cropped(picture: Rectangle, frame: Rectangle): Rectangle {
  const [x, width] = croppedSide([picture.x, picture.width], [frame.x, frame.width]);
  const [y, height] = croppedSide([picture.y, picture.height], [frame.y, frame.height]);
  return { x, y, width, height };
}

type Side = readonly [from: number, size: number];

function croppedSide([from, size]: Side, [frameFrom, frameSize]: Side): Side {
  const [to, frameTo] = [from + size, frameFrom + frameSize];
  const [before, after] = [frameFrom - from, to - frameTo];
  if ((before < -1 && after > 1) || (before > 1 && after < -1)) {
    return [from, size];
  }
  const start = Math.max(from, frameFrom);
  return [start, Math.min(to, frameTo) - start];
}

/** What the layer is, or null when it only holds others and paints nothing itself. */
function kindOf(node: FigmaNode): DesignNodeKind | null {
  if (node.type === 'TEXT') {
    return 'TEXT';
  }
  if (node.type === 'TEXT_PATH') {
    // Words along a curve: a drawing, which a store has as a picture.
    return null;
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

function layerOf(
  node: FigmaNode,
  kind: DesignNodeKind,
  box: DesignBox,
  opacity: number,
): DesignNode {
  return {
    id: node.id,
    name: node.name,
    kind,
    box,
    opacity,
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

/** A border around the layer. One at one or two sides only separates (`linesOf`). */
function stroke(node: FigmaNode): DesignNode['stroke'] {
  const sides = Object.values(node.individualStrokeWeights ?? {}).filter((weight) => weight > 0);
  const weight = node.individualStrokeWeights
    ? sides.length > 2
      ? Math.max(...sides)
      : 0
    : (node.strokeWeight ?? 0);
  const color = solidFills(node.strokes).at(-1);
  return color && weight > 0 ? { color, weight: round(weight) } : null;
}

/** The line a layer has at its top or bottom alone, as the drawn line it looks like. */
function linesOf(
  node: FigmaNode,
  { x, y, width, height }: Rectangle,
  origin: Rectangle,
  opacity: number,
): DesignNode[] {
  const color = solidFills(node.strokes).at(-1);
  const sides = node.individualStrokeWeights;
  if (!color || !sides || stroke(node)) {
    return [];
  }
  const line = (side: 'top' | 'bottom', at: number): DesignNode[] =>
    sides[side] > 0
      ? [
          {
            id: `${node.id}/${side}`,
            name: node.name,
            kind: 'SHAPE',
            box: boxIn({ x, y: at, width, height: sides[side] }, origin),
            opacity,
            fills: [color],
            gradient: false,
            stroke: null,
            radius: null,
            shadows: [],
            text: null,
          },
        ]
      : [];
  return [...line('top', y), ...line('bottom', y + height - sides.bottom)];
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
