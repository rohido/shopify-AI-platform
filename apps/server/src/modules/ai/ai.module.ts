import { Module } from '@nestjs/common';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { AiBudgetService } from './ai-budget.service.js';
import { AiGatewayService } from './ai-gateway.service.js';
import { AiUsageService } from './ai-usage.service.js';
import { ContentReviewService } from './content-review.service.js';
import { RunSummaryHandler } from './run-summary.handler.js';

/** API side: the workspace's AI usage and budget (P12-02). */
@Module({
  imports: [OrganizationsModule],
  controllers: [AiController],
  providers: [AiUsageService],
})
export class AiModule {}

/** Worker side: the AI provider behind its cost controls (D-026, D-062, D-063). */
@Module({
  imports: [CrawlerNetworkModule],
  providers: [
    AiService,
    AiBudgetService,
    AiGatewayService,
    ContentReviewService,
    RunSummaryHandler,
  ],
  exports: [AiGatewayService, ContentReviewService, RunSummaryHandler],
})
export class AiWorkerModule {}
