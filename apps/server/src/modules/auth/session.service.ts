import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { CookieOptions } from 'express';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import type { AuthContext, RequestMeta } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/** Sliding expiry is refreshed at most this often to avoid a DB write on every request. */
const TOUCH_INTERVAL_MS = 10 * 60 * 1000;

export interface IssuedSession {
  token: string;
  expiresAt: Date;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Opaque, revocable sessions (DECISIONS D-013). Only the token hash is persisted. */
@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get cookieName(): string {
    // __Host- prefix pins the cookie to this host over HTTPS (no Domain, Path=/, Secure).
    return this.config.isProduction ? '__Host-qa_session' : 'qa_session';
  }

  get cookieOptions(): CookieOptions {
    return { httpOnly: true, secure: this.config.isProduction, sameSite: 'lax', path: '/' };
  }

  async create(userId: string, meta: RequestMeta): Promise<IssuedSession> {
    const token = newToken();
    const expiresAt = new Date(Date.now() + this.config.sessionTtlMs);
    await this.prisma.session.create({
      data: {
        userId,
        tokenHash: hashToken(token),
        expiresAt,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });
    return { token, expiresAt };
  }

  async validate(token: string): Promise<AuthContext | null> {
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { id: true, userId: true, expiresAt: true, lastUsedAt: true, revokedAt: true },
    });
    const now = Date.now();
    if (!session || session.revokedAt || session.expiresAt.getTime() <= now) {
      return null;
    }
    if (now - session.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: { lastUsedAt: new Date(now), expiresAt: new Date(now + this.config.sessionTtlMs) },
      });
    }
    return { userId: session.userId, sessionId: session.id };
  }

  /** Replaces the session token; the old token stops working immediately. */
  async rotate(sessionId: string): Promise<IssuedSession> {
    const token = newToken();
    const expiresAt = new Date(Date.now() + this.config.sessionTtlMs);
    await this.prisma.session.update({
      where: { id: sessionId },
      data: { tokenHash: hashToken(token), expiresAt, lastUsedAt: new Date() },
    });
    return { token, expiresAt };
  }

  /** Signs someone out everywhere, or everywhere else. */
  async revokeAll(userId: string, keepSessionId?: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { userId, revokedAt: null, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) },
      data: { revokedAt: new Date() },
    });
  }

  async revoke(sessionId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
