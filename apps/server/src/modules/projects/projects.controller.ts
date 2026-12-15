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
  type CreateProjectInput,
  createProjectSchema,
  type DeletedProjectDto,
  idParamSchema,
  type ProjectDto,
  type ProjectOverviewDto,
  type ProjectVerificationDto,
  type UpdateProjectInput,
  updateProjectSchema,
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
import { OrgGuard } from '../organizations/org.guard.js';
import { ProjectsService } from './projects.service.js';
import { VerificationService } from './verification.service.js';

@Controller('projects')
@UseGuards(OrgGuard)
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly verificationService: VerificationService,
  ) {}

  @Get()
  list(@CurrentOrg() org: OrgContext): Promise<ProjectDto[]> {
    return this.projects.list(org.organizationId);
  }

  @Post()
  @MinRole('MEMBER')
  create(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: createProjectSchema }) body: CreateProjectInput,
    @ReqMeta() meta: RequestMeta,
  ): Promise<ProjectDto> {
    return this.projects.create(org, auth.userId, body, meta);
  }

  @Get(':projectId')
  get(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<ProjectDto> {
    return this.projects.get(org.organizationId, projectId);
  }

  @Get(':projectId/overview')
  overview(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<ProjectOverviewDto> {
    return this.projects.overview(org.organizationId, projectId);
  }

  @Get(':projectId/verification')
  verification(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<ProjectVerificationDto> {
    return this.verificationService.get(org.organizationId, projectId);
  }

  @Post(':projectId/verification/check')
  @MinRole('MEMBER')
  @HttpCode(200)
  checkVerification(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<ProjectVerificationDto> {
    return this.verificationService.check(org, auth.userId, projectId);
  }

  @Patch(':projectId')
  @MinRole('MEMBER')
  update(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Body({ schema: updateProjectSchema }) body: UpdateProjectInput,
  ): Promise<ProjectDto> {
    return this.projects.update(org, auth.userId, projectId, body);
  }

  @Delete(':projectId')
  @MinRole('ADMIN')
  @HttpCode(204)
  remove(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<void> {
    return this.projects.remove(org, auth.userId, projectId);
  }
}

/** Deleted projects until they are erased (D-076): admins can bring one back. */
@Controller('deleted-projects')
@UseGuards(OrgGuard)
@MinRole('ADMIN')
export class DeletedProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  list(@CurrentOrg() org: OrgContext): Promise<DeletedProjectDto[]> {
    return this.projects.deleted(org.organizationId);
  }

  @Post(':projectId/restore')
  @HttpCode(200)
  restore(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<ProjectDto> {
    return this.projects.restore(org, auth.userId, projectId);
  }
}
