import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  type AuditScheduleDto,
  type AuditScheduleInput,
  auditScheduleSchema,
  idParamSchema,
  type NotificationSettingsDto,
  type NotificationSettingsInput,
  notificationSettingsSchema,
  type ProjectScheduleDto,
} from '@qa/core';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { AutomationService } from './automation.service.js';

/** A project's audit schedule and email notifications (P6-05). */
@Controller('projects/:projectId')
@UseGuards(OrgGuard)
export class AutomationController {
  constructor(private readonly automation: AutomationService) {}

  @Get('schedule')
  async schedule(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<ProjectScheduleDto> {
    return { schedule: await this.automation.schedule(org.organizationId, projectId) };
  }

  @Put('schedule')
  @MinRole('MEMBER')
  saveSchedule(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Body({ schema: auditScheduleSchema }) body: AuditScheduleInput,
  ): Promise<AuditScheduleDto> {
    return this.automation.saveSchedule(org.organizationId, auth.userId, projectId, body);
  }

  @Delete('schedule')
  @HttpCode(204)
  @MinRole('MEMBER')
  async removeSchedule(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<void> {
    await this.automation.removeSchedule(org.organizationId, auth.userId, projectId);
  }

  @Get('notifications')
  notifications(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<NotificationSettingsDto> {
    return this.automation.notifications(org.organizationId, projectId);
  }

  @Put('notifications')
  @MinRole('MEMBER')
  saveNotifications(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Body({ schema: notificationSettingsSchema }) body: NotificationSettingsInput,
  ): Promise<NotificationSettingsDto> {
    return this.automation.saveNotifications(org.organizationId, auth.userId, projectId, body);
  }
}

@Module({
  imports: [OrganizationsModule, PlansModule],
  controllers: [AutomationController],
  providers: [AutomationService],
})
export class AutomationModule {}
