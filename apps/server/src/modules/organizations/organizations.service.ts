import { randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AddMemberInput,
  type CreateOrganizationInput,
  hasRole,
  type MemberDto,
  type MemberRole,
  type OrganizationDto,
  type UpdateMemberInput,
  type UpdateOrganizationInput,
} from '@qa/core';
import { AppError } from '../../common/errors/app-error.js';
import type { OrgContext, RequestMeta } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { PlansService } from '../plans/plans.service.js';

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const suffix = BigInt(`0x${randomBytes(4).toString('hex')}`).toString(36);
  return `${base || 'org'}-${suffix}`;
}

const memberSelect = {
  id: true,
  userId: true,
  role: true,
  createdAt: true,
  user: { select: { name: true, email: true } },
} as const;

type MemberRow = Prisma.OrganizationMemberGetPayload<{ select: typeof memberSelect }>;

function toMemberDto(row: MemberRow): MemberDto {
  return {
    id: row.id,
    userId: row.userId,
    name: row.user.name,
    email: row.user.email,
    role: row.role,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly plans: PlansService,
  ) {}

  async listForUser(userId: string): Promise<OrganizationDto[]> {
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId, organization: { status: 'ACTIVE' } },
      select: { role: true, organization: { select: { id: true, name: true, slug: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map(({ role, organization }) => ({ ...organization, role }));
  }

  /** Creates an organization with `userId` as OWNER inside the caller's transaction. */
  async createWithOwner(
    tx: Prisma.TransactionClient,
    userId: string,
    name: string,
  ): Promise<OrganizationDto> {
    const organization = await tx.organization.create({
      data: { name, slug: slugify(name), members: { create: { userId, role: 'OWNER' } } },
      select: { id: true, name: true, slug: true },
    });
    return { ...organization, role: 'OWNER' };
  }

  async create(
    userId: string,
    input: CreateOrganizationInput,
    meta: RequestMeta,
  ): Promise<OrganizationDto> {
    const organization = await this.prisma.$transaction((tx) =>
      this.createWithOwner(tx, userId, input.name),
    );
    await this.auditLog.record({
      action: 'organization.created',
      organizationId: organization.id,
      actorUserId: userId,
      resourceType: 'organization',
      resourceId: organization.id,
      ipAddress: meta.ipAddress,
    });
    return organization;
  }

  async get(org: OrgContext): Promise<OrganizationDto> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: org.organizationId },
      select: { id: true, name: true, slug: true },
    });
    if (!organization) {
      throw AppError.notFound('Organization');
    }
    return { ...organization, role: org.role };
  }

  async update(
    org: OrgContext,
    actorUserId: string,
    input: UpdateOrganizationInput,
  ): Promise<OrganizationDto> {
    const current = await this.get(org);
    if (current.name === input.name) {
      return current;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: org.organizationId },
        data: { name: input.name },
      });
      await this.auditLog.recordIn(tx, {
        action: 'organization.updated',
        organizationId: org.organizationId,
        actorUserId,
        resourceType: 'organization',
        resourceId: org.organizationId,
        metadata: { from: current.name, to: input.name },
      });
    });
    return { ...current, name: input.name };
  }

  async listMembers(organizationId: string): Promise<MemberDto[]> {
    const rows = await this.prisma.organizationMember.findMany({
      where: { organizationId },
      select: memberSelect,
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toMemberDto);
  }

  async addMember(org: OrgContext, actorUserId: string, input: AddMemberInput): Promise<MemberDto> {
    this.assertCanAssign(org.role, input.role);
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (!user) {
      throw new AppError(
        HttpStatus.NOT_FOUND,
        'USER_NOT_FOUND',
        'No account uses this email yet. Ask them to sign up first.',
      );
    }
    const existing = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId: org.organizationId, userId: user.id } },
      select: { id: true },
    });
    if (existing) {
      throw AppError.conflict('ALREADY_MEMBER', 'This person is already a member');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      await this.plans.assertRoomForMember(tx, org.organizationId, { invitations: true });
      return tx.organizationMember.create({
        data: { organizationId: org.organizationId, userId: user.id, role: input.role },
        select: memberSelect,
      });
    });
    await this.auditLog.record({
      action: 'organization.member_added',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'organization_member',
      resourceId: row.id,
      metadata: { userId: user.id, role: input.role },
    });
    return toMemberDto(row);
  }

  async updateMember(
    org: OrgContext,
    actorUserId: string,
    memberId: string,
    input: UpdateMemberInput,
  ): Promise<MemberDto> {
    const target = await this.findMember(org.organizationId, memberId);
    this.assertCanManage(org.role, target.role);
    this.assertCanAssign(org.role, input.role);
    if (target.role === 'OWNER' && input.role !== 'OWNER') {
      await this.assertNotLastOwner(org.organizationId);
    }
    const row = await this.prisma.organizationMember.update({
      where: { id: target.id },
      data: { role: input.role },
      select: memberSelect,
    });
    await this.auditLog.record({
      action: 'organization.member_role_changed',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'organization_member',
      resourceId: row.id,
      metadata: { userId: target.userId, from: target.role, to: input.role },
    });
    return toMemberDto(row);
  }

  async removeMember(org: OrgContext, actorUserId: string, memberId: string): Promise<void> {
    const target = await this.findMember(org.organizationId, memberId);
    this.assertCanManage(org.role, target.role);
    if (target.role === 'OWNER') {
      await this.assertNotLastOwner(org.organizationId);
    }
    await this.prisma.organizationMember.delete({ where: { id: target.id } });
    await this.auditLog.record({
      action: 'organization.member_removed',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'organization_member',
      resourceId: target.id,
      metadata: { userId: target.userId, role: target.role },
    });
  }

  private async findMember(
    organizationId: string,
    memberId: string,
  ): Promise<{ id: string; userId: string; role: MemberRole }> {
    const member = await this.prisma.organizationMember.findFirst({
      where: { id: memberId, organizationId },
      select: { id: true, userId: true, role: true },
    });
    if (!member) {
      throw AppError.notFound('Member');
    }
    return member;
  }

  /** Only owners may grant or hold the OWNER role. */
  private assertCanAssign(actorRole: MemberRole, role: MemberRole): void {
    if (role === 'OWNER' && actorRole !== 'OWNER') {
      throw AppError.forbidden('Only owners can grant the owner role');
    }
  }

  private assertCanManage(actorRole: MemberRole, targetRole: MemberRole): void {
    if (targetRole === 'OWNER' && actorRole !== 'OWNER') {
      throw AppError.forbidden('Only owners can change other owners');
    }
    if (!hasRole(actorRole, 'ADMIN')) {
      throw AppError.forbidden();
    }
  }

  private async assertNotLastOwner(organizationId: string): Promise<void> {
    const owners = await this.prisma.organizationMember.count({
      where: { organizationId, role: 'OWNER' },
    });
    if (owners <= 1) {
      throw AppError.conflict('LAST_OWNER', 'An organization needs at least one owner');
    }
  }
}
