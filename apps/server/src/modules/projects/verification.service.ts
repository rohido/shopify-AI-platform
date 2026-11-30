import { resolveTxt } from 'node:dns/promises';
import { Inject, Injectable } from '@nestjs/common';
import type { ProjectVerificationDto } from '@qa/core';
import { AppError } from '../../common/errors/app-error.js';
import type { OrgContext } from '../../common/http/request-context.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';

/** DNS TXT lookup, injectable so tests don't depend on real DNS. */
export type TxtResolver = (hostname: string) => Promise<string[][]>;
export const TXT_RESOLVER = Symbol('TXT_RESOLVER');
export const defaultTxtResolver: TxtResolver = (hostname) => resolveTxt(hostname);

/**
 * Domain ownership proof (DECISIONS D-002): a TXT record `qa-verify=<token>` on
 * `_qa-verify.<domain>` or on the domain itself. Verified projects get full crawl limits.
 */
@Injectable()
export class VerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    @Inject(TXT_RESOLVER) private readonly resolveTxtRecords: TxtResolver,
  ) {}

  async get(organizationId: string, projectId: string): Promise<ProjectVerificationDto> {
    const project = await this.load(organizationId, projectId);
    return this.toDto(project);
  }

  async check(
    org: OrgContext,
    actorUserId: string,
    projectId: string,
  ): Promise<ProjectVerificationDto> {
    const project = await this.load(org.organizationId, projectId);
    if (project.verificationStatus === 'VERIFIED') {
      return this.toDto(project);
    }
    const expected = `qa-verify=${project.verificationToken}`;
    for (const name of this.recordNames(project.normalizedDomain)) {
      const records = await this.resolveTxtRecords(name).catch(() => [] as string[][]);
      if (records.some((chunks) => chunks.join('').trim() === expected)) {
        const verified = await this.prisma.project.update({
          where: { id: projectId },
          data: {
            verificationStatus: 'VERIFIED',
            verificationMethod: 'DNS_TXT',
            verifiedAt: new Date(),
          },
          select: verificationSelect,
        });
        await this.auditLog.record({
          action: 'project.domain_verified',
          organizationId: org.organizationId,
          actorUserId,
          resourceType: 'project',
          resourceId: projectId,
          metadata: { method: 'DNS_TXT', record: name },
        });
        return this.toDto(verified);
      }
    }
    throw AppError.conflict(
      'VERIFICATION_FAILED',
      'TXT record not found yet. DNS changes can take a few minutes to propagate — try again shortly.',
    );
  }

  private recordNames(domain: string): string[] {
    return [`_qa-verify.${domain}`, domain];
  }

  private async load(organizationId: string, projectId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: verificationSelect,
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
    return project;
  }

  private toDto(project: VerificationRow): ProjectVerificationDto {
    return {
      status: project.verificationStatus,
      method: project.verificationMethod,
      verifiedAt: project.verifiedAt?.toISOString() ?? null,
      recordNames: this.recordNames(project.normalizedDomain),
      recordValue: `qa-verify=${project.verificationToken}`,
    };
  }
}

const verificationSelect = {
  normalizedDomain: true,
  verificationToken: true,
  verificationStatus: true,
  verificationMethod: true,
  verifiedAt: true,
} as const;

interface VerificationRow {
  normalizedDomain: string;
  verificationToken: string;
  verificationStatus: 'UNVERIFIED' | 'VERIFIED';
  verificationMethod: 'DNS_TXT' | 'SHOPIFY' | null;
  verifiedAt: Date | null;
}
