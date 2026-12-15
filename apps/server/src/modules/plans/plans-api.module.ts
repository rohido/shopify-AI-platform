import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import type { PlanUsageDto } from '@qa/core';
import { CurrentOrg, type OrgContext } from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { PlansModule } from './plans.module.js';
import { UsageService } from './usage.service.js';

/** What the workspace's plan covers and this month's use, for every member (P13-01). */
@Controller('organizations/:organizationId/plan')
@UseGuards(OrgGuard)
export class PlansController {
  constructor(private readonly usage: UsageService) {}

  @Get()
  get(@CurrentOrg() org: OrgContext): Promise<PlanUsageDto> {
    return this.usage.overview(org.organizationId);
  }
}

@Module({ imports: [OrganizationsModule, PlansModule], controllers: [PlansController] })
export class PlansApiModule {}
