import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  DESIGN_IMAGE_TYPES,
  type DesignedPageType,
  type DesignScreenshotQuery,
  designedPageTypeSchema,
  designScreenshotQuerySchema,
  idParamSchema,
  type ProjectDesignDto,
  type SetDesignFrameInput,
  type SetDesignPageInput,
  setDesignFrameSchema,
  setDesignPageSchema,
  viewportNameSchema,
} from '@qa/core';
import type { Request } from 'express';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { readBody } from '../../common/http/read-body.js';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import type { FrameImageVariant } from './design-files.service.js';
import { DesignReferencesService } from './design-references.service.js';

const variantSchema = z.enum(['full', 'thumb']);

/** What each kind of page is compared with, per screen size (P10-02). */
@Controller('projects/:projectId/design')
@UseGuards(OrgGuard)
export class DesignReferencesController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly references: DesignReferencesService,
  ) {}

  @Post('references/suggestions')
  @HttpCode(200)
  @MinRole('MEMBER')
  applySuggestions(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<ProjectDesignDto> {
    return this.references.applySuggestions(org.organizationId, auth.userId, projectId);
  }

  @Put('references/:pageType/:viewport')
  @MinRole('MEMBER')
  setFrame(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('pageType', { schema: designedPageTypeSchema }) pageType: DesignedPageType,
    @Param('viewport', { schema: viewportNameSchema }) viewport: string,
    @Body({ schema: setDesignFrameSchema }) body: SetDesignFrameInput,
  ): Promise<ProjectDesignDto> {
    return this.references.setFrame(
      org.organizationId,
      auth.userId,
      { projectId, pageType, viewport },
      body.frameId,
    );
  }

  /** The picture itself is the body (PNG, JPEG or WebP). */
  @Put('references/:pageType/:viewport/screenshot')
  @MinRole('MEMBER')
  async setScreenshot(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('pageType', { schema: designedPageTypeSchema }) pageType: DesignedPageType,
    @Param('viewport', { schema: viewportNameSchema }) viewport: string,
    @Query({ schema: designScreenshotQuerySchema }) query: DesignScreenshotQuery,
    @Req() request: Request,
  ): Promise<ProjectDesignDto> {
    return this.references.setScreenshot(
      org.organizationId,
      auth.userId,
      { projectId, pageType, viewport },
      query.name,
      await readBody(request, DESIGN_IMAGE_TYPES, this.config.designScreenshotMaxBytes),
    );
  }

  @Delete('references/:pageType/:viewport')
  @MinRole('MEMBER')
  remove(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('pageType', { schema: designedPageTypeSchema }) pageType: DesignedPageType,
    @Param('viewport', { schema: viewportNameSchema }) viewport: string,
  ): Promise<ProjectDesignDto> {
    return this.references.remove(org.organizationId, auth.userId, {
      projectId,
      pageType,
      viewport,
    });
  }

  @Put('pages/:pageType')
  @MinRole('MEMBER')
  setPage(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('pageType', { schema: designedPageTypeSchema }) pageType: DesignedPageType,
    @Body({ schema: setDesignPageSchema }) body: SetDesignPageInput,
  ): Promise<ProjectDesignDto> {
    return this.references.setPage(org.organizationId, { projectId, pageType }, body.pageUrl);
  }

  /** WebP; `<img>` can't send headers, so the org may come as `?organizationId=`. */
  @Get('references/:referenceId/image/:variant')
  async image(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('referenceId', { schema: idParamSchema }) referenceId: string,
    @Param('variant', { schema: variantSchema }) variant: FrameImageVariant,
  ): Promise<StreamableFile> {
    const body = await this.references.image(org.organizationId, projectId, referenceId, variant);
    return new StreamableFile(body, {
      type: 'image/webp',
      disposition: 'inline',
      length: body.length,
    });
  }
}
