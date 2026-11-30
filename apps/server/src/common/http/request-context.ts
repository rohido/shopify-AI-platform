import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { MemberRole } from '@qa/core';
import type { Request } from 'express';
import { AppError } from '../errors/app-error.js';

export interface AuthContext {
  userId: string;
  sessionId: string;
}

export interface OrgContext {
  organizationId: string;
  role: MemberRole;
}

/** Express request enriched by our guards. */
export interface AppRequest extends Request {
  auth?: AuthContext;
  org?: OrgContext;
}

export const IS_PUBLIC = 'qa:isPublic';
/** Opts a route out of the global session guard. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

export const MIN_ROLE = 'qa:minRole';
/** Minimum organization role for a route guarded by OrgGuard (default VIEWER). */
export const MinRole = (role: MemberRole): MethodDecorator & ClassDecorator =>
  SetMetadata(MIN_ROLE, role);

/** The authenticated user/session. Only valid on non-public routes. */
export const CurrentAuth = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthContext => {
    const auth = ctx.switchToHttp().getRequest<AppRequest>().auth;
    if (!auth) {
      throw AppError.unauthenticated();
    }
    return auth;
  },
);

/** The organization resolved by OrgGuard for this request. */
export const CurrentOrg = createParamDecorator((_: unknown, ctx: ExecutionContext): OrgContext => {
  const org = ctx.switchToHttp().getRequest<AppRequest>().org;
  if (!org) {
    throw AppError.forbidden('Organization context missing');
  }
  return org;
});

export interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export const ReqMeta = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestMeta => {
  const request = ctx.switchToHttp().getRequest<AppRequest>();
  return {
    ipAddress: request.ip ?? null,
    userAgent: request.get('user-agent')?.slice(0, 512) ?? null,
  };
});
