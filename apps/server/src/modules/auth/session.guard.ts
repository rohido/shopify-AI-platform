import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../common/errors/app-error.js';
import { readCookie } from '../../common/http/cookies.js';
import { type AppRequest, IS_PUBLIC } from '../../common/http/request-context.js';
import { SessionService } from './session.service.js';

/** Global guard: every route requires a valid session unless marked @Public(). */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }
    const request = context.switchToHttp().getRequest<AppRequest>();
    const token = readCookie(request.headers.cookie, this.sessions.cookieName);
    const auth = token ? await this.sessions.validate(token) : null;
    if (!auth) {
      throw AppError.unauthenticated();
    }
    request.auth = auth;
    return true;
  }
}
