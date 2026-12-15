import { createHash, randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type {
  ChangePasswordInput,
  DeleteAccountInput,
  ForgotPasswordInput,
  ResetPasswordInput,
  UpdateAccountInput,
} from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import type { AuthContext, RequestMeta } from '../../common/http/request-context.js';
import { MailService } from '../../common/mail/mail.module.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { RedisService } from '../../common/redis/redis.module.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { passwordChangedEmail, passwordResetEmail } from '../notifications/email-templates.js';
import { PasswordService } from './password.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { SessionService } from './session.service.js';

const RESET_LINK_MINUTES = 60;
/** Wrong guesses at one's own password, with a session that may be someone else's by now. */
const PASSWORD_LIMIT = { hits: 5, windowSeconds: 15 * 60 };
const RESET_EMAIL_LIMIT = { hits: 3, windowSeconds: 60 * 60 };
const RESET_IP_LIMIT = { hits: 20, windowSeconds: 60 * 60 };

const resetKey = (userId: string) => `qa:password-reset:${userId}`;
const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

/** Someone's own account (P13-11, D-081): name, password, and deleting it. */
@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly rateLimit: RateLimitService,
    private readonly mail: MailService,
    private readonly auditLog: AuditLogService,
  ) {}

  async rename(userId: string, { name }: UpdateAccountInput): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { name } });
  }

  /** Every other session ends: whoever else knew the old password is out. */
  async changePassword(
    { userId, sessionId }: AuthContext,
    { currentPassword, newPassword }: ChangePasswordInput,
    meta: RequestMeta,
  ): Promise<void> {
    await this.assertPassword(userId, currentPassword, 'currentPassword');
    await this.setPassword(userId, newPassword, sessionId);
    await this.auditLog.record({
      action: 'auth.password_changed',
      actorUserId: userId,
      ipAddress: meta.ipAddress,
    });
  }

  /** Answers the same whether or not the address has an account. */
  async forgotPassword({ email }: ForgotPasswordInput, meta: RequestMeta): Promise<void> {
    await this.limit(`password-reset:ip:${meta.ipAddress ?? 'unknown'}`, RESET_IP_LIMIT);
    await this.limit(`password-reset:email:${email}`, RESET_EMAIL_LIMIT);
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (user) {
      // Not waited for: how long the answer takes would tell that there is an account.
      void this.sendResetLink(user.id, email).catch((error: unknown) =>
        this.logger.error({ err: error }, 'A password reset email could not be sent'),
      );
    }
  }

  private async sendResetLink(userId: string, email: string): Promise<void> {
    const secret = randomBytes(32).toString('base64url');
    // One link per account: a new one replaces the last.
    await this.redis.client.set(
      resetKey(userId),
      hashSecret(secret),
      'EX',
      RESET_LINK_MINUTES * 60,
    );
    await this.mail.send('PASSWORD_RESET', null, {
      to: [email],
      ...passwordResetEmail({
        // After the #, so the token never reaches a server's log.
        url: `${this.config.webOrigin}/reset-password#${userId}.${secret}`,
        minutes: RESET_LINK_MINUTES,
      }),
    });
  }

  async resetPassword({ token, password }: ResetPasswordInput, meta: RequestMeta): Promise<void> {
    await this.limit(`password-reset:ip:${meta.ipAddress ?? 'unknown'}`, RESET_IP_LIMIT);
    const [userId = '', secret = ''] = token.split('.');
    const key = resetKey(userId);
    const isValid =
      (await this.redis.client.get(key)) === hashSecret(secret) &&
      // Only one of two requests at once removes it.
      (await this.redis.client.del(key)) === 1;
    if (!isValid) {
      throw new AppError(
        HttpStatus.GONE,
        'CONFLICT',
        'This link has expired or was already used. Ask for a new one.',
      );
    }
    await this.setPassword(userId, password);
    await this.auditLog.record({
      action: 'auth.password_reset',
      actorUserId: userId,
      ipAddress: meta.ipAddress,
    });
  }

  private async setPassword(
    userId: string,
    password: string,
    keepSessionId?: string,
  ): Promise<void> {
    const { email } = await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await this.passwords.hash(password) },
      select: { email: true },
    });
    await this.sessions.revokeAll(userId, keepSessionId);
    await this.rateLimit.reset(`login:email:${email}`);
    await this.mail
      .send('PASSWORD_CHANGED', null, {
        to: [email],
        ...passwordChangedEmail({
          resetUrl: `${this.config.webOrigin}/forgot-password`,
          supportEmail: this.config.supportEmail,
        }),
      })
      .catch((error: unknown) =>
        this.logger.warn({ err: error }, 'A password change email could not be sent'),
      );
  }

  /**
   * Erases the account at once. What a workspace did stays with it: its audit log keeps the entries,
   * now from a deleted account.
   */
  async delete({ userId }: AuthContext, { password }: DeleteAccountInput): Promise<void> {
    await this.assertPassword(userId, password, 'password');
    await this.prisma.$transaction(async (tx) => {
      // Locked, so that two owners leaving at once can't both count on the other one staying.
      await tx.$queryRaw`
        SELECT id FROM organizations WHERE id IN (
          SELECT organization_id FROM organization_members WHERE user_id = ${userId}::uuid
        ) ORDER BY id FOR UPDATE`;
      const { email, memberships } = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          email: true,
          memberships: {
            where: { organization: { status: 'ACTIVE' } },
            select: {
              id: true,
              role: true,
              organizationId: true,
              organization: {
                select: {
                  name: true,
                  members: {
                    where: { role: 'OWNER', userId: { not: userId } },
                    select: { id: true },
                    take: 1,
                  },
                },
              },
            },
          },
        },
      });
      const onlyOwnerOf = memberships
        .filter(({ role, organization }) => role === 'OWNER' && organization.members.length === 0)
        .map(({ organization }) => organization.name);
      if (onlyOwnerOf.length > 0) {
        throw AppError.conflict(
          'LAST_OWNER',
          `You’re the only owner of ${onlyOwnerOf.join(', ')}. Delete ${onlyOwnerOf.length === 1 ? 'it' : 'them'} in Settings, or make someone else an owner first.`,
        );
      }
      for (const { id, role, organizationId } of memberships) {
        await this.auditLog.recordIn(tx, {
          action: 'organization.member_removed',
          organizationId,
          actorUserId: userId,
          resourceType: 'organization_member',
          resourceId: id,
          metadata: { userId, role },
        });
      }
      await this.eraseTraces(tx, userId, email);
      await tx.user.delete({ where: { id: userId } });
    });
    await this.auditLog.record({ action: 'auth.account_deleted', actorUserId: userId });
  }

  /** Where the person's address or network is kept outside their own rows. */
  private async eraseTraces(
    tx: Prisma.TransactionClient,
    userId: string,
    email: string,
  ): Promise<void> {
    await tx.auditLog.updateMany({ where: { actorUserId: userId }, data: { ipAddress: null } });
    await tx.emailMessage.deleteMany({ where: { to: { equals: [email] } } });
    await tx.invitation.deleteMany({ where: { email, acceptedAt: { not: null } } });
    await tx.$executeRaw`
      UPDATE project_notifications SET emails = array_remove(emails, ${email})
      WHERE ${email} = ANY(emails)`;
  }

  private async assertPassword(userId: string, password: string, field: string): Promise<void> {
    const key = `password:user:${userId}`;
    await this.limit(key, PASSWORD_LIMIT);
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { passwordHash: true },
    });
    if (!user.passwordHash || !(await this.passwords.verify(user.passwordHash, password))) {
      const message = 'That isn’t your password';
      throw AppError.validation([{ path: field, message }], message);
    }
    await this.rateLimit.reset(key);
  }

  private limit(key: string, { hits, windowSeconds }: typeof PASSWORD_LIMIT): Promise<void> {
    return this.rateLimit.consume(key, hits, windowSeconds);
  }
}
