import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import {
  idParamSchema,
  type LinkSuggestionDto,
  type UpdateLinkSuggestionInput,
  updateLinkSuggestionSchema,
} from '@qa/core';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { LinkSuggestionsQueryService } from './link-suggestions-query.service.js';

/** The project's linking suggestions (P12-03): everyone reads, members decide. */
@Controller('projects/:projectId/link-suggestions')
@UseGuards(OrgGuard)
export class LinkSuggestionsController {
  constructor(private readonly suggestions: LinkSuggestionsQueryService) {}

  @Get()
  list(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<LinkSuggestionDto[]> {
    return this.suggestions.list(org.organizationId, projectId);
  }

  @Patch(':suggestionId')
  @MinRole('MEMBER')
  decide(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('suggestionId', { schema: idParamSchema }) suggestionId: string,
    @Body({ schema: updateLinkSuggestionSchema }) body: UpdateLinkSuggestionInput,
  ): Promise<LinkSuggestionDto> {
    return this.suggestions.decide(org.organizationId, auth.userId, projectId, suggestionId, body);
  }
}
