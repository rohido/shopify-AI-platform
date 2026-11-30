import { Module } from '@nestjs/common';
import { HistoryModule } from '../history/history.module.js';
import { ReportModelService } from './report-model.service.js';

/** Report content, shared by the API (preview, share links) and the PDF worker. */
@Module({
  imports: [HistoryModule],
  providers: [ReportModelService],
  exports: [ReportModelService],
})
export class ReportModelModule {}
