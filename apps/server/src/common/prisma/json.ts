import type { Prisma } from '../../generated/prisma/client.js';

/**
 * What Postgres refuses in JSON, and the whole row with it: a NUL, and half an emoji, which is what cutting
 * a text to a length may leave. As `JSON.stringify` writes them; a backslash that belongs to the text is
 * written as two, so those are taken together.
 */
const REFUSED = /\\\\|\\u(0000|d[89a-f][0-9a-f]{2})/g;

function storable(value: object): unknown {
  const text = JSON.stringify(value);
  return /\\u(?:0000|d[89a-f])/.test(text)
    ? JSON.parse(
        text.replace(REFUSED, (found, code: string | undefined) =>
          code === undefined ? found : code === '0000' ? '' : '\\ufffd',
        ),
      )
    : value;
}

/** A plain serializable object as Prisma's JSON input (values are validated upstream by zod). */
export function toJsonObject(value: object): Prisma.InputJsonObject {
  return storable(value) as Prisma.InputJsonObject;
}

/** Same as `toJsonObject` for arrays and other serializable values (e.g. evidence lists). */
export function toJsonValue(value: object): Prisma.InputJsonValue {
  return storable(value) as Prisma.InputJsonValue;
}
