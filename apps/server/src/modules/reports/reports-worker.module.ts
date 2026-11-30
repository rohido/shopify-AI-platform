import { Module } from '@nestjs/common';
import { BrowserAuditModule } from '../browser-audit/browser-audit.module.js';
import { ReportHandler } from './report.handler.js';
import { ReportModelModule } from './report-model.module.js';

/** Worker side of reports: PDF printing (P6-03). */
@Module({
  imports: [ReportModelModule, BrowserAuditModule],
  providers: [ReportHandler],
  exports: [ReportHandler],
})
export class ReportsWorkerModule {}
