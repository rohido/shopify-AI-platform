import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuditAction } from './audit-actions.js';

export interface AuditEntry {
  action: AuditAction;
  organizationId?: string | null;
  actorUserId?: string | null;
  resourceType?: string;
  resourceId?: string;
  metadata?: Prisma.InputJsonObject;
  ipAddress?: string | null;
}

/** Append-only trail of security-relevant actions (PRD AUTH-008). */
@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** After the fact: an entry that can't be written is logged and never fails the action. */
  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.recordIn(this.prisma, entry);
    } catch (error) {
      this.logger.error({ err: error, action: entry.action }, 'Failed to write audit log');
    }
  }

  /** With the action, in its transaction: one doesn't happen without the other. */
  async recordIn(db: Prisma.TransactionClient, entry: AuditEntry): Promise<void> {
    await db.auditLog.create({
      data: {
        action: entry.action,
        organizationId: entry.organizationId ?? null,
        actorUserId: entry.actorUserId ?? null,
        resourceType: entry.resourceType ?? null,
        resourceId: entry.resourceId ?? null,
        ipAddress: entry.ipAddress ?? null,
        ...(entry.metadata ? { metadata: entry.metadata } : {}),
      },
    });
  }
}
