import { Module } from '@nestjs/common';
import { CrawlerNetworkModule } from '../../common/crawler/crawler-network.module.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { AuditDesignsService } from './audit-designs.service.js';
import { DesignFilesService } from './design-files.service.js';
import { DesignReferencesController } from './design-references.controller.js';
import { DesignReferencesService } from './design-references.service.js';
import { DesignController, FigmaConnectionController } from './figma.controller.js';
import { FigmaApiService } from './figma-api.service.js';
import { FigmaConnectionService } from './figma-connection.service.js';
import { FigmaSyncHandler } from './figma-sync.handler.js';

/** API side: the workspace's Figma connection and each project's design files (D-056). */
@Module({
  imports: [OrganizationsModule, PlansModule, CrawlerNetworkModule],
  controllers: [FigmaConnectionController, DesignController, DesignReferencesController],
  providers: [FigmaApiService, FigmaConnectionService, DesignFilesService, DesignReferencesService],
})
export class FigmaModule {}

/** Worker side: reading design files from Figma, and the stored designs audits compare with. */
@Module({
  imports: [PlansModule, CrawlerNetworkModule],
  providers: [FigmaApiService, FigmaConnectionService, FigmaSyncHandler, AuditDesignsService],
  exports: [FigmaSyncHandler, AuditDesignsService],
})
export class FigmaWorkerModule {}
