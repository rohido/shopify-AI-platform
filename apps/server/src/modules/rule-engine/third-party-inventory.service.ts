import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/**
 * The third-party domains a project's audits have seen (P11-04, D-060). The first audit that
 * records them is the baseline; later audits flag domains it lacked as new.
 */
@Injectable()
export class ThirdPartyInventoryService {
  constructor(private readonly prisma: PrismaService) {}

  /** When earlier audits first saw each domain, or null while there is no baseline. */
  async known(projectId: string, testRunId: string): Promise<Record<string, string> | null> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { thirdPartyBaselineRunId: true },
    });
    // A retried first audit is still the baseline, not an audit after it.
    const baseline = project?.thirdPartyBaselineRunId;
    if (!baseline || baseline === testRunId) {
      return null;
    }
    const rows = await this.prisma.thirdPartyHost.findMany({
      where: { projectId, firstSeenRunId: { not: testRunId } },
      select: { host: true, firstSeenAt: true },
    });
    return Object.fromEntries(rows.map((row) => [row.host, row.firstSeenAt.toISOString()]));
  }

  /** Records this audit's domains (again on a retry, harmlessly) and the baseline if none yet. */
  async record(
    organizationId: string,
    projectId: string,
    testRunId: string,
    hosts: readonly string[],
    now = new Date(),
  ): Promise<void> {
    await this.prisma.$transaction([
      ...hosts.map((host) =>
        this.prisma.thirdPartyHost.upsert({
          where: { projectId_host: { projectId, host } },
          create: {
            organizationId,
            projectId,
            host,
            firstSeenAt: now,
            firstSeenRunId: testRunId,
            lastSeenAt: now,
            lastSeenRunId: testRunId,
          },
          update: { lastSeenAt: now, lastSeenRunId: testRunId },
        }),
      ),
      this.prisma.project.updateMany({
        where: { id: projectId, thirdPartyBaselineRunId: null },
        data: { thirdPartyBaselineRunId: testRunId },
      }),
    ]);
  }
}
