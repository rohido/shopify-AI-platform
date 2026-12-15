import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { CreateInvitationInput, InvitationDto, InvitationPreviewDto } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import { MailService } from '../../common/mail/mail.module.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { invitationEmail } from '../notifications/email-templates.js';
import { PlansService } from '../plans/plans.service.js';
import { hashToken } from '../reports/reports.service.js';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Email invitations to an organization (P6-07): a single-use 256-bit token (only its hash is
 * stored), bound to the invited address, valid for seven days, revocable by admins.
 */
@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly auditLog: AuditLogService,
    private readonly plans: PlansService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(
    organizationId: string,
    actorUserId: string,
    input: CreateInvitationInput,
  ): Promise<InvitationDto> {
    const member = await this.prisma.organizationMember.findFirst({
      where: { organizationId, user: { email: input.email } },
      select: { id: true },
    });
    if (member) {
      throw AppError.conflict('CONFLICT', 'This person is already a member');
    }
    const [organization, inviter] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { name: true },
      }),
      this.prisma.user.findUnique({ where: { id: actorUserId }, select: { name: true } }),
    ]);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    const invitation = await this.prisma.$transaction(async (tx) => {
      // A new invitation replaces any pending one for the same address.
      await tx.invitation.updateMany({
        where: { organizationId, email: input.email, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.plans.assertRoomForMember(tx, organizationId, { invitations: true });
      return tx.invitation.create({
        data: {
          organizationId,
          email: input.email,
          role: input.role,
          tokenHash: hashToken(token),
          invitedById: actorUserId,
          expiresAt,
        },
      });
    });
    try {
      await this.mail.send('INVITATION', organizationId, {
        to: [input.email],
        ...invitationEmail({
          organizationName: organization.name,
          inviterName: inviter?.name ?? null,
          role: input.role,
          url: `${this.config.webOrigin}/invite/${token}`,
          expiresAt,
        }),
      });
    } catch (error) {
      this.logger.warn({ err: error, organizationId }, 'Invitation email failed');
      await this.prisma.invitation.update({
        where: { id: invitation.id },
        data: { revokedAt: new Date() },
      });
      throw new AppError(
        HttpStatus.BAD_GATEWAY,
        'INTERNAL_ERROR',
        'The invitation email could not be sent. Try again.',
      );
    }
    await this.auditLog.record({
      action: 'invitation.created',
      organizationId,
      actorUserId,
      resourceType: 'organization',
      resourceId: organizationId,
      metadata: { invitationId: invitation.id, role: input.role },
    });
    return {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt.toISOString(),
      createdAt: invitation.createdAt.toISOString(),
      invitedBy: inviter?.name ?? null,
    };
  }

  async list(organizationId: string): Promise<InvitationDto[]> {
    const rows = await this.prisma.invitation.findMany({
      where: { organizationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    const inviters = new Map(
      (
        await this.prisma.user.findMany({
          where: { id: { in: rows.flatMap((row) => (row.invitedById ? [row.invitedById] : [])) } },
          select: { id: true, name: true },
        })
      ).map((user) => [user.id, user.name]),
    );
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      invitedBy: row.invitedById ? (inviters.get(row.invitedById) ?? null) : null,
    }));
  }

  async revoke(organizationId: string, actorUserId: string, invitationId: string): Promise<void> {
    const result = await this.prisma.invitation.updateMany({
      where: { id: invitationId, organizationId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) {
      throw AppError.notFound('Invitation');
    }
    await this.auditLog.record({
      action: 'invitation.revoked',
      organizationId,
      actorUserId,
      resourceType: 'organization',
      resourceId: organizationId,
      metadata: { invitationId },
    });
  }

  async preview(token: string): Promise<InvitationPreviewDto> {
    const invitation = await this.active(token);
    return {
      organizationName: invitation.organization.name,
      email: invitation.email,
      role: invitation.role,
      expired: invitation.expiresAt <= new Date(),
    };
  }

  async accept(token: string, userId: string): Promise<{ organizationId: string }> {
    const invitation = await this.active(token);
    if (invitation.expiresAt <= new Date()) {
      throw new AppError(
        HttpStatus.GONE,
        'CONFLICT',
        'This invitation has expired. Ask for a new one.',
      );
    }
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true },
    });
    if (user.email !== invitation.email) {
      throw new AppError(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        `This invitation is for ${invitation.email}. Sign in with that address to accept it.`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.invitation.updateMany({
        where: { id: invitation.id, acceptedAt: null, revokedAt: null },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw AppError.notFound('Invitation');
      }
      const existing = await tx.organizationMember.findFirst({
        where: { organizationId: invitation.organizationId, userId },
        select: { id: true },
      });
      if (!existing) {
        await this.plans.assertRoomForMember(tx, invitation.organizationId, { invitations: false });
        await tx.organizationMember.create({
          data: { organizationId: invitation.organizationId, userId, role: invitation.role },
        });
      }
    });
    await this.auditLog.record({
      action: 'invitation.accepted',
      organizationId: invitation.organizationId,
      actorUserId: userId,
      resourceType: 'organization',
      resourceId: invitation.organizationId,
      metadata: { invitationId: invitation.id, role: invitation.role },
    });
    return { organizationId: invitation.organizationId };
  }

  /** Unknown, revoked and accepted tokens, and a deleted workspace's, all look the same from outside. */
  private async active(token: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { organization: { select: { name: true, status: true } } },
    });
    if (
      !invitation ||
      invitation.revokedAt ||
      invitation.acceptedAt ||
      invitation.organization.status !== 'ACTIVE'
    ) {
      throw AppError.notFound('Invitation');
    }
    return invitation;
  }
}
