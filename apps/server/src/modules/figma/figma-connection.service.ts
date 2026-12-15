import { Injectable } from '@nestjs/common';
import type { ConnectFigmaInput, FigmaConnectionDto } from '@qa/core';
import type { FigmaUser } from '@qa/figma';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { PlansService } from '../plans/plans.service.js';
import { connectionSelect, toConnectionDto } from './figma.mapper.js';
import { FigmaApiService, figmaRequestError } from './figma-api.service.js';

/**
 * The workspace's Figma account (D-056): one personal access token for all its projects, checked
 * with Figma when it is given, encrypted at rest and never handed back.
 */
@Injectable()
export class FigmaConnectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
    private readonly api: FigmaApiService,
    private readonly auditLog: AuditLogService,
    private readonly plans: PlansService,
  ) {}

  async get(organizationId: string): Promise<FigmaConnectionDto | null> {
    const row = await this.prisma.figmaConnection.findUnique({
      where: { organizationId },
      select: connectionSelect,
    });
    return row ? toConnectionDto(row) : null;
  }

  async connect(
    organizationId: string,
    userId: string,
    input: ConnectFigmaInput,
  ): Promise<FigmaConnectionDto> {
    await this.plans.assertFigma(organizationId);
    let user: FigmaUser;
    try {
      user = await this.api.with(input.token, (figma) => figma.me());
    } catch (error) {
      throw figmaRequestError(error, 'token');
    }
    const values = {
      tokenEncrypted: this.secrets.encrypt(input.token),
      figmaUserId: user.id,
      handle: user.handle,
      status: 'ACTIVE' as const,
      statusMessage: null,
      connectedById: userId,
      connectedAt: new Date(),
    };
    const row = await this.prisma.figmaConnection.upsert({
      where: { organizationId },
      create: { organizationId, ...values },
      update: values,
      select: connectionSelect,
    });
    await this.auditLog.record({
      action: 'figma.connected',
      organizationId,
      actorUserId: userId,
      resourceType: 'organization',
      resourceId: organizationId,
      metadata: { handle: user.handle },
    });
    return toConnectionDto(row);
  }

  /** Forgets the token; design files keep their frames for comparison (audits never call Figma). */
  async disconnect(organizationId: string, userId: string): Promise<void> {
    const { count } = await this.prisma.figmaConnection.deleteMany({ where: { organizationId } });
    if (count === 0) {
      throw AppError.notFound('Figma connection');
    }
    await this.auditLog.record({
      action: 'figma.disconnected',
      organizationId,
      actorUserId: userId,
      resourceType: 'organization',
      resourceId: organizationId,
    });
  }

  /** The token to call Figma with; refuses when there is none Figma still takes. */
  async activeToken(organizationId: string): Promise<string> {
    const row = await this.prisma.figmaConnection.findUnique({
      where: { organizationId },
      select: { tokenEncrypted: true, status: true },
    });
    if (row?.status !== 'ACTIVE') {
      throw AppError.conflict(
        'FIGMA_NOT_CONNECTED',
        row ? 'Figma refused the workspace’s token: connect Figma again' : 'Connect Figma first',
      );
    }
    return this.secrets.decrypt(row.tokenEncrypted);
  }

  /** Figma refused the token: the workspace has to give a new one. */
  async markInvalid(organizationId: string, message: string): Promise<void> {
    await this.prisma.figmaConnection.updateMany({
      where: { organizationId },
      data: { status: 'INVALID', statusMessage: message },
    });
  }
}
