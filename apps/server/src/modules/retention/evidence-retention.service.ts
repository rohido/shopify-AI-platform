import { Inject, Injectable } from '@nestjs/common';
import { TERMINAL_RUN_STATUSES } from '@qa/core';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import {
  type AuditRef,
  auditPrefix,
  CAPTURE_FILES,
  captureKey,
} from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';

/** Audits handled per query; the night's job goes on until none is left. */
const BATCH = 200;

/**
 * How long audits keep what they saw (P13-10, D-076). Scores, checks and issues stay with the
 * project; files and page details of old audits go, except what is still in use: the latest
 * audit of each module, and the screenshots new audits are compared with.
 */
@Injectable()
export class EvidenceRetentionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  /** Copies of pages are only read while their audit runs; returns how many audits lost theirs. */
  async expirePageCopies(before: Date): Promise<number> {
    return this.drain(
      () => this.prisma.$queryRaw<AuditRef[]>`
        SELECT r.id AS "testRunId", r.project_id AS "projectId"
        FROM test_runs r
        WHERE r.status::text = ANY(${[...TERMINAL_RUN_STATUSES]})
          AND r.completed_at < ${before}
          AND EXISTS (
            SELECT 1 FROM page_snapshots s
            WHERE s.test_run_id = r.id AND s.html_storage_key IS NOT NULL
          )
        ORDER BY r.completed_at
        LIMIT ${BATCH}`,
      async (audit) => {
        await this.storage.deletePrefix(auditPrefix('html', audit));
        await this.prisma.pageSnapshot.updateMany({
          where: { testRunId: audit.testRunId },
          data: { htmlStorageKey: null },
        });
      },
    );
  }

  /** Screenshots, recordings, reports and page details of audits that ended before `before`. */
  async expireEvidence(before: Date): Promise<number> {
    return this.drain(
      () => this.prisma.$queryRaw<AuditRef[]>`
        SELECT r.id AS "testRunId", r.project_id AS "projectId"
        FROM test_runs r
        WHERE r.status::text = ANY(${[...TERMINAL_RUN_STATUSES]})
          AND r.completed_at < ${before}
          AND r.evidence_removed_at IS NULL
          AND r.id NOT IN (
            SELECT DISTINCT ON (latest.project_id, module) latest.id
            FROM test_runs latest, unnest(latest.modules) AS module
            WHERE latest.status IN ('COMPLETED', 'PARTIAL')
            ORDER BY latest.project_id, module, latest.created_at DESC
          )
        ORDER BY r.completed_at
        LIMIT ${BATCH}`,
      (audit) => this.removeEvidence(audit),
    );
  }

  private async removeEvidence(audit: AuditRef): Promise<void> {
    const { testRunId } = audit;
    await this.removeCaptures(audit);
    for (const kind of ['html', 'journeys', 'reports'] as const) {
      await this.storage.deletePrefix(auditPrefix(kind, audit));
    }
    await this.prisma.$transaction([
      this.prisma.uxTestResult.updateMany({
        where: { testRunId },
        data: { screenshotKey: null, videoKey: null },
      }),
      this.prisma.report.deleteMany({ where: { testRunId } }),
      this.prisma.pageSnapshot.deleteMany({ where: { testRunId } }),
      this.prisma.testRun.update({
        where: { id: testRunId },
        data: { evidenceRemovedAt: new Date() },
      }),
    ]);
  }

  /** A capture that is a visual baseline keeps its screenshot, however old it is. */
  private async removeCaptures(audit: AuditRef): Promise<void> {
    const { testRunId, projectId } = audit;
    const captures = await this.prisma.uiCapture.findMany({
      where: { testRunId, screenshotKey: { not: null } },
      select: { id: true },
    });
    const baselines = await this.prisma.visualBaseline.findMany({
      where: { projectId, captureId: { in: captures.map(({ id }) => id) } },
      select: { captureId: true },
    });
    const kept = new Set(baselines.map(({ captureId }) => captureId));
    if (kept.size === 0) {
      await this.storage.deletePrefix(auditPrefix('captures', audit));
    } else {
      await this.storage.delete(
        captures
          .filter(({ id }) => !kept.has(id))
          .flatMap(({ id }) => CAPTURE_FILES.map((file) => captureKey(audit, id, file))),
      );
    }
    await this.prisma.uiCapture.updateMany({
      where: { testRunId, id: { notIn: [...kept] } },
      data: {
        screenshotKey: null,
        thumbnailKey: null,
        diffKey: null,
        designKey: null,
        designDiffKey: null,
      },
    });
  }

  /** One audit after another until a batch comes back short; returns how many there were. */
  private async drain(
    next: () => Promise<AuditRef[]>,
    remove: (audit: AuditRef) => Promise<void>,
  ): Promise<number> {
    let done = 0;
    for (;;) {
      const audits = await next();
      for (const audit of audits) {
        await remove(audit);
        done += 1;
      }
      if (audits.length < BATCH) {
        return done;
      }
    }
  }
}
