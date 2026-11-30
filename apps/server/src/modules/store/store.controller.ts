import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  type ConnectShopifyClientCredentialsInput,
  type ConnectShopifyTokenInput,
  connectShopifyClientCredentialsSchema,
  connectShopifyTokenSchema,
  idParamSchema,
  type ListStoreItemsQuery,
  type ListStoreProductsQuery,
  listStoreItemsQuerySchema,
  listStoreProductsQuerySchema,
  type OAuthStartDto,
  type Paginated,
  type StartShopifyOAuthInput,
  type StoreArticleDto,
  type StoreCollectionDto,
  type StoreConnectionDto,
  type StoreExportKind,
  type StoreLocationDto,
  type StoreOverviewDto,
  type StorePageDto,
  type StoreProductDto,
  type SyncRunDto,
  startShopifyOAuthSchema,
  storeExportKindSchema,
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
import { StoreConnectionService } from './store-connection.service.js';
import { StoreDataService } from './store-data.service.js';
import { StoreExportService } from './store-export.service.js';

/** A project's store connection and synced data. Connecting handles credentials → ADMIN. */
@Controller('projects/:projectId/store')
@UseGuards(OrgGuard)
export class StoreController {
  constructor(
    private readonly connections: StoreConnectionService,
    private readonly data: StoreDataService,
    private readonly exports: StoreExportService,
  ) {}

  /** CSV of the synced store data (P4-08): products, variants, inventory, collections, articles. */
  @Get('export/:kind')
  async export(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Param('kind', { schema: storeExportKindSchema }) kind: StoreExportKind,
  ): Promise<StreamableFile> {
    const file = await this.exports.open(org.organizationId, projectId, kind);
    return csvFile(file.filename, file.header, file.rows);
  }

  @Get()
  overview(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<StoreOverviewDto> {
    return this.connections.overview(org.organizationId, projectId);
  }

  @Get('sync-runs')
  syncRuns(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<SyncRunDto[]> {
    return this.connections.syncRuns(org.organizationId, projectId);
  }

  @Post('oauth')
  @HttpCode(200)
  @MinRole('ADMIN')
  startOAuth(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Body({ schema: startShopifyOAuthSchema }) body: StartShopifyOAuthInput,
  ): Promise<OAuthStartDto> {
    return this.connections.startOAuth(org.organizationId, auth.userId, projectId, body);
  }

  @Post('client-credentials')
  @MinRole('ADMIN')
  connectWithClientCredentials(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Body({ schema: connectShopifyClientCredentialsSchema })
    body: ConnectShopifyClientCredentialsInput,
  ): Promise<StoreConnectionDto> {
    return this.connections.connectWithClientCredentials(
      org.organizationId,
      auth.userId,
      projectId,
      body,
    );
  }

  @Post('token')
  @MinRole('ADMIN')
  connectWithToken(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Body({ schema: connectShopifyTokenSchema }) body: ConnectShopifyTokenInput,
  ): Promise<StoreConnectionDto> {
    return this.connections.connectWithToken(org.organizationId, auth.userId, projectId, body);
  }

  @Delete()
  @HttpCode(204)
  @MinRole('ADMIN')
  disconnect(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<void> {
    return this.connections.disconnect(org.organizationId, auth.userId, projectId);
  }

  @Post('sync')
  @HttpCode(202)
  @MinRole('MEMBER')
  sync(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<SyncRunDto> {
    return this.connections.requestSync(org.organizationId, projectId);
  }

  @Get('products')
  products(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Query({ schema: listStoreProductsQuerySchema }) query: ListStoreProductsQuery,
  ): Promise<Paginated<StoreProductDto>> {
    return this.data.products(org.organizationId, projectId, query);
  }

  @Get('collections')
  collections(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Query({ schema: listStoreItemsQuerySchema }) query: ListStoreItemsQuery,
  ): Promise<Paginated<StoreCollectionDto>> {
    return this.data.collections(org.organizationId, projectId, query);
  }

  @Get('articles')
  articles(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Query({ schema: listStoreItemsQuerySchema }) query: ListStoreItemsQuery,
  ): Promise<Paginated<StoreArticleDto>> {
    return this.data.articles(org.organizationId, projectId, query);
  }

  @Get('pages')
  pages(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
    @Query({ schema: listStoreItemsQuerySchema }) query: ListStoreItemsQuery,
  ): Promise<Paginated<StorePageDto>> {
    return this.data.pages(org.organizationId, projectId, query);
  }

  @Get('locations')
  locations(
    @CurrentOrg() org: OrgContext,
    @Param('projectId', { schema: idParamSchema }) projectId: string,
  ): Promise<StoreLocationDto[]> {
    return this.data.locations(org.organizationId, projectId);
  }
}
