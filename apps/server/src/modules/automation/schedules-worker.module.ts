import { Module } from '@nestjs/common';
import { TestRunsModule } from '../test-runs/test-runs.module.js';
import { ScheduleHandler } from './schedule.handler.js';

/** Worker side of scheduled audits (P6-05). */
@Module({
  imports: [TestRunsModule],
  providers: [ScheduleHandler],
  exports: [ScheduleHandler],
})
export class SchedulesWorkerModule {}
