import { Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { type IssueExplanationDto, idParamSchema } from '@qa/core';
import { CurrentOrg, MinRole, type OrgContext } from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { IssueExplanationService } from './issue-explanation.service.js';

/** "Explain" on an issue (P12-03): members only, as it can spend the workspace's AI budget. */
@Controller('issues')
@UseGuards(OrgGuard)
export class IssueExplanationController {
  constructor(private readonly explanations: IssueExplanationService) {}

  @Post(':issueId/explain')
  @HttpCode(200)
  @MinRole('MEMBER')
  explain(
    @CurrentOrg() org: OrgContext,
    @Param('issueId', { schema: idParamSchema }) issueId: string,
  ): Promise<IssueExplanationDto> {
    return this.explanations.explain(org.organizationId, issueId);
  }
}
