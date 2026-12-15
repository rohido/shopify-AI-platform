import { Module } from '@nestjs/common';
import { PlansModule } from '../plans/plans.module.js';
import { RunProgressModule } from '../run-progress/run-progress.module.js';
import { ModuleJobRunner } from './module-job.runner.js';
import { OrchestratorHandler } from './orchestrator.handler.js';
import { RunLifecycleService } from './run-lifecycle.service.js';

@Module({
  imports: [PlansModule, RunProgressModule],
  providers: [OrchestratorHandler, RunLifecycleService, ModuleJobRunner],
  exports: [OrchestratorHandler, ModuleJobRunner, RunLifecycleService],
})
export class OrchestratorModule {}
