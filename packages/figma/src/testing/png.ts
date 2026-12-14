import { crc32, deflateSync } from 'node:zlib';
import type { DesignBox, DesignFrame } from '@qa/core';

/**
 * Just enough PNG for the mock API's rendered frames: RGBA, no filtering. A frame is drawn as
 * blocks — its background, then each layer's color over its box — which is all a test of the
 * export (and a rough comparison) needs.
 */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Images and text without one solid color are drawn in this gray. */
const PLACEHOLDER = '#c8c8c8';

export function renderFramePng(frame: DesignFrame): Buffer {
  const width = Math.max(1, Math.round(frame.width));
  const height = Math.max(1, Math.round(frame.height));
  const pixels = Buffer.alloc(width * height * 4);
  paint(pixels, width, height, { x: 0, y: 0, width, height }, frame.background ?? '#ffffff');
  for (const node of frame.nodes) {
    const color =
      node.kind === 'TEXT'
        ? (node.text?.style.color ?? PLACEHOLDER)
        : node.kind === 'IMAGE'
          ? PLACEHOLDER
          : node.fills.at(-1);
    if (color) {
      paint(pixels, width, height, node.box, color);
    }
  }
  return encodePng(width, height, pixels);
}

function paint(pixels: Buffer, width: number, height: number, box: DesignBox, color: string) {
  const rgba = Buffer.from([
    Number.parseInt(color.slice(1, 3), 16),
    Number.parseInt(color.slice(3, 5), 16),
    Number.parseInt(color.slice(5, 7), 16),
    255,
  ]);
  const left = Math.max(0, Math.round(box.x));
  const right = Math.min(width, Math.round(box.x + box.width));
  const top = Math.max(0, Math.round(box.y));
  const bottom = Math.min(height, Math.round(box.y + box.height));
  for (let y = top; y < bottom; y++) {
    pixels.fill(rgba, (y * width + left) * 4, (y * width + right) * 4);
  }
}

function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    // Each row starts with its filter type: 0, none.
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
