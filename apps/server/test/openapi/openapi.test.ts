import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../helpers/test-app.js';
import { endpointsOf, openApi, reference } from './document.js';
import { routesOf } from './routes.js';
import { SourceTypes } from './source-types.js';

const at = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

interface Operation {
  operationId: string;
  parameters?: { name?: string; in?: string }[];
}
interface Document {
  paths: Record<string, Record<string, Operation>>;
  [key: string]: unknown;
}

/** What makes a viewer stumble: references to nothing, unnamed path parameters, ids used twice. */
function expectSound(document: Document): void {
  const references = new Set(JSON.stringify(document).match(/(?<="\$ref":"#\/)[^"]+/g));
  const missing = [...references].filter((reference) => {
    const target = reference
      .split('/')
      .reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], document);
    return typeof target !== 'object' || target === null || Object.keys(target).length === 0;
  });
  expect(missing).toEqual([]);
  const operations = Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.values(methods).map((operation) => ({ path, ...operation })),
  );
  expect(new Set(operations.map(({ operationId }) => operationId)).size).toBe(operations.length);
  for (const { path, operationId, parameters = [] } of operations) {
    const named = parameters.filter((each) => each.in === 'path').map(({ name }) => `{${name}}`);
    expect(named, operationId).toEqual(path.match(/\{\w+\}/g) ?? []);
  }
}

describe('API reference (P13-06)', () => {
  it('says what the code does: run `pnpm docs:api` when this fails', async () => {
    const { app, close } = await createTestApp();
    const types = new SourceTypes(at('.').replace(/\/$/, ''), [at('src'), at('../../packages')]);
    try {
      const endpoints = endpointsOf(routesOf(app));
      const document = `${JSON.stringify(openApi(endpoints, types), null, 2)}\n`;
      expectSound(JSON.parse(document));
      await expect(document).toMatchFileSnapshot(at('../../docs/openapi.json'));
      await expect(reference(endpoints)).toMatchFileSnapshot(at('../../docs/API.md'));
    } finally {
      types.close();
      await close();
    }
  });
});
