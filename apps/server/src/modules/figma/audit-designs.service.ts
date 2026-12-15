import { Injectable } from '@nestjs/common';
import type { DesignedPageType, DesignFrame, DesignNode } from '@qa/core';
import { type DesignTokens, mergeTokens, tokensOf } from '@qa/engine';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { isDesignedPageType } from './designed-page-type.js';

/** Frames read at a time for a design's tokens: each may hold hundreds of layers. */
const FRAME_BATCH = 20;

const frameSelect = {
  nodeId: true,
  name: true,
  page: true,
  section: true,
  width: true,
  height: true,
  background: true,
  layers: true,
} satisfies Prisma.FigmaFrameSelect;
type FrameRow = Prisma.FigmaFrameGetPayload<{ select: typeof frameSelect }>;

/** What one kind of page should look like at one screen size, as an audit compares with it. */
export interface AuditReference {
  pageType: DesignedPageType;
  viewport: string;
  /** The page of this kind that is compared; null: the first one the audit visits. */
  pageUrl: string | null;
  name: string;
  width: number;
  height: number;
  /** The frame with its layers; null for an uploaded screenshot. */
  frame: DesignFrame | null;
  /** The stored picture; null until a frame's render has arrived. */
  imageKey: string | null;
}

const toFrame = ({ nodeId, layers, ...row }: FrameRow): DesignFrame => ({
  ...row,
  id: nodeId,
  // Written by `FigmaSyncHandler` from this very type.
  nodes: layers as unknown as DesignNode[],
});

/** The designs audits compare the store with (P10-03): stored ones only, Figma is never asked. */
@Injectable()
export class AuditDesignsService {
  constructor(private readonly prisma: PrismaService) {}

  async references(projectId: string): Promise<AuditReference[]> {
    const rows = await this.prisma.designReference.findMany({
      where: { projectId },
      select: {
        pageType: true,
        viewport: true,
        pageUrl: true,
        fileName: true,
        imageKey: true,
        imageWidth: true,
        imageHeight: true,
        frame: { select: { ...frameSelect, imageKey: true } },
      },
    });
    return rows.flatMap(({ pageType, viewport, pageUrl, frame, ...upload }): AuditReference[] => {
      if (!isDesignedPageType(pageType)) {
        return [];
      }
      const place = { pageType, viewport, pageUrl };
      if (!frame) {
        return [
          {
            ...place,
            name: upload.fileName ?? 'Screenshot',
            width: upload.imageWidth ?? 0,
            height: upload.imageHeight ?? 0,
            frame: null,
            imageKey: upload.imageKey,
          },
        ];
      }
      const { imageKey, ...row } = frame;
      const { name, width, height } = row;
      return [{ ...place, name, width, height, frame: toFrame(row), imageKey }];
    });
  }

  /**
   * Palette and type scale of the files the references come from, every frame of them: a style
   * guide is often a page of its own. Null when no file is in use.
   */
  async tokens(projectId: string): Promise<DesignTokens | null> {
    let tokens: DesignTokens | null = null;
    let after: string | null = null;
    for (;;) {
      const frames: (FrameRow & { id: string })[] = await this.prisma.figmaFrame.findMany({
        where: { projectId, file: { frames: { some: { references: { some: {} } } } } },
        select: { ...frameSelect, id: true },
        orderBy: { id: 'asc' },
        take: FRAME_BATCH,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
      });
      if (frames.length > 0) {
        const batch = tokensOf(frames.map(toFrame));
        tokens = tokens ? mergeTokens([tokens, batch]) : batch;
      }
      const last = frames.at(-1);
      if (!last || frames.length < FRAME_BATCH) {
        return tokens;
      }
      after = last.id;
    }
  }
}
