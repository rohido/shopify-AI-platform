import { Module } from '@nestjs/common';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { AiService } from './ai.service.js';

/** The AI provider (D-026) for the AI analysis jobs (Phase 12). */
@Module({
  imports: [CrawlerNetworkModule],
  providers: [AiService],
  exports: [AiService],
})
export class AiModule {}
