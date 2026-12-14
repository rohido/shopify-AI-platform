import type { FigmaConnectionDto, FigmaFileDto, FigmaFrameDto } from '@qa/core';
import type { Prisma } from '../../generated/prisma/client.js';

export const connectionSelect = {
  status: true,
  statusMessage: true,
  handle: true,
  connectedAt: true,
} satisfies Prisma.FigmaConnectionSelect;

const frameSelect = {
  id: true,
  nodeId: true,
  name: true,
  page: true,
  section: true,
  width: true,
  height: true,
  selected: true,
  layerCount: true,
  imageWidth: true,
  imageHeight: true,
  imageVersion: true,
} satisfies Prisma.FigmaFrameSelect;

export const fileSelect = {
  id: true,
  fileKey: true,
  name: true,
  link: true,
  version: true,
  status: true,
  error: true,
  retryAt: true,
  syncedAt: true,
  frames: { select: frameSelect, orderBy: [{ page: 'asc' }, { name: 'asc' }] },
} satisfies Prisma.FigmaFileSelect;

type ConnectionRow = Prisma.FigmaConnectionGetPayload<{ select: typeof connectionSelect }>;
type FileRow = Prisma.FigmaFileGetPayload<{ select: typeof fileSelect }>;
type FrameRow = FileRow['frames'][number];

export function toConnectionDto(row: ConnectionRow): FigmaConnectionDto {
  return {
    status: row.status,
    statusMessage: row.statusMessage,
    handle: row.handle,
    connectedAt: row.connectedAt.toISOString(),
  };
}

export function toFileDto(row: FileRow): FigmaFileDto {
  return {
    id: row.id,
    fileKey: row.fileKey,
    name: row.name,
    link: row.link,
    version: row.version,
    status: row.status,
    error: row.error,
    retryAt: row.retryAt?.toISOString() ?? null,
    syncedAt: row.syncedAt?.toISOString() ?? null,
    frames: row.frames.map((frame) => toFrameDto(frame, row.version)),
  };
}

function toFrameDto(row: FrameRow, version: string | null): FigmaFrameDto {
  return {
    id: row.id,
    nodeId: row.nodeId,
    name: row.name,
    page: row.page,
    section: row.section,
    width: row.width,
    height: row.height,
    selected: row.selected,
    layers: row.layerCount,
    image:
      row.imageWidth !== null && row.imageHeight !== null
        ? {
            width: row.imageWidth,
            height: row.imageHeight,
            current: row.imageVersion !== null && row.imageVersion === version,
          }
        : null,
  };
}
