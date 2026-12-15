import { Controller, Get, Module, Param, Query, StreamableFile, UseGuards } from '@nestjs/common';
import {
  type AuditModule,
  type ComparisonQuery,
  comparisonQuerySchema,
  idParamSchema,
  type ModuleResultsDto,
  moduleParamSchema,
  type RunComparisonDto,
  type RunResultsDto,
} from '@qa/core';
import { csvFile } from '../../common/http/csv.js';
import { CurrentOrg, type OrgContext } from '../../common/http/request-context.js';
import { ComparisonService } from '../history/comparison.service.js';
import { HistoryModule } from '../history/history.module.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { ResultsService } from './results.service.js';
import { UiCapturesController, UiCapturesService } from './ui-captures.controller.js';
import { UxResultsController, UxResultsService } from './ux-results.controller.js';

@Controller('test-runs/:runId/results')
@UseGuards(OrgGuard)
export class ResultsController {
  constructor(
    private readonly results: ResultsService,
    private readonly comparisons: ComparisonService,
  ) {}

  @Get()
  run(
    @CurrentOrg() org: OrgContext,
    @Param('runId', { schema: idParamSchema }) runId: string,
  ): Promise<RunResultsDto> {
    return this.results.runResults(org.organizationId, runId);
  }

  /** This audit against the previous finished one (or `?against=`), P6-01. */
  @Get('comparison')
  comparison(
    @CurrentOrg() org: OrgContext,
    @Param('runId', { schema: idParamSchema }) runId: string,
    @Query({ schema: comparisonQuerySchema }) query: ComparisonQuery,
  ): Promise<RunComparisonDto> {
    return this.comparisons.compare(org.organizationId, runId, query.against);
  }

  /** The module's checks of this audit as CSV (P6-04). */
  @Get(':module/export')
  async exportChecks(
    @CurrentOrg() org: OrgContext,
    @Param('runId', { schema: idParamSchema }) runId: string,
    @Param('module', { schema: moduleParamSchema }) module: AuditModule,
  ): Promise<StreamableFile> {
    const results = await this.results.moduleResults(org.organizationId, runId, module);
    async function* rows() {
      for (const check of results.executions) {
        yield [
          check.ruleId,
          check.area,
          check.title,
          check.severity,
          check.findingType,
          check.status,
          check.applicable,
          check.failed,
          check.findings,
          check.error,
          check.advisory,
        ];
      }
    }
    return csvFile(
      `${module.toLowerCase()}-checks.csv`,
      [
        'rule_id',
        'area',
        'check',
        'severity',
        'finding_type',
        'status',
        'checked',
        'failing',
        'issues',
        'error',
        'ai_advice',
      ],
      rows(),
    );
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
  imports: [OrganizationsModule, HistoryModule],
  controllers: [ResultsController, UiCapturesController, UxResultsController],
  providers: [ResultsService, UiCapturesService, UxResultsService],
  exports: [ResultsService],
})
export class ResultsModule {}
