import { type INestApplicationContext, RequestMethod, type Type } from '@nestjs/common';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
  SSE_METADATA,
} from '@nestjs/common/constants.js';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js';
import { ModulesContainer } from '@nestjs/core';
import type { MemberRole } from '@qa/core';
import type { ZodType } from 'zod';
import { IS_PUBLIC, MIN_ROLE } from '../../src/common/http/request-context.js';
import { OperatorGuard } from '../../src/modules/operations/operator.guard.js';
import { OrgGuard } from '../../src/modules/organizations/org.guard.js';

/** Who may call an endpoint: a role means a member of the workspace with at least that role. */
export type Access = 'PUBLIC' | 'SIGNED_IN' | 'OPERATOR' | MemberRole;

/** An endpoint as Nest serves it, read from its decorators. */
export interface Route {
  controller: string;
  handler: string;
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** In OpenAPI's form: `/projects/{projectId}`. */
  path: string;
  /** Answer when all went well. */
  status: number;
  access: Access;
  params: { name: string; schema: ZodType | undefined }[];
  query: ZodType | undefined;
  body: { schema: ZodType; argument: number } | undefined;
  /** Answers with server-sent events. */
  streams: boolean;
}

interface Argument {
  kind: RouteParamtypes;
  index: number;
  data?: unknown;
  schema?: ZodType;
}

function argumentsOf(controller: Type, handler: string): Argument[] {
  const args: Record<string, Omit<Argument, 'kind'>> = Reflect.getMetadata(
    ROUTE_ARGS_METADATA,
    controller,
    handler,
  ) ?? {};
  // Our own parameter decorators (@CurrentOrg …) have keys that aren't numbers.
  return Object.entries(args).map(([key, arg]) => ({ ...arg, kind: Number.parseInt(key, 10) }));
}

function accessOf(read: (key: string) => unknown, guards: unknown[]): Access {
  if (read(IS_PUBLIC)) {
    return 'PUBLIC';
  }
  if (guards.includes(OperatorGuard)) {
    return 'OPERATOR';
  }
  return guards.includes(OrgGuard)
    ? ((read(MIN_ROLE) as MemberRole | undefined) ?? 'VIEWER')
    : 'SIGNED_IN';
}

function routeOf(controller: Type, handler: string): Route | null {
  const method = controller.prototype[handler];
  const verb: RequestMethod | undefined = Reflect.getMetadata(METHOD_METADATA, method);
  if (verb === undefined) {
    return null;
  }
  const read = (key: string) =>
    Reflect.getMetadata(key, method) ?? Reflect.getMetadata(key, controller);
  const guards = [controller, method].flatMap(
    (target) => Reflect.getMetadata(GUARDS_METADATA, target) ?? [],
  );
  const path = [controller, method]
    .flatMap((target) => String(Reflect.getMetadata(PATH_METADATA, target)).split('/'))
    .filter(Boolean);
  const args = argumentsOf(controller, handler);
  const body = args.find(({ kind }) => kind === RouteParamtypes.BODY);
  return {
    controller: controller.name.replace(/Controller$/, ''),
    handler,
    method: RequestMethod[verb].toLowerCase() as Route['method'],
    path: `/${path.map((part) => part.replace(/^:(.+)/, '{$1}')).join('/')}`,
    status:
      Reflect.getMetadata(HTTP_CODE_METADATA, method) ?? (verb === RequestMethod.POST ? 201 : 200),
    access: accessOf(read, guards),
    params: path
      .filter((part) => part.startsWith(':'))
      .map((part) => {
        const name = part.slice(1);
        const argument = args.find(
          ({ kind, data }) => kind === RouteParamtypes.PARAM && data === name,
        );
        return { name, schema: argument?.schema };
      }),
    query: args.find(({ kind }) => kind === RouteParamtypes.QUERY)?.schema,
    body: body?.schema && { schema: body.schema, argument: body.index },
    streams: Reflect.getMetadata(SSE_METADATA, method) === true,
  };
}

/** Every endpoint of a running app. */
export function routesOf(app: INestApplicationContext): Route[] {
  const controllers = [...app.get(ModulesContainer).values()].flatMap((module) =>
    [...module.controllers.values()].map(({ metatype }) => metatype as Type),
  );
  return controllers.flatMap((controller) =>
    Object.getOwnPropertyNames(controller.prototype)
      .filter((name) => name !== 'constructor')
      .flatMap((handler) => routeOf(controller, handler) ?? []),
  );
}
