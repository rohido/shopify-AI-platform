import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  type CreatedShareLinkDto,
  type CreateReportInput,
  type CreateShareLinkInput,
  createReportSchema,
  createShareLinkSchema,
  idParamSchema,
  type ReportDto,
  type ReportScopeQuery,
  reportScopeQuerySchema,
  type ShareLinkDto,
  tokenParamSchema,
} from '@qa/core';
import type { Response } from 'express';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
  Public,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { ReportsService } from './reports.service.js';

/** Report pages carry no scripts and load nothing: the policy enforces it even if escaping slipped. */
const REPORT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

function htmlHeaders(res: Response, framing: 'self' | 'none'): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', `${REPORT_CSP}; frame-ancestors '${framing}'`);
  res.setHeader('X-Frame-Options', framing === 'self' ? 'SAMEORIGIN' : 'DENY');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'private, no-store');
}

@Controller()
@UseGuards(OrgGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Post('test-runs/:testRunId/reports')
  @MinRole('MEMBER')
  create(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
    @Body({ schema: createReportSchema }) body: CreateReportInput,
  ): Promise<ReportDto> {
    return this.reports.create(org.organizationId, auth.userId, testRunId, body.scope);
  }

  @Get('test-runs/:testRunId/reports')
  list(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<ReportDto[]> {
    return this.reports.list(org.organizationId, testRunId);
  }

  @Get('reports/:reportId/download')
  async download(
    @CurrentOrg() org: OrgContext,
    @Param('reportId', { schema: idParamSchema }) reportId: string,
  ): Promise<StreamableFile> {
    const file = await this.reports.download(org.organizationId, reportId);
    return new StreamableFile(file.body, {
      type: 'application/pdf',
      disposition: `attachment; filename="${file.filename}"`,
      length: file.body.length,
    });
  }

  /** The report page for the in-app preview (an iframe: the org comes as `?organizationId=`). */
  @Get('test-runs/:testRunId/report/preview')
  async preview(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
    @Query({ schema: reportScopeQuerySchema }) query: ReportScopeQuery,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const html = await this.reports.previewHtml(org.organizationId, testRunId, query.scope);
    htmlHeaders(res, 'self');
    return html;
  }

  @Post('test-runs/:testRunId/share-links')
  @MinRole('MEMBER')
  createShareLink(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
    @Body({ schema: createShareLinkSchema }) body: CreateShareLinkInput,
  ): Promise<CreatedShareLinkDto> {
    return this.reports.createShareLink(org.organizationId, auth.userId, testRunId, body);
  }

  @Get('test-runs/:testRunId/share-links')
  shareLinks(
    @CurrentOrg() org: OrgContext,
    @Param('testRunId', { schema: idParamSchema }) testRunId: string,
  ): Promise<ShareLinkDto[]> {
    return this.reports.listShareLinks(org.organizationId, testRunId);
  }

  @Delete('share-links/:shareLinkId')
  @HttpCode(204)
  @MinRole('MEMBER')
  async revoke(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('shareLinkId', { schema: idParamSchema }) shareLinkId: string,
  ): Promise<void> {
    await this.reports.revokeShareLink(org.organizationId, auth.userId, shareLinkId);
  }
}

/** Read-only report for people without an account (P6-06). */
@Controller('share')
@Public()
export class ShareController {
  constructor(private readonly reports: ReportsService) {}

  @Get(':token')
  async view(
    @Param('token', { schema: tokenParamSchema }) token: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const html = await this.reports.sharedHtml(token);
    htmlHeaders(res, 'none');
    if (!html) {
      res.status(404);
      return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Link unavailable</title></head><body style="font-family:system-ui;padding:48px"><h1>This link is no longer available</h1><p>It may have expired or been revoked. Ask the sender for a new link.</p></body></html>';
    }
    return html;
  }
}
