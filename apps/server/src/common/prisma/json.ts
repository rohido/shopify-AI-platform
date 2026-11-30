import type { Prisma } from '../../generated/prisma/client.js';

/** Narrows a plain serializable object to Prisma's JSON input type (values are validated upstream by zod). */
export function toJsonObject(value: object): Prisma.InputJsonObject {
  return value as Prisma.InputJsonObject;
}

/** Same as `toJsonObject` for arrays and other serializable values (e.g. evidence lists). */
export function toJsonValue(value: object): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}
