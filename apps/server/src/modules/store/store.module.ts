import { Module } from '@nestjs/common';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { OrchestratorModule } from '../orchestrator/orchestrator.module.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { ErasureModule } from '../retention/retention.module.js';
import { ShopifyAccessService } from './shopify-access.service.js';
import { ShopifyPublicController } from './shopify-public.controller.js';
import { ShopifyWebhookService } from './shopify-webhook.service.js';
import { StoreController } from './store.controller.js';
import { StoreConnectionService } from './store-connection.service.js';
import { StoreDataService } from './store-data.service.js';
import { StoreExportService } from './store-export.service.js';
import { StoreSyncHandler } from './store-sync.handler.js';
import { StoreSyncRequests } from './store-sync-requests.service.js';

/** API side: connect/disconnect, OAuth callback, webhooks, store data browser. */
@Module({
  imports: [OrganizationsModule, CrawlerNetworkModule, ErasureModule],
  controllers: [StoreController, ShopifyPublicController],
  providers: [
    ShopifyAccessService,
    StoreConnectionService,
    StoreDataService,
    StoreExportService,
    StoreSyncRequests,
    ShopifyWebhookService,
  ],
})
export class StoreModule {}

/** Worker side: the store sync queue handler. */
@Module({
  imports: [OrchestratorModule, CrawlerNetworkModule],
  providers: [ShopifyAccessService, StoreSyncRequests, StoreSyncHandler],
  exports: [StoreSyncHandler],
})
export class StoreSyncModule {}
