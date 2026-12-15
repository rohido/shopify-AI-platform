import type { DesignBox, RowBand } from '@qa/core';
import { bottomOf, centreY } from './boxes.js';

export interface Alignment {
  bands: RowBand[];
  /** Where the page shows this part of the design; its top for what the page has no room for. */
  place(box: DesignBox): DesignBox;
}

/** The same thing in the design and on the page. */
export interface Anchor {
  design: DesignBox;
  page: DesignBox;
}

/** Neighbouring parts this close in their move count as moved together (px). */
const SAME_MOVE = 4;

/** The longest run of anchors that go down both the design and the page. */
function inOrder(anchors: readonly Anchor[]): Anchor[] {
  const sorted = [...anchors].sort((a, b) => centreY(a.design) - centreY(b.design));
  const best: { length: number; before: number }[] = [];
  sorted.forEach((anchor, index) => {
    let here = { length: 1, before: -1 };
    for (let earlier = 0; earlier < index; earlier += 1) {
      const { length } = best[earlier] ?? { length: 0 };
      const above = sorted[earlier];
      if (above && length + 1 > here.length && centreY(above.page) <= centreY(anchor.page) + 1) {
        here = { length: length + 1, before: earlier };
      }
    }
    best.push(here);
  });
  let at = best.reduce(
    (longest, { length }, index) => (length > (best[longest]?.length ?? 0) ? index : longest),
    0,
  );
  const chain: Anchor[] = [];
  while (at >= 0 && sorted[at]) {
    chain.unshift(sorted[at] as Anchor);
    at = best[at]?.before ?? -1;
  }
  return chain;
}

interface Part {
  /** How far down the page has moved it. */
  move: number;
  first: Anchor;
  last: Anchor;
}

/** Anchors that moved together, from the top down. */
function partsOf(anchors: readonly Anchor[]): Part[] {
  const parts: Part[] = [];
  for (const anchor of inOrder(anchors)) {
    const move = Math.round(centreY(anchor.page) - centreY(anchor.design));
    const part = parts.at(-1);
    if (part && Math.abs(part.move - move) <= SAME_MOVE) {
      part.last = anchor;
    } else {
      parts.push({ move, first: anchor, last: anchor });
    }
  }
  return parts;
}

export function alignRows(
  anchors: readonly Anchor[],
  {
    design,
    page,
  }: { design: { width: number; height: number }; page: { width: number; height: number } },
): Alignment {
  const parts = partsOf(anchors);
  const [first] = parts;
  // Frames and screens of unequal width are laid over each other by their middle.
  const aside = (page.width - design.width) / 2;
  if (!first) {
    return {
      bands: [{ top: 0, height: Math.min(page.height, design.height), from: 0 }],
      place: (box) => ({ ...box, x: box.x + aside }),
    };
  }
  // Where one part ends and the next begins, in the empty space between them.
  const cuts = parts.slice(1).map((part, index) => {
    const before = parts[index] as Part;
    const [above, below] = [before.last, part.first];
    const pageGap = below.page.y - bottomOf(above.page);
    const designGap = below.design.y - bottomOf(above.design);
    if (pageGap <= 0 || designGap <= 0) {
      const middle = Math.round((centreY(above.page) + centreY(below.page)) / 2);
      return { pageEnd: middle, pageStart: middle };
    }
    const half = Math.min(pageGap, designGap) / 2;
    return {
      pageEnd: Math.round(bottomOf(above.page) + half),
      pageStart: Math.round(below.page.y - half),
    };
  });
  const bands = parts.flatMap((part, index): RowBand[] => {
    const start = Math.max(0, cuts[index - 1]?.pageStart ?? 0, part.move);
    const end = Math.min(
      page.height,
      cuts[index]?.pageEnd ?? page.height,
      design.height + part.move,
    );
    return end > start ? [{ top: start, height: end - start, from: start - part.move }] : [];
  });
  return {
    bands,
    place(box) {
      const y = centreY(box);
      const at = parts.findLastIndex((part, index) => {
        const before = parts[index - 1];
        return !before || y >= (bottomOf(before.last.design) + part.first.design.y) / 2;
      });
      const { move } = parts[Math.max(0, at)] ?? first;
      return { ...box, x: box.x + aside, y: Math.max(0, box.y + move) };
    },
  };
}
