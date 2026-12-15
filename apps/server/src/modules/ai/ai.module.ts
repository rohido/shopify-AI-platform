import { Module } from '@nestjs/common';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { IssuesModule } from '../issues/issues.module.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { AiBudgetService } from './ai-budget.service.js';
import { AiGatewayService } from './ai-gateway.service.js';
import { AiUsageService } from './ai-usage.service.js';
import { ContentReviewService } from './content-review.service.js';
import { DescriptionSuggestionController } from './description-suggestion.controller.js';
import { DescriptionSuggestionService } from './description-suggestion.service.js';
import { IssueExplanationController } from './issue-explanation.controller.js';
import { IssueExplanationService } from './issue-explanation.service.js';
import { LinkSuggestionService } from './link-suggestion.service.js';
import { LinkSuggestionsController } from './link-suggestions.controller.js';
import { LinkSuggestionsQueryService } from './link-suggestions-query.service.js';
import { RunSummaryHandler } from './run-summary.handler.js';
import { UxReviewService } from './ux-review.service.js';
import { VisualReviewService } from './visual-review.service.js';

/** The AI provider behind its cost controls (D-026, D-062, D-063), for the API and the worker. */
@Module({
  imports: [CrawlerNetworkModule, PlansModule],
  providers: [AiService, AiBudgetService, AiGatewayService],
  exports: [AiGatewayService],
})
export class AiCoreModule {}

/** API side: AI usage and budget (P12-02), "Explain" on issues, description suggestions (P12-03). */
@Module({
  imports: [OrganizationsModule, IssuesModule, PlansModule, AiCoreModule],
  controllers: [
    AiController,
    IssueExplanationController,
    DescriptionSuggestionController,
    LinkSuggestionsController,
  ],
  providers: [
    AiUsageService,
    IssueExplanationService,
    DescriptionSuggestionService,
    LinkSuggestionsQueryService,
  ],
})
export class AiModule {}

/**
 * Worker side (P12-03): the content review, linking suggestions, visual readings and UX review in
 * audits, and the audit summary.
 */
@Module({
  imports: [AiCoreModule],
  providers: [
    ContentReviewService,
    RunSummaryHandler,
    LinkSuggestionService,
    VisualReviewService,
    UxReviewService,
  ],
  exports: [
    ContentReviewService,
    RunSummaryHandler,
    LinkSuggestionService,
    VisualReviewService,
    UxReviewService,
  ],
})
export class AiWorkerModule {}
