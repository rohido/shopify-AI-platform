import { Module } from '@nestjs/common';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { OrchestratorModule } from '../orchestrator/orchestrator.module.js';
import { RuleEngineModule } from '../rule-engine/rule-engine.module.js';
import { BrowserPool } from './browser-pool.service.js';
import { UiAuditHandler } from './ui-audit.handler.js';

/** Worker side of the browser modules (UI Basic now, UX Basic with P5-06). */
@Module({
  imports: [OrchestratorModule, CrawlerNetworkModule, RuleEngineModule],
  providers: [BrowserPool, UiAuditHandler],
  exports: [UiAuditHandler],
})
export class BrowserAuditModule {}
