import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  QUEUES,
  STORE_SYNC_JOB,
  type StoreConnectionStatus,
  type StoreSyncJobPayload,
} from '@qa/core';
import { verifyWebhookHmac } from '@qa/shopify';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { RedisService } from '../../common/redis/redis.module.js';
import { after } from '../../common/time/day.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { ErasureService } from '../retention/erasure.service.js';
import { ShopifyAccessService } from './shopify-access.service.js';

export interface WebhookDelivery {
  topic: string | undefined;
  shopDomain: string | undefined;
  hmac: string | undefined;
  webhookId: string | undefined;
  rawBody: Buffer;
}

/** A connection of the shop a delivery is about. */
interface Integration {
  id: string;
  organizationId: string;
  projectId: string;
  status: StoreConnectionStatus;
  project: { deletedAt: Date | null };
}

/** Whether changes in the store are still worth following. */
const isInUse = ({ status, project }: Integration): boolean =>
  status === 'ACTIVE' && project.deletedAt === null;

/** Changes are batched: one incremental sync per project per 30 s window. */
const SYNC_DEBOUNCE_MS = 30_000;
const DEDUPE_TTL_SECONDS = 24 * 3600;
const CHANGE_TOPICS = new Set([
  'products/create',
  'products/update',
  'collections/create',
  'collections/update',
  'inventory_levels/update',
]);
const deletedSchema = z.object({ id: z.union([z.number(), z.string()]) });

/**
 * Deliveries within one window share a job id (BullMQ ignores the duplicates) and sync when the
 * window closes. A delivery that arrives while an earlier window's sync is already running lands in
 * the next window instead of being swallowed by the running job's id.
 */
export function webhookSyncSlot(projectId: string, now: number): { jobId: string; delay: number } {
  const slot = Math.floor(now / SYNC_DEBOUNCE_MS);
  return {
    jobId: `store-sync__webhook__${projectId}__${slot}`,
    delay: (slot + 1) * SYNC_DEBOUNCE_MS - now,
  };
}

/**
 * Shopify webhook deliveries (P3-07, D-027): HMAC-verified against the connected app's secret,
 * de-duplicated by delivery id (a failed one is taken again), then applied — uninstall drops the tokens and starts the grace period after which the store's data is erased, changes
 * schedule a debounced incremental sync, deletes apply directly, and the mandatory compliance
 * topics are honoured (we store no customer data; shop/redact purges the shop's data).
 */
