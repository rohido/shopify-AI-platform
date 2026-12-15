import { Module } from '@nestjs/common';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { AiWorkerModule } from '../ai/ai.module.js';
import { FigmaWorkerModule } from '../figma/figma.module.js';
import { OrchestratorModule } from '../orchestrator/orchestrator.module.js';
import { RuleEngineModule } from '../rule-engine/rule-engine.module.js';
import { BrowserPool } from './browser-pool.service.js';
import { DesignComparisonService } from './design-comparison.service.js';
import { MenuLoader } from './menu.loader.js';
import { StorefrontSessionService } from './storefront-session.service.js';
import { UiAuditHandler } from './ui-audit.handler.js';
import { UxAuditHandler } from './ux-audit.handler.js';
import { VariantProductsLoader } from './variant-products.loader.js';

/** Worker side of the browser modules: UI Basic and UX Basic. */
@Module({
  imports: [
    OrchestratorModule,
    CrawlerNetworkModule,
    RuleEngineModule,
    AiWorkerModule,
    FigmaWorkerModule,
  ],
  providers: [
    BrowserPool,
    StorefrontSessionService,
    DesignComparisonService,
    UiAuditHandler,
    UxAuditHandler,
    VariantProductsLoader,
    MenuLoader,
  ],
  exports: [UiAuditHandler, UxAuditHandler, BrowserPool, StorefrontSessionService],
})
export class BrowserAuditModule {}
