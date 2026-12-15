import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  type AddFigmaFileInput,
  addFigmaFileSchema,
  type ConnectFigmaInput,
  connectFigmaSchema,
  type FigmaConnectionDto,
  type FigmaFileDto,
  idParamSchema,
  type ProjectDesignDto,
  type SelectFigmaFramesInput,
  selectFigmaFramesSchema,
} from '@qa/core';
import { z } from 'zod';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { DesignFilesService, type FrameImageVariant } from './design-files.service.js';
import { DesignReferencesService } from './design-references.service.js';
import { FigmaConnectionService } from './figma-connection.service.js';

const variantSchema = z.enum(['full', 'thumb']);

/** The workspace's Figma account. Its token reaches every project's designs → ADMIN. */
@Controller('organizations/:organizationId/figma')
@UseGuards(OrgGuard)
export class FigmaConnectionController {
  constructor(private readonly connections: FigmaConnectionService) {}

  @Get()
  get(@CurrentOrg() org: OrgContext): Promise<FigmaConnectionDto | null> {
    return this.connections.get(org.organizationId);
  }

  @Put()
  @MinRole('ADMIN')
  connect(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: connectFigmaSchema }) body: ConnectFigmaInput,
  ): Promise<FigmaConnectionDto> {
    return this.connections.connect(org.organizationId, auth.userId, body);
  }

  @Delete()
  @HttpCode(204)
  @MinRole('ADMIN')
  async disconnect(@CurrentOrg() org: OrgContext, @CurrentAuth() auth: AuthContext): Promise<void> {
    await this.connections.disconnect(org.organizationId, auth.userId);
  }
}

/** A project's design files and frames (P10-01): which files is ADMIN, the rest MEMBER. */
@Controller('projects/:projectId/design')
@UseGuards(OrgGuard)
export class DesignController {
  constructor(
    private readonly design: DesignFilesService,
    private readonly references: DesignReferencesService,
  ) {}

  @Get()
  overview(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<ProjectDesignDto> {
    return this.references.overview(org.organizationId, projectId);
  }

  @Post('files')
  @MinRole('ADMIN')
  addFile(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Body({ schema: addFigmaFileSchema }) body: AddFigmaFileInput,
  ): Promise<FigmaFileDto> {
    return this.design.addFile(org.organizationId, auth.userId, projectId, body);
  }

  @Post('files/:fileId/sync')
  @HttpCode(202)
  @MinRole('MEMBER')
  sync(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('fileId', { schema: idParamSchema }) fileId: string,
  ): Promise<FigmaFileDto> {
    return this.design.sync(org.organizationId, projectId, fileId);
  }

  @Put('files/:fileId/frames')
  @MinRole('MEMBER')
  selectFrames(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('fileId', { schema: idParamSchema }) fileId: string,
    @Body({ schema: selectFigmaFramesSchema }) body: SelectFigmaFramesInput,
  ): Promise<FigmaFileDto> {
    return this.design.selectFrames(org.organizationId, projectId, fileId, body);
  }

  @Delete('files/:fileId')
  @HttpCode(204)
  @MinRole('ADMIN')
  async removeFile(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('fileId', { schema: idParamSchema }) fileId: string,
  ): Promise<void> {
    await this.design.removeFile(org.organizationId, auth.userId, projectId, fileId);
  }

  /** WebP render; `<img>` can't send headers, so the org may come as `?organizationId=`. */
  @Get('frames/:frameId/image/:variant')
  async frameImage(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('frameId', { schema: idParamSchema }) frameId: string,
    @Param('variant', { schema: variantSchema }) variant: FrameImageVariant,
  ): Promise<StreamableFile> {
    const body = await this.design.frameImage(org.organizationId, projectId, frameId, variant);
    return new StreamableFile(body, {
      type: 'image/webp',
      disposition: 'inline',
      length: body.length,
    });
  }
}
