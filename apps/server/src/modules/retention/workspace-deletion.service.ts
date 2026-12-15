import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DeleteOrganizationInput } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import type { OrgContext } from '../../common/http/request-context.js';
import { MailService } from '../../common/mail/mail.module.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { after } from '../../common/time/day.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { BillingService } from '../billing/billing.service.js';
import { workspaceDeletedEmail } from '../notifications/email-templates.js';
import { TestRunsService } from '../test-runs/test-runs.service.js';

/**
 * An owner deletes the workspace (P13-10, D-076): it closes at once for everyone, its audits stop,
 * and the nightly clean-up erases it after the grace period. Until then the operator can bring it
 * back (`workspace:restore`), so everyone who runs it is told by email.
 */
@Injectable()
export class WorkspaceDeletionService {
  private readonly logger = new Logger(WorkspaceDeletionService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly testRuns: TestRunsService,
    private readonly auditLog: AuditLogService,
    private readonly mail: MailService,
    private readonly billing: BillingService,
  ) {}

  async delete(
    org: OrgContext,
    actorUserId: string,
    input: DeleteOrganizationInput,
  ): Promise<void> {
    const { organizationId } = org;
    const workspace = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: {
        name: true,
        members: {
          where: { role: { in: ['OWNER', 'ADMIN'] } },
          select: { userId: true, user: { select: { name: true, email: true } } },
        },
      },
    });
    if (input.name !== workspace.name) {
      const message = `Type the workspace’s name exactly: ${workspace.name}`;
      throw AppError.validation([{ path: 'name', message }], message);
    }
    await this.testRuns.cancelRunning(org, actorUserId);
    const deletedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: organizationId },
        data: { status: 'SUSPENDED', deletedAt },
      });
      await this.auditLog.recordIn(tx, {
        action: 'organization.deleted',
        organizationId,
        actorUserId,
        resourceType: 'organization',
        resourceId: organizationId,
      });
    });
    await this.billing.workspaceDeleted(organizationId);
    const actor = workspace.members.find(({ userId }) => userId === actorUserId);
    await this.tell(
      organizationId,
      workspace.members.map(({ user }) => user.email),
      workspaceDeletedEmail({
        organizationName: workspace.name,
        deletedBy: actor?.user.name ?? 'An owner',
        erasedAfter: after(deletedAt, this.config.retention.graceMs),
        supportEmail: this.config.supportEmail,
      }),
    );
  }

  /** One email each, so nobody reads the others' addresses; a failed one doesn't undo anything. */
  private async tell(
    organizationId: string,
    addresses: string[],
    email: ReturnType<typeof workspaceDeletedEmail>,
  ): Promise<void> {
    for (const address of addresses) {
      await this.mail
        .send('WORKSPACE_DELETED', organizationId, { to: [address], ...email })
        .catch((error: unknown) =>
          this.logger.warn({ err: error, organizationId }, 'Deletion email failed'),
        );
    }
  }
}
