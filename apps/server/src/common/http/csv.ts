import { Readable } from 'node:stream';
import { StreamableFile } from '@nestjs/common';

/** Cells a spreadsheet would run as a formula (CSV injection) start with one of these. */
const FORMULA_START = /^[=+\-@\t\r]/;

/** One RFC 4180 cell. Text that a spreadsheet would treat as a formula is neutralised. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (FORMULA_START.test(text)) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvRow = (values: readonly unknown[]): string =>
  `${values.map(csvCell).join(',')}\r\n`;

/** Streams a CSV download: the header, then rows as the source yields them (flat memory). */
export function csvFile(
  filename: string,
  header: readonly string[],
  rows: AsyncIterable<readonly unknown[]>,
): StreamableFile {
  async function* lines() {
    yield csvRow(header);
    for await (const row of rows) {
      yield csvRow(row);
    }
  }
  return new StreamableFile(Readable.from(lines()), {
    type: 'text/csv; charset=utf-8',
    disposition: `attachment; filename="${filename}"`,
  });
}

type FetchPage<T> = (afterId: string | undefined, take: number) => Promise<T[]>;

/** Keyset pagination over a table: fetches batches by id until one comes back short. */
export async function* batches<T extends { id: string }>(
  fetch: FetchPage<T>,
  take = 500,
): AsyncGenerator<T[]> {
  let afterId: string | undefined;
  while (true) {
    const batch = await fetch(afterId, take);
    yield batch;
    if (batch.length < take) {
      return;
    }
    afterId = batch.at(-1)?.id;
  }
}

/** The same, row by row. */
export async function* pages<T extends { id: string }>(
  fetch: FetchPage<T>,
  take?: number,
): AsyncGenerator<T> {
  for await (const batch of batches(fetch, take)) {
    yield* batch;
  }
}
