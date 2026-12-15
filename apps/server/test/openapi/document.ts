import { STATUS_CODES } from 'node:http';
import { API_PREFIX, ERROR_CODES } from '@qa/core';
import { type ZodType, z } from 'zod';
import { ORG_HEADER } from '../../src/modules/organizations/org.guard.js';
import { SECTIONS, type Section, type Wording } from './endpoints.js';
import type { Access, Route } from './routes.js';
import type { JsonSchema, SourceTypes } from './source-types.js';

const ACCESS: Record<Access, string> = {
  PUBLIC: 'Anyone',
  SIGNED_IN: 'Signed in',
  OPERATOR: 'Operator',
  VIEWER: 'Viewer',
  MEMBER: 'Member',
  ADMIN: 'Admin',
  OWNER: 'Owner',
};

/** How the API is used, for the top of both files. */
const ABOUT = `The API of the web app, under \`/${API_PREFIX}\`. Requests and answers are JSON unless an endpoint says
otherwise; times are ISO 8601 in UTC, ids are UUIDs.

**Signing in.** \`POST /auth/login\` sets a session cookie (\`HttpOnly\`, \`SameSite=Lax\`): send it with every
request. There are no API keys. A request that changes something and carries an \`Origin\` header is
refused unless the origin is the web app's.

**Workspaces and roles.** Most endpoints work in one workspace. It is part of the path or goes into the
\`${ORG_HEADER}\` header; \`?organizationId=\` does the same where a browser can't send headers (images,
event streams). “Who” names the least role that may call an endpoint: Viewer, Member, Admin, Owner, each
including the ones before. A workspace you aren't in answers 403 \`NOT_A_MEMBER\`; somebody else's
project or audit is simply not found (404).

**Lists** take \`page\` and \`pageSize\` and answer \`{ items, total, page, pageSize }\`.

**Errors** have a status and \`{ statusCode, errorCode, message, details? }\`. \`message\` can be shown to
people, \`errorCode\` is for code, \`details\` names the fields that were wrong. 403 \`PLAN_LIMIT\` means the
workspace's plan doesn't cover it.`;

interface Endpoint extends Route {
  section: string;
  text: string;
  file?: string;
  sends?: readonly string[];
}

const wordsOf = (wording: Wording) => (typeof wording === 'string' ? { text: wording } : wording);

/** The routes in reading order; fails for a route without words, and for words without a route. */
export function endpointsOf(routes: readonly Route[]): Endpoint[] {
  const open = new Map(routes.map((route) => [`${route.controller}.${route.handler}`, route]));
  const unknown: string[] = [];
  const endpoints = SECTIONS.flatMap((section: Section) =>
    Object.entries(section.endpoints).flatMap(([controller, handlers]) =>
      Object.entries(handlers).flatMap(([handler, wording]) => {
        const id = `${controller}.${handler}`;
        const route = open.get(id);
        open.delete(id);
        if (!route) {
          unknown.push(id);
          return [];
        }
        return [{ ...route, section: section.name, ...wordsOf(wording) }];
      }),
    ),
  );
  if (open.size > 0 || unknown.length > 0) {
    throw new Error(
      `test/openapi/endpoints.ts lacks ${[...open.keys()].join(', ') || 'nothing'}; it has no use for ${unknown.join(', ') || 'nothing'}`,
    );
  }
  return endpoints;
}

/** zod's JSON Schema without what only repeats itself. */
function inputSchema(schema: ZodType): JsonSchema {
  const tidy = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(tidy);
    }
    if (typeof value !== 'object' || value === null) {
      return value;
    }
    const entries = Object.entries(value).filter(
      // A format's pattern says the same at length; the largest safe integer is no limit.
      ([key, each]) =>
        key !== '$schema' &&
        !(key === 'pattern' && 'format' in value) &&
        Math.abs(typeof each === 'number' ? each : 0) !== Number.MAX_SAFE_INTEGER,
    );
    return Object.fromEntries(entries.map(([key, each]) => [key, tidy(each)]));
  };
  return tidy(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })) as JsonSchema;
}

const TEXT: JsonSchema = { type: 'string' };

function parametersOf(route: Route): JsonSchema[] {
  const path = route.params.map(({ name, schema }) => ({
    name,
    in: 'path',
    required: true,
    schema: schema
      ? inputSchema(schema)
      : name === 'organizationId'
        ? { ...TEXT, format: 'uuid' }
        : TEXT,
  }));
  const query = route.query ? inputSchema(route.query) : {};
  const required = (query.required ?? []) as string[];
  const inQuery = Object.entries((query.properties ?? {}) as Record<string, JsonSchema>).map(
    ([name, schema]) => ({
      name,
      in: 'query',
      ...(required.includes(name) ? { required: true } : {}),
      schema,
    }),
  );
  const inWorkspace = !['PUBLIC', 'SIGNED_IN', 'OPERATOR'].includes(route.access);
  const header =
    inWorkspace && !route.params.some(({ name }) => name === 'organizationId')
      ? [{ $ref: '#/components/parameters/workspace' }]
      : [];
  return [...path, ...header, ...inQuery];
}

const content = (type: string, schema: JsonSchema) => ({ [type]: { schema } });

