import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { type AiUsageDto, type UpdateAiBudgetInput, updateAiBudgetSchema } from '@qa/core';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { AiUsageService } from './ai-usage.service.js';

/** The workspace's AI spend this month; admins set its budget (P12-02). */
@Controller('organizations/:organizationId/ai')
@UseGuards(OrgGuard)
export class AiController {
  constructor(private readonly usage: AiUsageService) {}

  @Get('usage')
  get(@CurrentOrg() org: OrgContext): Promise<AiUsageDto> {
    return this.usage.usage(org.organizationId);
  }

  @Put('budget')
  @MinRole('ADMIN')
  updateBudget(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: updateAiBudgetSchema }) body: UpdateAiBudgetInput,
  ): Promise<AiUsageDto> {
    return this.usage.updateBudget(org.organizationId, auth.userId, body);
  }
}
