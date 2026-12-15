import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  type AddMemberInput,
  addMemberSchema,
  type CreateOrganizationInput,
  createOrganizationSchema,
  idParamSchema,
  type MemberDto,
  type OrganizationDto,
  type UpdateMemberInput,
  type UpdateOrganizationInput,
  updateMemberSchema,
  updateOrganizationSchema,
} from '@qa/core';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
  ReqMeta,
  type RequestMeta,
} from '../../common/http/request-context.js';
import { OrgGuard } from './org.guard.js';
import { OrganizationsService } from './organizations.service.js';

@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Get()
  list(@CurrentAuth() auth: AuthContext): Promise<OrganizationDto[]> {
    return this.organizations.listForUser(auth.userId);
  }

  @Post()
  create(
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: createOrganizationSchema }) body: CreateOrganizationInput,
    @ReqMeta() meta: RequestMeta,
  ): Promise<OrganizationDto> {
    return this.organizations.create(auth.userId, body, meta);
  }

  @Get(':organizationId')
  @UseGuards(OrgGuard)
  get(@CurrentOrg() org: OrgContext): Promise<OrganizationDto> {
    return this.organizations.get(org);
  }

  @Patch(':organizationId')
  @UseGuards(OrgGuard)
  @MinRole('ADMIN')
  update(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: updateOrganizationSchema }) body: UpdateOrganizationInput,
  ): Promise<OrganizationDto> {
    return this.organizations.update(org, auth.userId, body);
  }

  @Get(':organizationId/members')
  @UseGuards(OrgGuard)
  listMembers(@CurrentOrg() org: OrgContext): Promise<MemberDto[]> {
    return this.organizations.listMembers(org.organizationId);
  }

  @Post(':organizationId/members')
  @UseGuards(OrgGuard)
  @MinRole('ADMIN')
  addMember(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: addMemberSchema }) body: AddMemberInput,
  ): Promise<MemberDto> {
    return this.organizations.addMember(org, auth.userId, body);
  }

  @Patch(':organizationId/members/:memberId')
  @UseGuards(OrgGuard)
  @MinRole('ADMIN')
  updateMember(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('memberId', { schema: idParamSchema }) memberId: string,
    @Body({ schema: updateMemberSchema }) body: UpdateMemberInput,
  ): Promise<MemberDto> {
    return this.organizations.updateMember(org, auth.userId, memberId, body);
  }

  @Delete(':organizationId/members/:memberId')
  @UseGuards(OrgGuard)
  @MinRole('ADMIN')
  @HttpCode(204)
  removeMember(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('memberId', { schema: idParamSchema }) memberId: string,
  ): Promise<void> {
    return this.organizations.removeMember(org, auth.userId, memberId);
  }
}
