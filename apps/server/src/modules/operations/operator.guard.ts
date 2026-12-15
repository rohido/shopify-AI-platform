import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import type { AppRequest } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/**
 * Only for the people who run the platform, whatever workspaces they are in. The right is given on
 * the server (`operator:set`), never through the app. Everyone else gets a plain 404: the area
 * isn't there for them.
 */
@Injectable()
export class OperatorGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { auth } = context.switchToHttp().getRequest<AppRequest>();
    if (!auth) {
      throw AppError.unauthenticated();
    }
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
      select: { isOperator: true },
    });
    if (!user?.isOperator) {
      throw AppError.notFound('Page');
    }
    return true;
  }
}
