import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  type CreateInvitationInput,
  createInvitationSchema,
  type InvitationDto,
  type InvitationPreviewDto,
  idParamSchema,
  tokenParamSchema,
} from '@qa/core';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
  Public,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { InvitationsService } from './invitations.service.js';

@Controller('organizations/:organizationId/invitations')
@UseGuards(OrgGuard)
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post()
  @MinRole('ADMIN')
  create(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: createInvitationSchema }) body: CreateInvitationInput,
  ): Promise<InvitationDto> {
    return this.invitations.create(org.organizationId, auth.userId, body);
  }

  @Get()
  @MinRole('ADMIN')
  list(@CurrentOrg() org: OrgContext): Promise<InvitationDto[]> {
    return this.invitations.list(org.organizationId);
  }

  @Delete(':invitationId')
  @HttpCode(204)
  @MinRole('ADMIN')
  async revoke(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('invitationId', { schema: idParamSchema }) invitationId: string,
  ): Promise<void> {
    await this.invitations.revoke(org.organizationId, auth.userId, invitationId);
  }
}

/** What an invitee sees and does: the preview is public, accepting needs an account. */
@Controller('invitations/:token')
export class InvitationAcceptController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  @Public()
  preview(
    @Param('token', { schema: tokenParamSchema }) token: string,
  ): Promise<InvitationPreviewDto> {
    return this.invitations.preview(token);
  }

  @Post('accept')
  @HttpCode(200)
  accept(
    @CurrentAuth() auth: AuthContext,
    @Param('token', { schema: tokenParamSchema }) token: string,
  ): Promise<{ organizationId: string }> {
    return this.invitations.accept(token, auth.userId);
  }
}

@Module({
  imports: [OrganizationsModule, PlansModule],
  controllers: [InvitationsController, InvitationAcceptController],
  providers: [InvitationsService],
})
export class InvitationsModule {}
