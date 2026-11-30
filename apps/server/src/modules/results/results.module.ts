import { Controller, Get, Module, Param, UseGuards } from '@nestjs/common';
import {
  type AuditModule,
  idParamSchema,
  type ModuleResultsDto,
  moduleParamSchema,
  type RunResultsDto,
} from '@qa/core';
import { CurrentOrg, type OrgContext } from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { ResultsService } from './results.service.js';
import { UiCapturesController, UiCapturesService } from './ui-captures.controller.js';
import { UxResultsController, UxResultsService } from './ux-results.controller.js';

@Controller('test-runs/:runId/results')
@UseGuards(OrgGuard)
export class ResultsController {
  constructor(private readonly results: ResultsService) {}

  @Get()
  run(
    @CurrentOrg() org: OrgContext,
    @Param('runId', { schema: idParamSchema }) runId: string,
  ): Promise<RunResultsDto> {
    return this.results.runResults(org.organizationId, runId);
  }

  @Get(':module')
  module(
    @CurrentOrg() org: OrgContext,
    @Param('runId', { schema: idParamSchema }) runId: string,
    @Param('module', { schema: moduleParamSchema }) module: AuditModule,
  ): Promise<ModuleResultsDto> {
    return this.results.moduleResults(org.organizationId, runId, module);
  }
}

@Module({
  imports: [OrganizationsModule],
  controllers: [ResultsController, UiCapturesController, UxResultsController],
  providers: [ResultsService, UiCapturesService, UxResultsService],
  exports: [ResultsService],
})
export class ResultsModule {}
