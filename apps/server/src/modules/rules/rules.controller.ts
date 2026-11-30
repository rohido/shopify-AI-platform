import { Body, Controller, Delete, Get, HttpCode, Param, Put, UseGuards } from '@nestjs/common';
import {
  idParamSchema,
  type ProjectRuleDto,
  type RuleCatalogDto,
  type RuleOverride,
  ruleIdParamSchema,
  ruleOverrideSchema,
} from '@qa/core';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { RuleSettingsService } from './rule-settings.service.js';

/** The rule catalogue and each project's rule settings (P4-01). */
@Controller()
@UseGuards(OrgGuard)
export class RulesController {
  constructor(private readonly settings: RuleSettingsService) {}

  @Get('rules')
  catalog(): RuleCatalogDto[] {
    return this.settings.catalog();
  }

  @Get('projects/:projectId/rules')
  list(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<ProjectRuleDto[]> {
    return this.settings.list(org.organizationId, projectId);
  }

  @Put('projects/:projectId/rules/:ruleId')
  @MinRole('MEMBER')
  update(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('ruleId', { schema: ruleIdParamSchema }) ruleId: string,
    @Body({ schema: ruleOverrideSchema }) body: RuleOverride,
  ): Promise<ProjectRuleDto> {
    return this.settings.update(org.organizationId, auth.userId, projectId, ruleId, body);
  }

  @Delete('projects/:projectId/rules/:ruleId')
  @HttpCode(204)
  @MinRole('MEMBER')
  async reset(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('ruleId', { schema: ruleIdParamSchema }) ruleId: string,
  ): Promise<void> {
    await this.settings.reset(org.organizationId, auth.userId, projectId, ruleId);
  }
}
