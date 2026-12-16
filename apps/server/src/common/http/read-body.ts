import { PayloadTooLargeException } from '@nestjs/common';
import type { Request } from 'express';

/**
 * The raw body of a request of one of these types; null for any other. Read here instead of by a parser
 * in front of the app: by now the guards have let the sender in, so nobody else makes us hold megabytes.
 */
export async function readBody(
  request: Request,
  types: readonly string[],
  limitBytes: number,
): Promise<Buffer | null> {
  if (request.is([...types]) === false) {
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limitBytes) {
      throw new PayloadTooLargeException();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
