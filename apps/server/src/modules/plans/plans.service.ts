import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { AuditModule, Plan } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';

export type WorkspacePlan = Plan & { id: string };

const MICRO_USD = 1_000_000;
const MICRO_USD_PER_CENT = 10_000;

export const planLimit = (message: string): AppError =>
  new AppError(HttpStatus.FORBIDDEN, 'PLAN_LIMIT', message);

/** `1 store`, `15 stores`. */
export const howMany = (value: number, one: string, many = `${one}s`): string =>
  `${value} ${value === 1 ? one : many}`;

const MODULE_NAMES: Record<AuditModule, string> = {
  SEO: 'SEO',
  SECURITY: 'Security',
  CONTENT: 'Content & store data',
  UI: 'UI',
  UX: 'UX',
};

/**
 * What each workspace's plan covers (P13-01, D-073). Plans come from configuration; a workspace
 * names one by id or runs on the deployment's default. Limits are checked where something is
 * added or started, never by taking away what a workspace already has.
 */
@Injectable()
export class PlansService {
  private readonly logger = new Logger(PlansService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

  async planOf(
    organizationId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<WorkspacePlan> {
    const org = await db.organization.findUnique({
      where: { id: organizationId },
      select: { plan: true },
    });
    if (!org) {
      throw AppError.notFound('Organization');
    }
    return this.byId(org.plan);
  }

  /** The plan with this id; a plan no longer configured falls back to the default. */
  byId(id: string | null): WorkspacePlan {
    const known = id === null ? undefined : this.config.plans[id];
    if (id !== null && known) {
      return { id, ...known };
    }
    if (id !== null) {
      this.logger.warn({ plan: id }, 'Unknown plan: the default plan applies');
    }
    const fallback = this.config.plans[this.config.defaultPlan];
    if (!fallback) {
      // Config loading refuses an unknown default; reaching this is a programming error.
      throw new Error(`No plan configured for ${this.config.defaultPlan}`);
    }
    return { id: this.config.defaultPlan, ...fallback };
  }

  /**
   * A workspace's monthly AI budget in micro-dollars: its own or the platform's default, and never
   * more than its plan allows.
   */
  aiBudgetMicroUsd(org: { plan: string | null; aiMonthlyBudgetCents: number | null }): number {
    const wanted =
      org.aiMonthlyBudgetCents === null
        ? this.config.ai.orgMonthlyBudgetMicroUsd
        : org.aiMonthlyBudgetCents * MICRO_USD_PER_CENT;
    const { aiBudgetUsd } = this.byId(org.plan);
    return aiBudgetUsd === null ? wanted : Math.min(wanted, Math.round(aiBudgetUsd * MICRO_USD));
  }

  /** Throws unless one more store fits; locks the workspace, so parallel requests can't both fit. */
  async assertRoomForStore(tx: Prisma.TransactionClient, organizationId: string): Promise<void> {
    const plan = await this.lockedPlan(tx, organizationId);
    if (plan.stores !== null && (await this.storesOf(tx, organizationId)) >= plan.stores) {
      throw planLimit(
        `Your ${plan.name} plan covers ${howMany(plan.stores, 'store')}. Archive or delete a store, or move to a bigger plan.`,
      );
    }
  }

  /**
   * Throws unless one more person fits: members and pending invitations when inviting, members
   * alone when an invitation is accepted (it was counted when it was sent). Locks the workspace.
   */
  async assertRoomForMember(
    tx: Prisma.TransactionClient,
    organizationId: string,
    { invitations }: { invitations: boolean },
  ): Promise<void> {
    const plan = await this.lockedPlan(tx, organizationId);
    if (plan.members === null) {
      return;
    }
    const [members, pending] = await Promise.all([
      tx.organizationMember.count({ where: { organizationId } }),
      invitations ? this.pendingInvitations(tx, organizationId) : 0,
    ]);
    if (members + pending >= plan.members) {
      throw planLimit(
        `The ${plan.name} plan covers ${howMany(plan.members, 'person', 'people')}. Remove someone or an open invitation, or move to a bigger plan.`,
      );
    }
  }

  /** Throws unless the plan covers every module asked for. */
  assertModules(plan: WorkspacePlan, modules: readonly AuditModule[]): void {
    const missing = modules.filter((module) => !plan.modules.includes(module));
    if (missing.length > 0) {
      const names = missing.map((module) => MODULE_NAMES[module]).join(', ');
      throw planLimit(
        `Your ${plan.name} plan doesn’t include ${names}. Leave ${missing.length === 1 ? 'it' : 'them'} out, or move to a bigger plan.`,
      );
    }
  }

  async assertFigma(organizationId: string): Promise<void> {
    const plan = await this.planOf(organizationId);
    if (!plan.figma) {
      throw planLimit(
        `Your ${plan.name} plan doesn’t include design comparison with Figma. Move to a bigger plan to use it.`,
      );
    }
  }

  storesOf(db: Prisma.TransactionClient, organizationId: string): Promise<number> {
    return db.project.count({ where: { organizationId, deletedAt: null, status: 'ACTIVE' } });
  }

  pendingInvitations(db: Prisma.TransactionClient, organizationId: string): Promise<number> {
    return db.invitation.count({
      where: { organizationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    });
  }

  /**
   * Puts a workspace (by id or slug) on a plan, or back on the default with null: for the
   * operator's `plan:set` command, and the billing provider later (P13-02).
   */
  async assign(workspace: string, planId: string | null): Promise<WorkspacePlan> {
    if (planId !== null && !this.config.plans[planId]) {
      throw new Error(
        `Unknown plan ${planId}; configured: ${Object.keys(this.config.plans).join(', ')}`,
      );
    }
    const isId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(workspace);
    const org = await this.prisma.organization.findFirst({
      where: isId ? { id: workspace } : { slug: workspace },
      select: { id: true, plan: true },
    });
    if (!org) {
      throw new Error(`No workspace with the id or slug ${workspace}`);
    }
    await this.prisma.organization.update({ where: { id: org.id }, data: { plan: planId } });
    await this.auditLog.record({
      action: 'organization.plan_changed',
      organizationId: org.id,
      resourceType: 'organization',
      resourceId: org.id,
      metadata: { from: org.plan, to: planId },
    });
    return this.byId(planId);
  }

  private async lockedPlan(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<WorkspacePlan> {
    const [org] = await tx.$queryRaw<{ plan: string | null }[]>`
      SELECT plan FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
    if (!org) {
      throw AppError.notFound('Organization');
    }
    return this.byId(org.plan);
  }
}