@Injectable()
export class ShopifyWebhookService {
  private readonly logger = new Logger(ShopifyWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly queues: QueueService,
    private readonly access: ShopifyAccessService,
    private readonly auditLog: AuditLogService,
    private readonly erasure: ErasureService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async handle(delivery: WebhookDelivery): Promise<void> {
    const { topic, shopDomain, hmac, webhookId, rawBody } = delivery;
    if (!topic || !shopDomain || !hmac) {
      throw this.unauthorized();
    }
    const integrations = await this.prisma.projectIntegration.findMany({
      where: { shopDomain },
      select: {
        id: true,
        organizationId: true,
        projectId: true,
        status: true,
        project: { select: { deletedAt: true } },
        clientId: true,
        clientSecretEncrypted: true,
      },
    });
    const targets = integrations.filter((integration) => this.signedBy(rawBody, hmac, integration));
    // Compliance topics can arrive after a disconnect: accept them when the platform app signed them.
    const platformSigned = this.signedBy(rawBody, hmac, {
      clientId: null,
      clientSecretEncrypted: null,
    });
    if (targets.length === 0 && !platformSigned) {
      throw this.unauthorized();
    }
    if (!webhookId) {
      await this.apply(topic, shopDomain, rawBody, targets);
      return;
    }
    const seen = `qa:shopify:webhook:${webhookId}`;
    if ((await this.redis.client.set(seen, '1', 'EX', DEDUPE_TTL_SECONDS, 'NX')) !== 'OK') {
      return;
    }
    try {
      await this.apply(topic, shopDomain, rawBody, targets);
    } catch (error) {
      // Shopify sends it again under the same id: that delivery must not pass for a duplicate.
      await this.redis.client.del(seen);
      throw error;
    }
  }

  private async apply(
    topic: string,
    shopDomain: string,
    rawBody: Buffer,
    targets: Integration[],
  ): Promise<void> {
    if (topic === 'app/uninstalled') {
      await this.uninstalled(targets, shopDomain);
    } else if (CHANGE_TOPICS.has(topic)) {
      for (const target of targets.filter(isInUse)) {
        await this.scheduleIncrementalSync(target.projectId);
      }
    } else if (topic === 'products/delete' || topic === 'collections/delete') {
      await this.deleted(topic, rawBody, targets);
    } else if (topic === 'shop/redact') {
      for (const target of targets) {
        // The connection last: a delivery that fails half-way must find it again.
        await this.erasure.eraseStoreRecords(target.projectId);
        await this.prisma.projectIntegration.delete({ where: { id: target.id } });
        await this.auditLog.record({
          action: 'integration.data_erased',
          organizationId: target.organizationId,
          resourceType: 'project',
          resourceId: target.projectId,
        });
      }
    } else if (topic === 'customers/data_request' || topic === 'customers/redact') {
      // We never store customer data (read-only catalogue/content scopes), so there is nothing to export or erase.
      this.logger.log(
        { topic, shopDomain },
        'Compliance webhook acknowledged (no customer data stored)',
      );
    }
  }

  private signedBy(
    rawBody: Buffer,
    hmac: string,
    source: { clientId: string | null; clientSecretEncrypted: string | null },
  ): boolean {
    try {
      return verifyWebhookHmac(rawBody, hmac, this.access.appCredentials(source).clientSecret);
    } catch {
      return false;
    }
  }

  private async uninstalled(targets: Integration[], shopDomain: string): Promise<void> {
    const erasureDueAt = after(new Date(), this.config.retention.graceMs);
    for (const target of targets) {
      await this.prisma.project.update({
        where: { id: target.projectId },
        data: { storeErasureDueAt: erasureDueAt },
      });
      await this.prisma.projectIntegration.update({
        where: { id: target.id },
        data: {
          status: 'DISCONNECTED',
          statusMessage:
            'The app was uninstalled from the store. Connect it again to resume syncing.',
          accessTokenEncrypted: null,
          refreshTokenEncrypted: null,
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
        },
      });
      await this.auditLog.record({
        action: 'integration.uninstalled',
        organizationId: target.organizationId,
        resourceType: 'project',
        resourceId: target.projectId,
        metadata: { shopDomain },
      });
    }
  }

  private async scheduleIncrementalSync(projectId: string): Promise<void> {
    const payload: StoreSyncJobPayload = { projectId, incremental: true };
    const { jobId, delay } = webhookSyncSlot(projectId, Date.now());
    await this.queues.get(QUEUES.shopifySync).add(STORE_SYNC_JOB, payload, {
      jobId,
      delay,
      attempts: 2,
      removeOnComplete: true,
      removeOnFail: true,
    });
  }

  private async deleted(
    topic: string,
    rawBody: Buffer,
    targets: { projectId: string }[],
  ): Promise<void> {
    let body: unknown;
    try {
      body = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return;
    }
    const parsed = deletedSchema.safeParse(body);
    if (!parsed.success) {
      return;
    }
    const type = topic === 'products/delete' ? 'Product' : 'Collection';
    const externalId = `gid://shopify/${type}/${parsed.data.id}`;
    for (const { projectId } of targets) {
      if (type === 'Product') {
        await this.prisma.$transaction([
          this.prisma.product.deleteMany({ where: { projectId, externalId } }),
          this.prisma.collectionProduct.deleteMany({
            where: { projectId, productExternalId: externalId },
          }),
        ]);
      } else {
        await this.prisma.collection.deleteMany({ where: { projectId, externalId } });
      }
    }
  }

  private unauthorized(): AppError {
    return new AppError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', 'Invalid webhook signature');
  }
}
