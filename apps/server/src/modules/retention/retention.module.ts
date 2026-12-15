import { Body, Controller, Delete, HttpCode, Module, UseGuards } from '@nestjs/common';
import { type DeleteOrganizationInput, deleteOrganizationSchema } from '@qa/core';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
} from '../../common/http/request-context.js';
import { BillingModule } from '../billing/billing.module.js';
import { OperationsWorkerModule } from '../operations/operations.module.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { TestRunsModule } from '../test-runs/test-runs.module.js';
import { ErasureService } from './erasure.service.js';
import { EvidenceRetentionService } from './evidence-retention.service.js';
import { MaintenanceHandler } from './maintenance.handler.js';
import { WorkspaceDeletionService } from './workspace-deletion.service.js';

/** Erasing for good: used by Shopify's webhooks and the nightly clean-up. */
@Module({ imports: [BillingModule], providers: [ErasureService], exports: [ErasureService] })
export class ErasureModule {}

/** Worker side: the nightly clean-up. */
@Module({
  imports: [ErasureModule, OperationsWorkerModule, TestRunsModule],
  providers: [EvidenceRetentionService, MaintenanceHandler],
  exports: [MaintenanceHandler],
})
export class MaintenanceModule {}

@Controller('organizations/:organizationId')
@UseGuards(OrgGuard)
export class WorkspaceDeletionController {
  constructor(private readonly deletion: WorkspaceDeletionService) {}

  @Delete()
  @MinRole('OWNER')
  @HttpCode(204)
  delete(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: deleteOrganizationSchema }) body: DeleteOrganizationInput,
  ): Promise<void> {
    return this.deletion.delete(org, auth.userId, body);
  }
}

@Module({
  imports: [BillingModule, OrganizationsModule, TestRunsModule],
  controllers: [WorkspaceDeletionController],
  providers: [WorkspaceDeletionService],
})
export class WorkspaceDeletionModule {}
