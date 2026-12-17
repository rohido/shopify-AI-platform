import { Inject, Injectable, Logger } from '@nestjs/common';
import { QUEUES, reportJobPayloadSchema } from '@qa/core';
import { type Job, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { reportKey } from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { BrowserPool } from '../browser-audit/browser-pool.service.js';
import { renderReportHtml } from './report-html.js';
import { ReportModelService } from './report-model.service.js';

const FOOTER =
  '<div style="font-size:8px;width:100%;padding:0 12mm;color:#a1a1aa;display:flex;justify-content:space-between">' +
  '<span>QA Intelligence</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>';

/**
 * PDF reports (P6-03): Chromium prints the server-rendered report page — no PDF library. The page
 * runs with JavaScript off and every request refused, so it can only show the escaped HTML.
 */
@Injectable()
export class ReportHandler implements QueueHandler {
  readonly queue = QUEUES.reportGeneration;
  private readonly logger = new Logger(ReportHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly models: ReportModelService,
    private readonly browsers: BrowserPool,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  async handle(job: Job): Promise<void> {
    const { reportId } = reportJobPayloadSchema.parse(job.data);
    const report = await this.prisma.report.findUnique({
      where: { id: reportId },
      select: {
        id: true,
        organizationId: true,
        projectId: true,
        testRunId: true,
        scope: true,
        status: true,
      },
    });
    if (!report || report.status === 'COMPLETED') {
      return;
    }
    await this.prisma.report.update({
      where: { id: report.id },
      data: { status: 'RUNNING', error: null },
    });
    try {
      const html = renderReportHtml(
        await this.models.build(report.organizationId, report.testRunId, report.scope),
      );
      const pdf = await this.browsers.gate.turns.share(() => this.print(html));
      const storageKey = reportKey(report, report.id);
      await this.storage.put(storageKey, pdf, 'application/pdf');
      await this.prisma.report.update({
        where: { id: report.id },
        data: { status: 'COMPLETED', storageKey, sizeBytes: pdf.length, completedAt: new Date() },
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message.split('\n')[0]?.slice(0, 300) : 'Report failed';
      this.logger.warn({ err: error, reportId }, 'Report generation failed');
      const finalAttempt =
        error instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      await this.prisma.report.update({
        where: { id: report.id },
        data: finalAttempt
          ? { status: 'FAILED', error: message ?? 'Report failed' }
          : { status: 'PENDING' },
      });
      throw error;
    }
  }

  private async print(html: string): Promise<Buffer> {
    const browser = await this.browsers.get();
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      await context.route('**/*', (route) => route.abort());
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
      return await page.pdf({
        format: 'A4',
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: FOOTER,
        margin: { top: '14mm', bottom: '16mm', left: '12mm', right: '12mm' },
      });
    } finally {
      await context.close();
    }
  }
}