function successOf(route: Endpoint, types: SourceTypes): JsonSchema {
  if (route.streams) {
    return { description: 'Events', content: content('text/event-stream', TEXT) };
  }
  if (route.file) {
    return { description: 'The file', content: content(route.file, TEXT) };
  }
  const answer = types.answerOf(route.controller, route.handler);
  if (answer === 'OTHER') {
    throw new Error(`${route.controller}.${route.handler}: say in endpoints.ts what it answers`);
  }
  return answer === 'NOTHING'
    ? { description: STATUS_CODES[route.status] ?? 'Done' }
    : { description: 'OK', content: content('application/json', answer) };
}

const failure = (name: string) => ({ $ref: `#/components/responses/${name}` });

function failuresOf(route: Route): JsonSchema {
  const reads = route.body ?? route.query ?? route.params.some(({ schema }) => schema);
  return {
    ...(reads ? { 400: failure('Invalid') } : {}),
    ...(route.access === 'PUBLIC' ? {} : { 401: failure('NotSignedIn') }),
    ...(route.access === 'PUBLIC' || route.access === 'SIGNED_IN' || route.access === 'OPERATOR'
      ? {}
      : { 403: failure('NotAllowed') }),
    ...(route.params.length > 0 ? { 404: failure('NotFound') } : {}),
  };
}

function bodyOf(route: Endpoint, types: SourceTypes): JsonSchema {
  if (route.sends) {
    const picture = { type: 'string', format: 'binary' };
    return {
      requestBody: {
        required: true,
        content: Object.assign({}, ...route.sends.map((type) => content(type, picture))),
      },
    };
  }
  if (!route.body) {
    return {};
  }
  const schema = inputSchema(route.body.schema);
  const name = types.argumentName(route.controller, route.handler, route.body.argument);
  if (name) {
    // The rules of a body are zod's; its name is the type's.
    types.named[name] = schema;
  }
  return {
    requestBody: {
      required: true,
      content: content(
        'application/json',
        name ? { $ref: `#/components/schemas/${name}` } : schema,
      ),
    },
  };
}

/** The API as OpenAPI 3.1. */
export function openApi(endpoints: readonly Endpoint[], types: SourceTypes): JsonSchema {
  const paths: Record<string, Record<string, JsonSchema>> = {};
  for (const route of endpoints) {
    const parameters = parametersOf(route);
    const operation = {
      operationId: `${route.controller}.${route.handler}`,
      tags: [route.section],
      summary: route.text,
      description: `Who: ${ACCESS[route.access]}.`,
      ...(route.access === 'PUBLIC' ? { security: [] } : {}),
      ...(parameters.length > 0 ? { parameters } : {}),
      ...bodyOf(route, types),
      responses: { [route.status]: successOf(route, types), ...failuresOf(route) },
    };
    paths[route.path] = { ...paths[route.path], [route.method]: operation };
  }
  const error = (description: string) => ({
    description,
    content: content('application/json', { $ref: '#/components/schemas/Error' }),
  });
  return {
    openapi: '3.1.1',
    info: { title: 'Website QA Intelligence', version: '1', description: ABOUT },
    servers: [{ url: `/${API_PREFIX}` }],
    security: [{ session: [] }],
    tags: SECTIONS.map(({ name, about }) => ({ name, description: about })),
    paths,
    components: {
      securitySchemes: {
        session: {
          type: 'apiKey',
          in: 'cookie',
          name: '__Host-qa_session',
          description: 'Set by `POST /auth/login`; `qa_session` outside production.',
        },
      },
      parameters: {
        workspace: {
          name: ORG_HEADER,
          in: 'header',
          description: 'The workspace to work in; `?organizationId=` where headers can’t be sent.',
          schema: { type: 'string', format: 'uuid' },
        },
      },
      responses: {
        Invalid: error('Something in the request is wrong; `details` says what'),
        NotSignedIn: error('No session, or it has ended'),
        NotAllowed: error('Not in this workspace, not allowed there, or not part of its plan'),
        NotFound: error('No such thing in this workspace'),
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            statusCode: { type: 'integer' },
            errorCode: { type: 'string', enum: [...ERROR_CODES] },
            message: { type: 'string', description: 'For people' },
            details: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string', description: 'The field, empty for the whole form' },
                  message: { type: 'string' },
                },
                required: ['path', 'message'],
              },
            },
          },
          required: ['statusCode', 'errorCode', 'message'],
        },
        ...Object.fromEntries(Object.entries(types.named).sort(([a], [b]) => (a < b ? -1 : 1))),
      },
    },
  };
}

/** The same endpoints as a page to read. */
export function reference(endpoints: readonly Endpoint[]): string {
  const sections = SECTIONS.map(({ name, about }) => {
    const rows = endpoints
      .filter(({ section }) => section === name)
      .map(
        ({ method, path, text, access }) =>
          `| \`${method.toUpperCase()} ${path}\` | ${text} | ${ACCESS[access]} |`,
      );
    return [
      `## ${name}`,
      '',
      about,
      '',
      '| Endpoint | What it does | Who |',
      '| --- | --- | --- |',
      ...rows,
    ];
  });
  return `${[
    '# API reference',
    '',
    '<!-- Written by `pnpm docs:api` from the code; edits here are lost. -->',
    '',
    ABOUT,
    '',
    'Fields of requests and answers are in [`openapi.json`](openapi.json) (OpenAPI 3.1): open it in any',
    'OpenAPI viewer, or import it into an API client.',
    '',
    `**Error codes:** ${ERROR_CODES.map((code) => `\`${code}\``).join(', ')}.`,
    '',
    ...sections.flatMap((lines) => [...lines, '']),
  ].join('\n')}`;
}
