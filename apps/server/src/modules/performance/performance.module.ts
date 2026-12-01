import { Module } from '@nestjs/common';
import { OrchestratorModule } from '../orchestrator/orchestrator.module.js';
import { RuleEngineModule } from '../rule-engine/rule-engine.module.js';
import {
  GOOGLE_PERFORMANCE_ENDPOINTS,
  GooglePerformanceClient,
  PERFORMANCE_ENDPOINTS,
} from './google-performance.client.js';
import { PerformanceAuditHandler } from './performance-audit.handler.js';

/** Worker side of page performance (P7-04). */
@Module({
  imports: [OrchestratorModule, RuleEngineModule],
  providers: [
    { provide: PERFORMANCE_ENDPOINTS, useValue: GOOGLE_PERFORMANCE_ENDPOINTS },
    GooglePerformanceClient,
    PerformanceAuditHandler,
  ],
  exports: [PerformanceAuditHandler],
})
export class PerformanceModule {}
