import { Module } from '@nestjs/common';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { PasswordService } from './password.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { SessionGuard } from './session.guard.js';
import { SessionService } from './session.service.js';

@Module({
  imports: [OrganizationsModule],
  controllers: [AuthController],
  providers: [AuthService, PasswordService, RateLimitService, SessionService, SessionGuard],
  exports: [SessionService, SessionGuard, RateLimitService],
})
export class AuthModule {}
