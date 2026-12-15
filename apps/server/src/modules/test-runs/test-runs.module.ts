import { Module } from '@nestjs/common';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { PlansModule } from '../plans/plans.module.js';
import { RunProgressModule } from '../run-progress/run-progress.module.js';
import { TestRunsController } from './test-runs.controller.js';
import { TestRunsService } from './test-runs.service.js';

@Module({
  imports: [OrganizationsModule, PlansModule, RunProgressModule],
  controllers: [TestRunsController],
  providers: [TestRunsService, OutboxService],
  exports: [TestRunsService],
})
export class TestRunsModule {}
