import { Module } from '@nestjs/common';
import { ComparisonService } from './comparison.service.js';

/** Audit history (P6-01), shared by the results API, reports and notifications. */
@Module({
  providers: [ComparisonService],
  exports: [ComparisonService],
})
export class HistoryModule {}
