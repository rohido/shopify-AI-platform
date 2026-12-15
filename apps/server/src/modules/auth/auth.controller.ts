import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  type LoginInput,
  loginSchema,
  type MeResponse,
  type RegisterInput,
  registerSchema,
} from '@qa/core';
import type { Response } from 'express';
import { readCookie } from '../../common/http/cookies.js';
import {
  type AppRequest,
  type AuthContext,
  CurrentAuth,
  Public,
  ReqMeta,
  type RequestMeta,
} from '../../common/http/request-context.js';
import { AuthService } from './auth.service.js';
import { type IssuedSession, SessionService } from './session.service.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
  ) {}

  @Public()
  @Post('register')
  async register(
    @Body({ schema: registerSchema }) body: RegisterInput,
    @ReqMeta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeResponse> {
    const { me, session } = await this.auth.register(body, meta);
    this.setSessionCookie(res, session);
    return me;
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body({ schema: loginSchema }) body: LoginInput,
    @ReqMeta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeResponse> {
    const { me, session } = await this.auth.login(body, meta);
    this.setSessionCookie(res, session);
    return me;
  }

  /** Public so a stale cookie can always be cleared; revokes the session when it is still valid. */
  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response): Promise<void> {
    const token = readCookie(req.headers.cookie, this.sessions.cookieName);
    const auth = token ? await this.sessions.validate(token) : null;
    if (auth) {
      await this.auth.logout(auth.sessionId, auth.userId);
    }
    res.clearCookie(this.sessions.cookieName, this.sessions.cookieOptions);
  }

  @Get('me')
  me(@CurrentAuth() auth: AuthContext): Promise<MeResponse> {
    return this.auth.me(auth.userId);
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @CurrentAuth() auth: AuthContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeResponse> {
    this.setSessionCookie(res, await this.auth.refresh(auth));
    return this.auth.me(auth.userId);
  }

  private setSessionCookie(res: Response, session: IssuedSession): void {
    res.cookie(this.sessions.cookieName, session.token, {
      ...this.sessions.cookieOptions,
      expires: session.expiresAt,
    });
  }
}
