import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasRole, idParamSchema, type MemberRole } from '@qa/core';
import { AppError } from '../../common/errors/app-error.js';
import { type AppRequest, MIN_ROLE } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';

export const ORG_HEADER = 'x-organization-id';

/**
 * Resolves the tenant for a request — from the `:organizationId` route param, the
 * `x-organization-id` header, or (for EventSource, which can't send headers) the `organizationId`
 * query parameter — verifies membership and the route's minimum role, and exposes it as
 * `request.org`. Services then scope every query by `org.organizationId`.
 */
@Injectable()
export class OrgGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AppRequest>();
    if (!request.auth) {
      throw AppError.unauthenticated();
    }
    const fromQuery = request.query.organizationId;
    const raw =
      request.params.organizationId ??
      request.get(ORG_HEADER) ??
      (typeof fromQuery === 'string' ? fromQuery : undefined);
    if (!raw) {
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'ORGANIZATION_REQUIRED',
        `Select an organization (${ORG_HEADER} header)`,
      );
    }
    const parsed = idParamSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'ORGANIZATION_REQUIRED',
        'Invalid organization id',
      );
    }
    const membership = await this.prisma.organizationMember.findFirst({
      where: {
        organizationId: parsed.data,
        userId: request.auth.userId,
        organization: { status: 'ACTIVE' },
      },
      select: { role: true },
    });
    if (!membership) {
      throw new AppError(
        HttpStatus.FORBIDDEN,
        'NOT_A_MEMBER',
        'You are not a member of this organization',
      );
    }
    const required =
      this.reflector.getAllAndOverride<MemberRole | undefined>(MIN_ROLE, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'VIEWER';
    if (!hasRole(membership.role, required)) {
      throw AppError.forbidden();
    }
    request.org = { organizationId: parsed.data, role: membership.role };
    return true;
  }
}
