import { Controller, Get, Module, Param, Query, StreamableFile, UseGuards } from '@nestjs/common';
import {
  idParamSchema,
  type ListPagesQuery,
  listPagesQuerySchema,
  type PageDetailDto,
  type PageSummaryDto,
  type Paginated,
} from '@qa/core';
import { csvFile } from '../../common/http/csv.js';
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

  @Get('export')
  async export(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<StreamableFile> {
    return csvFile(
      'pages.csv',
      [
        'url',
        'final_url',
        'page_type',
        'http_status',
        'depth',
        'indexable',
        'in_sitemap',
        'title',
        'response_time_ms',
        'error',
        'last_crawled_at',
      ],
      await this.pages.exportRows(org.organizationId, projectId),
    );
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
