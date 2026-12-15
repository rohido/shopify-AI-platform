import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  type BulkUpdateIssuesInput,
  type BulkUpdateResultDto,
  bulkUpdateIssuesSchema,
  type IssueCommentDto,
  type IssueCommentInput,
  type IssueDetailDto,
  type IssueDto,
  idParamSchema,
  issueCommentSchema,
  type ListIssuesQuery,
  listIssuesQuerySchema,
  type Paginated,
  type UpdateIssueInput,
  updateIssueSchema,
} from '@qa/core';
import { csvFile } from '../../common/http/csv.js';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { IssuesService } from './issues.service.js';

const ISSUE_CSV_HEADER = [
  'id',
  'rule_id',
  'module',
  'category',
  'severity',
  'finding_type',
  'status',
  'title',
  'detail',
  'entity_type',
  'entity_key',
  'page_url',
  'occurrences',
  'first_detected_at',
  'last_detected_at',
  'recommendation',
  'ai_advice',
];

@Controller('issues')
@UseGuards(OrgGuard)
export class IssuesController {
  constructor(private readonly issues: IssuesService) {}

  @Get()
  list(
    @CurrentOrg() org: OrgContext,
    @Query({ schema: listIssuesQuerySchema }) query: ListIssuesQuery,
  ): Promise<Paginated<IssueDto>> {
    return this.issues.list(org.organizationId, query);
  }

  /** CSV of every issue matching the list filters (P4-08). */
  @Get('export')
  export(
    @CurrentOrg() org: OrgContext,
    @Query({ schema: listIssuesQuerySchema }) query: ListIssuesQuery,
  ): StreamableFile {
    return csvFile(
      'issues.csv',
      ISSUE_CSV_HEADER,
      this.issues.exportRows(org.organizationId, query),
    );
  }

  @Post('bulk-status')
  @HttpCode(200)
  @MinRole('MEMBER')
  bulkStatus(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: bulkUpdateIssuesSchema }) body: BulkUpdateIssuesInput,
  ): Promise<BulkUpdateResultDto> {
    return this.issues.bulkUpdateStatus(org.organizationId, auth.userId, body);
  }

  @Get(':issueId')
  get(
    @CurrentOrg() org: OrgContext,
    @Param('issueId', { schema: idParamSchema }) issueId: string,
  ): Promise<IssueDetailDto> {
    return this.issues.get(org.organizationId, issueId);
  }

  @Patch(':issueId')
  @MinRole('MEMBER')
  update(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('issueId', { schema: idParamSchema }) issueId: string,
    @Body({ schema: updateIssueSchema }) body: UpdateIssueInput,
  ): Promise<IssueDto> {
    return this.issues.update(org.organizationId, auth.userId, issueId, body);
  }

  @Post(':issueId/comments')
  @MinRole('MEMBER')
  comment(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('issueId', { schema: idParamSchema }) issueId: string,
    @Body({ schema: issueCommentSchema }) body: IssueCommentInput,
  ): Promise<IssueCommentDto> {
    return this.issues.comment(org.organizationId, auth.userId, issueId, body.body);
  }
}

@Module({
  imports: [OrganizationsModule],
  controllers: [IssuesController],
  providers: [IssuesService],
  exports: [IssuesService],
})
export class IssuesModule {}
