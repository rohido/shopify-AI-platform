import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  API_PREFIX,
  type ConnectShopifyClientCredentialsInput,
  type ConnectShopifyTokenInput,
  type OAuthStartDto,
  QUEUES,
  SHOPIFY_STORE_DOMAIN,
  STORE_SYNC_JOB,
  type StartShopifyOAuthInput,
  type StoreConnectionDto,
  type StoreConnectionMode,
  type StoreOverviewDto,
  type StoreSyncJobPayload,
  type SyncRunDto,
  type SyncTrigger,
} from '@qa/core';
import { FetchBlockedError, FetchNetworkError } from '@qa/crawler';
import {
  type AppCredentials,
  buildAuthorizeUrl,
  clientCredentialsToken,
  createOAuthState,
  emptyStoreCounts,
  ensureWebhookSubscriptions,
  exchangeAuthorizationCode,
  mapShopInfo,
  SHOP_INFO_QUERY,
  SHOPIFY_SCOPES,
  ShopifyApiError,
  ShopifyAuthError,
  shopInfoResponseSchema,
  type TokenSet,
  verifyOAuthCallback,
} from '@qa/shopify';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { AppError } from '../../common/errors/app-error.js';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DEFAULT_JOB_OPTIONS, QueueService } from '../../common/queue/queue.service.js';
import { RedisService } from '../../common/redis/redis.module.js';
import { after } from '../../common/time/day.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { ErasureService } from '../retention/erasure.service.js';
import { ShopifyAccessService, tokenColumns } from './shopify-access.service.js';
import { integrationSelect, syncRunSelect, toConnectionDto, toSyncRunDto } from './store.mapper.js';
import { purgeStoreData } from './store-data.writer.js';

const OAUTH_STATE_TTL_SECONDS = 600;
const oauthStateKey = (state: string) => `qa:shopify:oauth:${state}`;

const pendingOAuthSchema = z.object({
  organizationId: z.uuid(),
  projectId: z.uuid(),
  userId: z.uuid(),
  shopDomain: z.string(),
  clientId: z.string().nullable(),
  clientSecretEncrypted: z.string().nullable(),
});
type PendingOAuth = z.infer<typeof pendingOAuthSchema>;

interface ConnectRequest {
  organizationId: string;
  projectId: string;
  userId: string;
  mode: StoreConnectionMode;
  shopDomain: string;
  token: TokenSet;
  /** Per-project app credentials (null = platform app or legacy token). */
  projectApp: AppCredentials | null;
}

/** Turns low-level failures into a message the merchant can act on. */
/** What went wrong while connecting, with what the person can do about it. */
function connectionFailure(error: unknown, outboundAddresses: readonly string[]): AppError {
  if (error instanceof AppError) {
    return error;
  }
  let message = 'Could not reach the store. Check the shop domain and try again.';
  if (error instanceof ShopifyAuthError) {
    message =
      error.reason === 'INVALID_CREDENTIALS'
        ? 'Shopify rejected the app credentials. Check the client ID and secret, and that the app is installed on this store.'
        : 'Shopify rejected the access token. Check that it belongs to this store and is still valid.';
  } else if (error instanceof ShopifyApiError) {
    const allow =
      error.status === 403 && outboundAddresses.length > 0
        ? `. Allow ${outboundAddresses.join(', ')} in the app’s IP allowlist (Dev Dashboard → Settings), then try again.`
        : '';
    message = `Shopify returned an error: ${error.message}${allow}`;
  } else if (error instanceof FetchBlockedError || error instanceof FetchNetworkError) {
    message = `Could not reach the store. Check the ${SHOPIFY_STORE_DOMAIN} domain.`;
  }
  return new AppError(HttpStatus.BAD_GATEWAY, 'STORE_CONNECTION_FAILED', message);
}

const stripWww = (host: string) => host.toLowerCase().replace(/^www\./, '');

/**
 * Store connections (P3-02, P3-03, P3-09): connect through OAuth, client credentials or a legacy
 * admin-app token, verify the shop, subscribe webhooks, start the first sync; disconnect purges
 * tokens and synced data. Secrets are encrypted at rest and never returned.
 */
