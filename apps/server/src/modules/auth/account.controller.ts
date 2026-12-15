import { Body, Controller, Delete, HttpCode, Patch, Post, Res } from '@nestjs/common';
import {
  type ChangePasswordInput,
  changePasswordSchema,
  type DeleteAccountInput,
  deleteAccountSchema,
  type ForgotPasswordInput,
  forgotPasswordSchema,
  type MeResponse,
  type ResetPasswordInput,
  resetPasswordSchema,
  type UpdateAccountInput,
  updateAccountSchema,
} from '@qa/core';
import type { Response } from 'express';
import {
  type AuthContext,
  CurrentAuth,
  Public,
  ReqMeta,
  type RequestMeta,
} from '../../common/http/request-context.js';
import { AccountService } from './account.service.js';
import { AuthService } from './auth.service.js';
import { SessionService } from './session.service.js';

@Controller('auth')
export class AccountController {
  constructor(
    private readonly account: AccountService,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
  ) {}

  @Patch('me')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: updateAccountSchema }) body: UpdateAccountInput,
  ): Promise<MeResponse> {
    await this.account.rename(auth.userId, body);
    return this.auth.me(auth.userId);
  }

  @Delete('me')
  @HttpCode(204)
  async delete(
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: deleteAccountSchema }) body: DeleteAccountInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.account.delete(auth, body);
    res.clearCookie(this.sessions.cookieName, this.sessions.cookieOptions);
  }

  @Post('password')
  @HttpCode(204)
  changePassword(
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: changePasswordSchema }) body: ChangePasswordInput,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    return this.account.changePassword(auth, body, meta);
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(204)
  forgotPassword(
    @Body({ schema: forgotPasswordSchema }) body: ForgotPasswordInput,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    return this.account.forgotPassword(body, meta);
  }

  @Public()
  @Post('password/reset')
  @HttpCode(204)
  resetPassword(
    @Body({ schema: resetPasswordSchema }) body: ResetPasswordInput,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    return this.account.resetPassword(body, meta);
  }
}
