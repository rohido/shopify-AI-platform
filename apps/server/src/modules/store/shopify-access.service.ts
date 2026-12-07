import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { createSafeFetcher } from '@qa/crawler';
import {
  type AdminClient,
  type AppCredentials,
  clientCredentialsToken,
  createAdminClient,
  refreshAccessToken,
  ShopifyAuthError,
  type ShopifyTransport,
  type TokenSet,
} from '@qa/shopify';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { withLock } from '../../common/redis/lock.js';
import { RedisService } from '../../common/redis/redis.module.js';

/** Renew tokens this long before they expire, so a long sync never starts on a dying token. */
const RENEW_MARGIN_MS = 5 * 60_000;

export interface IntegrationCredentials {
  id: string;
  shopDomain: string;
  clientId: string | null;
  clientSecretEncrypted: string | null;
}

/** Token-related columns, encrypted, ready to write to `project_integrations`. */
export function tokenColumns(box: SecretBoxService, token: TokenSet) {
  return {
    accessTokenEncrypted: box.encrypt(token.accessToken),
    refreshTokenEncrypted: token.refreshToken ? box.encrypt(token.refreshToken) : null,
    accessTokenExpiresAt: token.accessTokenExpiresAt,
    refreshTokenExpiresAt: token.refreshTokenExpiresAt,
    ...(token.scopes.length > 0 ? { scopes: token.scopes } : {}),
  };
}

/**
 * Everything needed to talk to a connected store (DECISIONS D-027): the guarded transport, the
 * app credentials (per-project app or the platform app), and a token provider that renews
 * expiring tokens under a per-store lock and flags the connection when renewal is impossible.
 */
@Injectable()
export class ShopifyAccessService {
  private readonly logger = new Logger(ShopifyAccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly secrets: SecretBoxService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  /** A fresh transport; close `fetcher` when done. Requests use the same SSRF guard as the crawler. */
  transport(): ShopifyTransport {
    return {
      fetcher: createSafeFetcher({
        userAgent: this.config.crawlerUserAgent,
        retries: 0,
        timeoutMs: 30_000,
        maxBodyBytes: 20 * 1024 * 1024,
        ...this.network,
      }),
      insecureHttp: this.insecureHttp,
    };
  }

  /**
   * Dev only: plain HTTP just for shops mapped to a local mock (host overrides). A real store
   * connected from the same machine keeps HTTPS — Shopify answers plain HTTP with a redirect.
   */
  readonly insecureHttp = (shop: string): boolean =>
    this.config.shopifyInsecureHttp && this.network.connectOverrides?.[shop] !== undefined;

  get platformAppAvailable(): boolean {
    return this.config.shopifyApp !== null;
  }

  /** The per-project app when configured, otherwise the platform app. */
  appCredentials(source: {
    clientId: string | null;
    clientSecretEncrypted: string | null;
  }): AppCredentials {
    if (source.clientId && source.clientSecretEncrypted) {
      return {
        clientId: source.clientId,
        clientSecret: this.secrets.decrypt(source.clientSecretEncrypted),
      };
    }
    if (this.config.shopifyApp) {
      return this.config.shopifyApp;
    }
    throw new AppError(
      HttpStatus.BAD_REQUEST,
      'SHOPIFY_APP_NOT_CONFIGURED',
      'No Shopify app is configured. Enter the client ID and secret of the store’s app.',
    );
  }

  /** Admin API client for a connected store, renewing its token as needed. */
  client(integrationId: string, shopDomain: string, transport: ShopifyTransport): AdminClient {
    return createAdminClient({
      transport,
      shop: shopDomain,
      accessToken: (options) => this.accessToken(integrationId, options?.forceNew ?? false),
      onVersionMismatch: (served) =>
        this.logger.warn({ shopDomain, served }, 'Shopify served a different API version'),
    });
  }

  /** Admin API client for a token that isn't stored yet (connect-time verification). */
  staticClient(shopDomain: string, accessToken: string, transport: ShopifyTransport): AdminClient {
    return createAdminClient({ transport, shop: shopDomain, accessToken: async () => accessToken });
  }

  async accessToken(integrationId: string, forceNew: boolean): Promise<string> {
    const requestedAt = new Date();
    const current = await this.load(integrationId);
    if (!forceNew && this.usable(current)) {
      return this.secrets.decrypt(current.accessTokenEncrypted as string);
    }
    if (current.mode === 'ACCESS_TOKEN') {
      // Legacy admin-app tokens can't be renewed: a rejected one means the app was removed.
      await this.markNeedsReauth(
        integrationId,
        'Shopify rejected the access token. Paste a new one.',
      );
      throw new ShopifyAuthError('Shopify rejected the access token', 'REAUTHORIZE');
    }
    return withLock(this.redis.client, `qa:shopify:token:${integrationId}`, async () => {
      const row = await this.load(integrationId);
      // Another process renewed it while we waited for the lock: use theirs.
      if (row.updatedAt > requestedAt && this.usable(row)) {
        return this.secrets.decrypt(row.accessTokenEncrypted as string);
      }
      const transport = this.transport();
      try {
        const app = this.appCredentials(row);
        let token: TokenSet;
        if (row.mode === 'CLIENT_CREDENTIALS') {
          token = await clientCredentialsToken(transport, row.shopDomain, app);
        } else if (row.refreshTokenEncrypted) {
          token = await refreshAccessToken(
            transport,
            row.shopDomain,
            app,
            this.secrets.decrypt(row.refreshTokenEncrypted),
          );
        } else {
          throw new ShopifyAuthError('No refresh token stored', 'REAUTHORIZE');
        }
        await this.prisma.projectIntegration.update({
          where: { id: integrationId },
          data: { ...tokenColumns(this.secrets, token), status: 'ACTIVE', statusMessage: null },
        });
        return token.accessToken;
      } catch (error) {
        if (error instanceof ShopifyAuthError) {
          await this.markNeedsReauth(integrationId, error.message);
        }
        throw error;
      } finally {
        await transport.fetcher.close();
      }
    });
  }

  async markNeedsReauth(integrationId: string, message: string): Promise<void> {
    await this.prisma.projectIntegration.updateMany({
      where: { id: integrationId, status: 'ACTIVE' },
      data: { status: 'NEEDS_REAUTH', statusMessage: message.slice(0, 500) },
    });
  }

  private usable(row: {
    accessTokenEncrypted: string | null;
    accessTokenExpiresAt: Date | null;
  }): boolean {
    return (
      row.accessTokenEncrypted !== null &&
      (row.accessTokenExpiresAt === null ||
        row.accessTokenExpiresAt.getTime() - Date.now() > RENEW_MARGIN_MS)
    );
  }

  private async load(integrationId: string) {
    const row = await this.prisma.projectIntegration.findUnique({
      where: { id: integrationId },
      select: {
        id: true,
        mode: true,
        status: true,
        shopDomain: true,
        clientId: true,
        clientSecretEncrypted: true,
        accessTokenEncrypted: true,
        refreshTokenEncrypted: true,
        accessTokenExpiresAt: true,
        updatedAt: true,
      },
    });
    if (row?.status !== 'ACTIVE') {
      throw new ShopifyAuthError(
        'The store connection needs to be authorized again',
        'REAUTHORIZE',
      );
    }
    return row;
  }
}