@Injectable()
export class StoreConnectionService {
  private readonly logger = new Logger(StoreConnectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly secrets: SecretBoxService,
    private readonly access: ShopifyAccessService,
    private readonly queues: QueueService,
    private readonly auditLog: AuditLogService,
    private readonly erasure: ErasureService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get callbackUrl(): string {
    return `${this.config.publicUrl}/${API_PREFIX}/integrations/shopify/callback`;
  }

  get webhookUrl(): string {
    return `${this.config.publicUrl}/${API_PREFIX}/webhooks/shopify`;
  }

  private failure(error: unknown): AppError {
    return connectionFailure(error, this.config.outboundAddresses);
  }

  async overview(organizationId: string, projectId: string): Promise<StoreOverviewDto> {
    const project = await this.findProject(organizationId, projectId);
    const [integration, lastSync, lastCompleted] = await Promise.all([
      this.prisma.projectIntegration.findUnique({
        where: { projectId },
        select: integrationSelect,
      }),
      this.prisma.syncRun.findFirst({
        where: { projectId },
        orderBy: { createdAt: 'desc' },
        select: syncRunSelect,
      }),
      this.prisma.syncRun.findFirst({
        where: { projectId, status: 'COMPLETED' },
        orderBy: { completedAt: 'desc' },
        select: { completedAt: true },
      }),
    ]);
    return {
      connection: integration ? toConnectionDto(integration, lastSync) : null,
      platformAppAvailable: this.access.platformAppAvailable,
      erasureDueAt: project.storeErasureDueAt?.toISOString() ?? null,
      outboundAddresses: this.config.outboundAddresses,
      counts: await this.counts(projectId),
      snapshotAt: lastCompleted?.completedAt?.toISOString() ?? null,
    };
  }

  async syncRuns(organizationId: string, projectId: string): Promise<SyncRunDto[]> {
    await this.findProject(organizationId, projectId);
    const rows = await this.prisma.syncRun.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: syncRunSelect,
    });
    return rows.map(toSyncRunDto);
  }

  async startOAuth(
    organizationId: string,
    userId: string,
    projectId: string,
    input: StartShopifyOAuthInput,
  ): Promise<OAuthStartDto> {
    await this.findProject(organizationId, projectId);
    const projectApp =
      input.clientId && input.clientSecret
        ? { clientId: input.clientId, clientSecret: input.clientSecret }
        : null;
    const app =
      projectApp ?? this.access.appCredentials({ clientId: null, clientSecretEncrypted: null });
    const state = createOAuthState();
    const pending: PendingOAuth = {
      organizationId,
      projectId,
      userId,
      shopDomain: input.shopDomain,
      clientId: projectApp?.clientId ?? null,
      clientSecretEncrypted: projectApp ? this.secrets.encrypt(projectApp.clientSecret) : null,
    };
    await this.redis.client.set(
      oauthStateKey(state),
      JSON.stringify(pending),
      'EX',
      OAUTH_STATE_TTL_SECONDS,
    );
    return {
      authorizeUrl: buildAuthorizeUrl(
        { insecureHttp: this.access.insecureHttp },
        {
          shop: input.shopDomain,
          clientId: app.clientId,
          scopes: SHOPIFY_SCOPES,
          redirectUri: this.callbackUrl,
          state,
        },
      ),
    };
  }

  /** Shopify's redirect back after the merchant approved the app. Returns where to send the browser. */
  async completeOAuth(query: Record<string, string>): Promise<string> {
    const raw = query.state ? await this.redis.client.getdel(oauthStateKey(query.state)) : null;
    const pending = raw ? pendingOAuthSchema.safeParse(JSON.parse(raw)) : null;
    if (!pending?.success) {
      return this.webRedirect(
        null,
        'The connection request expired. Start again from the project.',
      );
    }
    const { projectId } = pending.data;
    try {
      const projectApp =
        pending.data.clientId && pending.data.clientSecretEncrypted
          ? {
              clientId: pending.data.clientId,
              clientSecret: this.secrets.decrypt(pending.data.clientSecretEncrypted),
            }
          : null;
      const app =
        projectApp ?? this.access.appCredentials({ clientId: null, clientSecretEncrypted: null });
      if (
        !verifyOAuthCallback(query, app.clientSecret) ||
        query.shop !== pending.data.shopDomain ||
        !query.code
      ) {
        return this.webRedirect(
          projectId,
          'Shopify’s response could not be verified. Try connecting again.',
        );
      }
      const transport = this.access.transport();
      try {
        const token = await exchangeAuthorizationCode(
          transport,
          pending.data.shopDomain,
          app,
          query.code,
        );
        await this.connect({
          organizationId: pending.data.organizationId,
          projectId,
          userId: pending.data.userId,
          mode: 'OAUTH',
          shopDomain: pending.data.shopDomain,
          token,
          projectApp,
        });
      } finally {
        await transport.fetcher.close();
      }
      return this.webRedirect(projectId, null);
    } catch (error) {
      this.logger.warn({ err: error, projectId }, 'Shopify OAuth callback failed');
      return this.webRedirect(projectId, this.failure(error).message);
    }
  }

  async connectWithClientCredentials(
    organizationId: string,
    userId: string,
    projectId: string,
    input: ConnectShopifyClientCredentialsInput,
  ): Promise<StoreConnectionDto> {
    await this.findProject(organizationId, projectId);
    const projectApp = { clientId: input.clientId, clientSecret: input.clientSecret };
    const transport = this.access.transport();
    try {
      const token = await clientCredentialsToken(transport, input.shopDomain, projectApp);
      return await this.connect({
        organizationId,
        projectId,
        userId,
        mode: 'CLIENT_CREDENTIALS',
        shopDomain: input.shopDomain,
        token,
        projectApp,
      });
    } catch (error) {
      throw this.failure(error);
    } finally {
      await transport.fetcher.close();
    }
  }

  async connectWithToken(
    organizationId: string,
    userId: string,
    projectId: string,
    input: ConnectShopifyTokenInput,
  ): Promise<StoreConnectionDto> {
    await this.findProject(organizationId, projectId);
    try {
      return await this.connect({
        organizationId,
        projectId,
        userId,
        mode: 'ACCESS_TOKEN',
        shopDomain: input.shopDomain,
        token: {
          accessToken: input.accessToken,
          refreshToken: null,
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
          scopes: [],
        },
        projectApp: null,
      });
    } catch (error) {
      throw this.failure(error);
    }
  }

  async disconnect(organizationId: string, userId: string, projectId: string): Promise<void> {
    await this.findProject(organizationId, projectId);
    const integration = await this.prisma.projectIntegration.findUnique({
      where: { projectId },
      select: { id: true, shopDomain: true },
    });
    if (!integration) {
      throw AppError.notFound('Store connection');
    }
    await this.prisma.projectIntegration.delete({ where: { id: integration.id } });
    await purgeStoreData(this.prisma, projectId);
    // Findings made from that data go too, unless the store is connected again in time (D-076).
    await this.prisma.project.update({
      where: { id: projectId },
      data: { storeErasureDueAt: after(new Date(), this.config.retention.graceMs) },
    });
    await this.auditLog.record({
      action: 'integration.disconnected',
      organizationId,
      actorUserId: userId,
      resourceType: 'project',
      resourceId: projectId,
      metadata: { shopDomain: integration.shopDomain },
    });
  }

  async requestSync(organizationId: string, projectId: string): Promise<SyncRunDto> {
    await this.findProject(organizationId, projectId);
    const integration = await this.prisma.projectIntegration.findUnique({
      where: { projectId },
      select: { status: true },
    });
    if (integration?.status !== 'ACTIVE') {
      throw new AppError(
        HttpStatus.CONFLICT,
        'STORE_NOT_CONNECTED',
        'Connect the store before syncing',
      );
    }
    const running = await this.prisma.syncRun.findFirst({
      where: { projectId, status: { in: ['PENDING', 'RUNNING'] } },
      select: syncRunSelect,
    });
    return toSyncRunDto(running ?? (await this.enqueueSync(organizationId, projectId, 'MANUAL')));
  }

  async enqueueSync(organizationId: string, projectId: string, trigger: SyncTrigger) {
    const run = await this.prisma.syncRun.create({
      data: { organizationId, projectId, trigger },
      select: syncRunSelect,
    });
    const payload: StoreSyncJobPayload = { projectId, syncRunId: run.id, incremental: false };
    await this.queues.get(QUEUES.shopifySync).add(STORE_SYNC_JOB, payload, {
      ...DEFAULT_JOB_OPTIONS,
      attempts: 2,
      jobId: `store-sync__${run.id}`,
    });
    return run;
  }

  private async connect(request: ConnectRequest): Promise<StoreConnectionDto> {
    const transport = this.access.transport();
    try {
      const client = this.access.staticClient(
        request.shopDomain,
        request.token.accessToken,
        transport,
      );
      const { shop, scopes } = mapShopInfo(
        shopInfoResponseSchema.parse(await client.request(SHOP_INFO_QUERY)),
      );
      const data = {
        organizationId: request.organizationId,
        mode: request.mode,
        status: 'ACTIVE' as const,
        statusMessage: null,
        shopDomain: request.shopDomain,
        clientId: request.projectApp?.clientId ?? null,
        clientSecretEncrypted: request.projectApp
          ? this.secrets.encrypt(request.projectApp.clientSecret)
          : null,
        ...tokenColumns(this.secrets, request.token),
        scopes: scopes.length > 0 ? scopes : request.token.scopes,
        shopInfo: toJsonObject(shop),
        connectedById: request.userId,
        connectedAt: new Date(),
      };
      const previous = await this.prisma.projectIntegration.findUnique({
        where: { projectId: request.projectId },
        select: { shopDomain: true },
      });
      if (previous && previous.shopDomain !== request.shopDomain) {
        // Another store takes its place: nothing of the first may stay mixed in.
        await this.erasure.eraseStoreRecords(request.projectId);
      }
      await this.prisma.project.update({
        where: { id: request.projectId },
        data: { storeErasureDueAt: null },
      });
      await this.prisma.projectIntegration.upsert({
        where: { projectId: request.projectId },
        create: { projectId: request.projectId, ...data },
        update: data,
      });
      // Webhook deliveries are signed with the app's secret, which a legacy token doesn't come with.
      if (request.mode !== 'ACCESS_TOKEN') {
        await ensureWebhookSubscriptions(client, this.webhookUrl).catch((error: unknown) =>
          this.logger.warn(
            { err: error, projectId: request.projectId },
            'Webhook subscription failed',
          ),
        );
      }
      await this.verifyDomain(request.projectId, shop.primaryDomain, shop.platformDomain);
      await this.enqueueSync(request.organizationId, request.projectId, 'CONNECT');
      await this.auditLog.record({
        action: 'integration.connected',
        organizationId: request.organizationId,
        actorUserId: request.userId,
        resourceType: 'project',
        resourceId: request.projectId,
        metadata: { shopDomain: request.shopDomain, mode: request.mode },
      });
    } finally {
      await transport.fetcher.close();
    }
    const integration = await this.prisma.projectIntegration.findUniqueOrThrow({
      where: { projectId: request.projectId },
      select: integrationSelect,
    });
    const lastSync = await this.prisma.syncRun.findFirst({
      where: { projectId: request.projectId },
      orderBy: { createdAt: 'desc' },
      select: syncRunSelect,
    });
    return toConnectionDto(integration, lastSync);
  }

  /** P3-09: a connected shop whose primary (or myshopify) domain is the project's domain proves control. */
  private async verifyDomain(
    projectId: string,
    primaryDomain: string,
    platformDomain: string,
  ): Promise<void> {
    const project = await this.prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { normalizedDomain: true, verificationStatus: true },
    });
    const domain = stripWww(project.normalizedDomain);
    if (
      project.verificationStatus === 'VERIFIED' ||
      (stripWww(primaryDomain) !== domain && platformDomain !== domain)
    ) {
      return;
    }
    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        verificationStatus: 'VERIFIED',
        verificationMethod: 'SHOPIFY',
        verifiedAt: new Date(),
      },
    });
  }

  private async counts(projectId: string) {
    const where = { projectId };
    const [
      products,
      variants,
      media,
      inventoryLevels,
      locations,
      collections,
      blogs,
      articles,
      pages,
    ] = await this.prisma.$transaction([
      this.prisma.product.count({ where }),
      this.prisma.productVariant.count({ where }),
      this.prisma.productMedia.count({ where }),
      this.prisma.inventoryLevel.count({ where }),
      this.prisma.location.count({ where }),
      this.prisma.collection.count({ where }),
      this.prisma.blog.count({ where }),
      this.prisma.article.count({ where }),
      this.prisma.shopPage.count({ where }),
    ]);
    return {
      ...emptyStoreCounts(),
      products,
      variants,
      media,
      inventoryLevels,
      locations,
      collections,
      blogs,
      articles,
      pages,
    };
  }

  private webRedirect(projectId: string | null, error: string | null): string {
    const url = new URL(
      projectId ? `/projects/${projectId}/store` : '/projects',
      this.config.webOrigin,
    );
    if (error) {
      url.searchParams.set('error', error);
    } else {
      url.searchParams.set('connected', '1');
    }
    return url.href;
  }

  private async findProject(organizationId: string, projectId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { id: true, storeErasureDueAt: true },
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
    return project;
  }
}
