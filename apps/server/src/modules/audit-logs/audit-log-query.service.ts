import { Inject, Injectable } from '@nestjs/common';
import {
  type AuditLogEntryDto,
  type AuditLogPersonDto,
  type AuditLogQuery,
  type Paginated,
  SYSTEM_ACTOR,
} from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { batches } from '../../common/http/csv.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DAY_MS } from '../../common/time/day.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AUDIT_ACTIONS, actionsIn, isAuditAction } from './audit-actions.js';
import { type AuditNames, detailOf, parseMetadata } from './audit-log-details.js';

const entrySelect = {
  id: true,
  createdAt: true,
  action: true,
  actorUserId: true,
  resourceType: true,
  resourceId: true,
  metadata: true,
} as const satisfies Prisma.AuditLogSelect;
type EntryRow = Prisma.AuditLogGetPayload<{ select: typeof entrySelect }>;

interface Person {
  name: string;
  email: string | null;
}
const DELETED_ACCOUNT: Person = { name: 'Deleted account', email: null };

const unique = (ids: (string | null | undefined)[]): string[] => [
  ...new Set(ids.filter((id) => typeof id === 'string')),
];

/**
 * What happened in a workspace, for its admins (PRD AUTH-008, D-074). Members' own sign-ins are
 * recorded without a workspace and stay out: a person can belong to several.
 */
@Injectable()
export class AuditLogQueryService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
  ) {}

  async list(organizationId: string, query: AuditLogQuery): Promise<Paginated<AuditLogEntryDto>> {
    const where = this.where(organizationId, query);
    const [total, rows] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        select: entrySelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return {
      items: await this.describe(organizationId, rows),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Everyone with an entry in the log, by name. */
  async people(organizationId: string): Promise<AuditLogPersonDto[]> {
    const actors = await this.prisma.auditLog.findMany({
      where: { organizationId, actorUserId: { not: null } },
      distinct: ['actorUserId'],
      select: { actorUserId: true },
    });
    const ids = unique(actors.map((row) => row.actorUserId));
    const people = await this.usersById(ids);
    return ids
      .map((id) => ({ id, ...(people.get(id) ?? DELETED_ACCOUNT) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  }

  /** Every matching entry as CSV rows, newest first, streamed batch by batch. */
  async *exportRows(organizationId: string, query: AuditLogQuery): AsyncGenerator<unknown[]> {
    const where = this.where(organizationId, query);
    // Ids are UUIDv7, so their order is the order in time.
    const source = batches((afterId, take) =>
      this.prisma.auditLog.findMany({
        where,
        select: entrySelect,
        orderBy: { id: 'desc' },
        take,
        ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
      }),
    );
    for await (const rows of source) {
      for (const entry of await this.describe(organizationId, rows)) {
        yield [
          entry.at,
          entry.actor?.name ?? SYSTEM_ACTOR,
          entry.actor?.email,
          entry.area,
          entry.action,
          entry.title,
          entry.detail,
        ];
      }
    }
  }

  private where(organizationId: string, query: AuditLogQuery): Prisma.AuditLogWhereInput {
    return {
      organizationId,
      ...(query.area ? { action: { in: actionsIn(query.area) } } : {}),
      ...(query.actor ? { actorUserId: query.actor === SYSTEM_ACTOR ? null : query.actor } : {}),
      ...(query.days ? { createdAt: { gte: new Date(Date.now() - query.days * DAY_MS) } } : {}),
    };
  }

  private async describe(organizationId: string, rows: EntryRow[]): Promise<AuditLogEntryDto[]> {
    // Who acted, and members acted on.
    const people = await this.usersById(
      unique(rows.flatMap((row) => [row.actorUserId, parseMetadata(row.metadata).userId])),
    );
    const names = await this.names(organizationId, rows, people);
    return rows.map((row) => {
      const { action } = row;
      const known = isAuditAction(action);
      return {
        id: row.id,
        at: row.createdAt.toISOString(),
        action,
        area: known ? AUDIT_ACTIONS[action].area : null,
        title: known ? AUDIT_ACTIONS[action].title : action,
        detail: known ? detailOf({ ...row, action }, names) : null,
        actor: row.actorUserId ? (people.get(row.actorUserId) ?? DELETED_ACCOUNT) : null,
      };
    });
  }

  private async usersById(ids: string[]): Promise<Map<string, Person>> {
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, email: true },
    });
    return new Map(users.map(({ id, name, email }) => [id, { name, email }]));
  }

  private async names(
    organizationId: string,
    rows: EntryRow[],
    people: ReadonlyMap<string, Person>,
  ): Promise<AuditNames> {
    const ids = (type: string) =>
      unique(rows.map((row) => (row.resourceType === type ? row.resourceId : null)));
    const metadata = rows.map((row) => parseMetadata(row.metadata));
    const [members, projects, runs, invitations] = await Promise.all([
      this.prisma.organizationMember.findMany({
        where: { organizationId, id: { in: ids('organization_member') } },
        select: { id: true, user: { select: { name: true } } },
      }),
      this.prisma.project.findMany({
        where: {
          organizationId,
          id: { in: unique([...ids('project'), ...metadata.map((data) => data.projectId)]) },
        },
        select: { id: true, name: true },
      }),
      this.prisma.testRun.findMany({
        where: { organizationId, id: { in: ids('test_run') } },
        select: { id: true, project: { select: { name: true } } },
      }),
      this.prisma.invitation.findMany({
        where: { organizationId, id: { in: unique(metadata.map((data) => data.invitationId)) } },
        select: { id: true, email: true },
      }),
    ]);
    return {
      people: new Map([...people].map(([id, person]) => [id, person.name])),
      members: new Map(members.map(({ id, user }) => [id, user.name])),
      projects: new Map(projects.map(({ id, name }) => [id, name])),
      runs: new Map(runs.map(({ id, project }) => [id, project.name])),
      invitations: new Map(invitations.map(({ id, email }) => [id, email])),
      plan: (id) => (id === null ? 'the default' : (this.config.plans[id]?.name ?? id)),
    };
  }
}
