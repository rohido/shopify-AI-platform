import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { LoginInput, MeResponse, RegisterInput } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import type { AuthContext, RequestMeta } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DAY_MS } from '../../common/time/day.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { OrganizationsService } from '../organizations/organizations.service.js';
import { PasswordService } from './password.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { type IssuedSession, SessionService } from './session.service.js';

const LOGIN_EMAIL_LIMIT = { hits: 5, windowSeconds: 15 * 60 };
const LOGIN_IP_LIMIT = { hits: 30, windowSeconds: 15 * 60 };
const REGISTER_IP_LIMIT = { hits: 10, windowSeconds: 60 * 60 };

export interface AuthResult {
  me: MeResponse;
  session: IssuedSession;
}

const invalidCredentials = (): AppError =>
  new AppError(HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS', 'Email or password is incorrect');

function workspaceName(fullName: string): string {
  const firstName = fullName.split(/\s+/)[0] ?? fullName;
  return `${firstName}'s workspace`;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly rateLimit: RateLimitService,
    private readonly organizations: OrganizationsService,
    private readonly auditLog: AuditLogService,
  ) {}

  async register(input: RegisterInput, meta: RequestMeta): Promise<AuthResult> {
    await this.rateLimit.consume(
      `register:ip:${meta.ipAddress ?? 'unknown'}`,
      REGISTER_IP_LIMIT.hits,
      REGISTER_IP_LIMIT.windowSeconds,
    );
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (existing) {
      throw AppError.conflict('EMAIL_TAKEN', 'An account with this email already exists');
    }
    const passwordHash = await this.passwords.hash(input.password);
    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: { name: input.name, email: input.email, passwordHash },
        select: { id: true },
      });
      await this.organizations.createWithOwner(tx, created.id, workspaceName(input.name));
      return created;
    });
    const session = await this.sessions.create(user.id, meta);
    await this.auditLog.record({
      action: 'auth.registered',
      actorUserId: user.id,
      ipAddress: meta.ipAddress,
    });
    return { me: await this.me(user.id), session };
  }

  async login(input: LoginInput, meta: RequestMeta): Promise<AuthResult> {
    const emailKey = `login:email:${input.email}`;
    await this.rateLimit.consume(
      `login:ip:${meta.ipAddress ?? 'unknown'}`,
      LOGIN_IP_LIMIT.hits,
      LOGIN_IP_LIMIT.windowSeconds,
    );
    await this.rateLimit.consume(emailKey, LOGIN_EMAIL_LIMIT.hits, LOGIN_EMAIL_LIMIT.windowSeconds);

    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, passwordHash: true },
    });
    if (!user?.passwordHash) {
      await this.passwords.verifyAgainstDummy(input.password);
      throw invalidCredentials();
    }
    if (!(await this.passwords.verify(user.passwordHash, input.password))) {
      await this.auditLog.record({
        action: 'auth.login_failed',
        actorUserId: user.id,
        ipAddress: meta.ipAddress,
      });
      throw invalidCredentials();
    }

    await this.rateLimit.reset(emailKey);
    const session = await this.sessions.create(user.id, meta);
    await this.auditLog.record({
      action: 'auth.login',
      actorUserId: user.id,
      ipAddress: meta.ipAddress,
    });
    return { me: await this.me(user.id), session };
  }

  async logout(sessionId: string, userId: string): Promise<void> {
    await this.sessions.revoke(sessionId);
    await this.auditLog.record({ action: 'auth.logout', actorUserId: userId });
  }

  refresh(auth: AuthContext): Promise<IssuedSession> {
    return this.sessions.rotate(auth.sessionId);
  }

  async me(userId: string): Promise<MeResponse> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, isOperator: true },
    });
    if (!user) {
      throw AppError.unauthenticated();
    }
    const { isOperator, ...person } = user;
    const { graceMs, evidenceMs } = this.config.retention;
    return {
      user: person,
      operator: isOperator,
      organizations: await this.organizations.listForUser(userId),
      retention: { graceDays: graceMs / DAY_MS, evidenceDays: evidenceMs / DAY_MS },
    };
  }
}
