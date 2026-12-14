import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import {
  type DescriptionSuggestionDto,
  type DescriptionSuggestionInput,
  descriptionSuggestionSchema,
  idParamSchema,
} from '@qa/core';
import { CurrentOrg, MinRole, type OrgContext } from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { DescriptionSuggestionService } from './description-suggestion.service.js';

/** A better product description on request (P12-03): members only, it spends the AI budget. */
@Controller('projects/:projectId/products')
@UseGuards(OrgGuard)
export class DescriptionSuggestionController {
  constructor(private readonly suggestions: DescriptionSuggestionService) {}

  @Post('description-suggestion')
  @HttpCode(200)
  @MinRole('MEMBER')
  suggest(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Body({ schema: descriptionSuggestionSchema }) body: DescriptionSuggestionInput,
  ): Promise<DescriptionSuggestionDto> {
    return this.suggestions.suggest(org.organizationId, projectId, body.externalId);
  }
}
