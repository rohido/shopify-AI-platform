import { Module } from '@nestjs/common';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { OrchestratorModule } from '../orchestrator/orchestrator.module.js';
import { DiscoveryHandler } from './discovery.handler.js';
import { LinkCheckCacheService } from './link-check-cache.service.js';
import { PagePersistenceService } from './page-persistence.service.js';

@Module({
  imports: [OrchestratorModule, CrawlerNetworkModule],
  providers: [DiscoveryHandler, PagePersistenceService, LinkCheckCacheService],
  exports: [DiscoveryHandler],
})
export class DiscoveryModule {}
