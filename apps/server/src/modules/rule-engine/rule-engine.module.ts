import { Module } from '@nestjs/common';
import type { ContentJobType } from '@qa/engine';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { AiWorkerModule } from '../ai/ai.module.js';
import { OrchestratorModule } from '../orchestrator/orchestrator.module.js';
import {
  CONTENT_AUDIT_HANDLERS,
  CONTENT_JOB_QUEUES,
  ContentAuditHandler,
  ContentAuditService,
} from './content-audit.service.js';
import { CrawlInputLoader } from './crawl-input.loader.js';
import { DomainBlocklistService } from './domain-blocklist.service.js';
import { FileProbeService } from './file-probe.service.js';
import { ImageProbeService, MEDIA_CDN, SHOPIFY_MEDIA_CDN } from './image-probe.service.js';
import { IssueRecorder } from './issue-recorder.service.js';
import { LoginProbeService } from './login-probe.service.js';
import { PlatformDomainProbe } from './platform-domain.probe.js';
import { RuleAuditService } from './rule-audit.service.js';
import { ScriptScannerService } from './script-scanner.service.js';
import { SecretScannerService } from './secret-scanner.service.js';
import { SecurityAuditHandler } from './security-audit.handler.js';
import { SeoAuditHandler } from './seo-audit.handler.js';
import { StoreInputLoader } from './store-input.loader.js';
import { StoreOfferLoader } from './store-offer.loader.js';
import { StorefrontAuditHandler } from './storefront-audit.handler.js';
import { StorefrontInputLoader } from './storefront-input.loader.js';
import { ThirdPartyInventoryService } from './third-party-inventory.service.js';
import { ThirdPartySizeService } from './third-party-size.service.js';
import { TransportProbeService } from './transport-probe.service.js';

/** Worker side of the rule-based modules: SEO, Security, the Content sub-modules and the storefront reconciliation. */
@Module({
  imports: [OrchestratorModule, CrawlerNetworkModule, AiWorkerModule],
  providers: [
    CrawlInputLoader,
    StoreInputLoader,
    StoreOfferLoader,
    StorefrontInputLoader,
    PlatformDomainProbe,
    IssueRecorder,
    RuleAuditService,
    SecretScannerService,
    ScriptScannerService,
    FileProbeService,
    LoginProbeService,
    ThirdPartyInventoryService,
    DomainBlocklistService,
    ThirdPartySizeService,
    TransportProbeService,
    { provide: MEDIA_CDN, useValue: SHOPIFY_MEDIA_CDN },
    ImageProbeService,
    ContentAuditService,
    SeoAuditHandler,
    SecurityAuditHandler,
    StorefrontAuditHandler,
    {
      provide: CONTENT_AUDIT_HANDLERS,
      useFactory: (service: ContentAuditService) =>
        (Object.keys(CONTENT_JOB_QUEUES) as ContentJobType[]).map(
          (jobType) => new ContentAuditHandler(jobType, service),
        ),
      inject: [ContentAuditService],
    },
  ],
  exports: [
    SeoAuditHandler,
    SecurityAuditHandler,
    StorefrontAuditHandler,
    CONTENT_AUDIT_HANDLERS,
    IssueRecorder,
    RuleAuditService,
  ],
})
export class RuleEngineModule {}
