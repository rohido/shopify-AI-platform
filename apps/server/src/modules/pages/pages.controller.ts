import { Controller, Get, Module, Param, Query, UseGuards } from '@nestjs/common';
import {
  idParamSchema,
  type ListPagesQuery,
  listPagesQuerySchema,
  type PageDetailDto,
  type PageSummaryDto,
  type Paginated,
} from '@qa/core';
import { CurrentOrg, type OrgContext } from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { PagesService } from './pages.service.js';

@Controller('projects/:projectId/pages')
@UseGuards(OrgGuard)
export class PagesController {
  constructor(private readonly pages: PagesService) {}

  @Get()
  list(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Query({ schema: listPagesQuerySchema }) query: ListPagesQuery,
  ): Promise<Paginated<PageSummaryDto>> {
    return this.pages.list(org.organizationId, projectId, query);
  }

  @Get(':pageId')
  get(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('pageId', { schema: idParamSchema }) pageId: string,
  ): Promise<PageDetailDto> {
    return this.pages.get(org.organizationId, projectId, pageId);
  }
}

@Module({
  imports: [OrganizationsModule],
  controllers: [PagesController],
  providers: [PagesService],
})
export class PagesModule {}
