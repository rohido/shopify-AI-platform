import type { DesignBox } from '@qa/core';

export const centreX = (box: DesignBox): number => box.x + box.width / 2;
export const centreY = (box: DesignBox): number => box.y + box.height / 2;
export const bottomOf = (box: DesignBox): number => box.y + box.height;
export const areaOf = (box: DesignBox): number => box.width * box.height;

export const holds = (box: DesignBox, x: number, y: number): boolean =>
  x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;

/** How far two boxes overlap along the x axis (px). */
export const overlapX = (a: DesignBox, b: DesignBox): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
const overlapY = (a: DesignBox, b: DesignBox): number =>
  Math.max(0, Math.min(bottomOf(a), bottomOf(b)) - Math.max(a.y, b.y));

/** Shared part of two boxes' area (0–1). */
export function likeness(a: DesignBox, b: DesignBox): number {
  const shared = overlapX(a, b) * overlapY(a, b);
  const total = areaOf(a) + areaOf(b) - shared;
  return total === 0 ? 0 : shared / total;
}

export function around(boxes: readonly DesignBox[]): DesignBox {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map(bottomOf)) - y,
  };
}

const near = (a: number, b: number, within: number) => Math.abs(a - b) <= within;

/** A card's texts follow its picture, and each other, this closely (px). */
const CARD_GAP = 40;
/** Sides of equal pictures may differ by rounding (px). */
const ROUNDING = 2;

/**
 * Which texts belong to pictures of one size that repeat, at least two in a row or three in a
 * column: the cards of products, articles and collections. What such cards say is the store's
 * content, which a design only stands in for.
 */
export function cardTexts(
  pictures: readonly DesignBox[],
  texts: readonly DesignBox[],
): Set<number> {
  const alike = (a: DesignBox, b: DesignBox) =>
    near(a.width, b.width, ROUNDING) && near(a.height, b.height, ROUNDING);
  const repeated = pictures.filter((picture) => {
    const same = pictures.filter((other) => alike(picture, other));
    return (
      same.filter((other) => near(other.y, picture.y, ROUNDING)).length >= 2 ||
      same.filter((other) => near(other.x, picture.x, ROUNDING)).length >= 3
    );
  });
  const found = new Set<number>();
  for (const picture of repeated) {
    const below = texts
      .map((box, index) => ({ box, index }))
      .filter(
        ({ box }) =>
          centreX(box) >= picture.x &&
          centreX(box) <= picture.x + picture.width &&
          centreY(box) >= picture.y,
      )
      .sort((a, b) => a.box.y - b.box.y);
    let end = bottomOf(picture);
    for (const { box, index } of below) {
      if (box.y - end > CARD_GAP) {
        break;
      }
      found.add(index);
      end = Math.max(end, bottomOf(box));
    }
  }
  return found;
}
