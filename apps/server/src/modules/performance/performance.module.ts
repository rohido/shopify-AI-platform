import { Module } from '@nestjs/common';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { BrowserAuditModule } from '../browser-audit/browser-audit.module.js';
import { OrchestratorModule } from '../orchestrator/orchestrator.module.js';
import { RuleEngineModule } from '../rule-engine/rule-engine.module.js';
import {
  GOOGLE_PERFORMANCE_ENDPOINTS,
  GooglePerformanceClient,
  PERFORMANCE_ENDPOINTS,
} from './google-performance.client.js';
import { LocalLighthouseService } from './local-lighthouse.service.js';
import { PerformanceAuditHandler } from './performance-audit.handler.js';

/** Worker side of page performance (P7-04), with the local Lighthouse fallback (P7-06). */
@Module({
  imports: [OrchestratorModule, RuleEngineModule, CrawlerNetworkModule, BrowserAuditModule],
  providers: [
    { provide: PERFORMANCE_ENDPOINTS, useValue: GOOGLE_PERFORMANCE_ENDPOINTS },
    GooglePerformanceClient,
    LocalLighthouseService,
    PerformanceAuditHandler,
  ],
  exports: [PerformanceAuditHandler],
})
export class PerformanceModule {}
