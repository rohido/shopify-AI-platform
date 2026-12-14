/**
 * Request size before sending: D-026 keeps every request under 32K input tokens, the cheapest
 * price tier. Without the provider's tokenizer, text counts 3 bytes of UTF-8 a token — above the
 * real count for English (about 4 characters a token) and about right for Chinese or Japanese (a
 * character is 3 bytes and about a token) — so the estimate errs towards refusing.
 */
const BYTES_PER_TOKEN = 3;

/** Role markers and separators around one message. */
export const MESSAGE_OVERHEAD_TOKENS = 8;

/** How a vision model turns an image into tokens. */
export interface ImageTokenRule {
  /** Side of the pixel square one token covers. */
  patch: number;
  /** The image is scaled up to at least this many pixels… */
  minPixels: number;
  /** …and down to at most this many (the provider's default resolution). */
  maxPixels: number;
}

/**
 * Qwen3.x on Model Studio (checked 2026-12-14): one token per 32×32 pixels after scaling into
 * 65,536…2,621,440 pixels (high-resolution mode off), plus 2 for the image's start and end markers.
 */
export const QWEN_IMAGE_TOKENS: ImageTokenRule = {
  patch: 32,
  minPixels: 65_536,
  maxPixels: 2_621_440,
};

const IMAGE_MARKER_TOKENS = 2;

export function estimateTextTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / BYTES_PER_TOKEN);
}

/** Tokens of one image, by the provider's resize rule (sides rounded to whole patches). */
export function estimateImageTokens(width: number, height: number, rule: ImageTokenRule): number {
  const { patch, minPixels, maxPixels } = rule;
  const toPatches = (side: number, round: (value: number) => number) =>
    Math.max(patch, round(side / patch) * patch);
  let w = toPatches(width, Math.round);
  let h = toPatches(height, Math.round);
  if (w * h > maxPixels) {
    const beta = Math.sqrt((width * height) / maxPixels);
    w = toPatches(width / beta, Math.floor);
    h = toPatches(height / beta, Math.floor);
  } else if (w * h < minPixels) {
    const beta = Math.sqrt(minPixels / (width * height));
    w = toPatches(width * beta, Math.ceil);
    h = toPatches(height * beta, Math.ceil);
  }
  return (w * h) / (patch * patch) + IMAGE_MARKER_TOKENS;
}
