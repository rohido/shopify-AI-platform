import { z } from 'zod';
import { AUDIT_MODULES, type AuditModule } from './enums.js';

/** Every BullMQ queue in the system (PRD §14). Workers subscribe by name via WORKER_QUEUES. */
export const QUEUES = {
  orchestrator: 'orchestrator',
  discovery: 'discovery',
  shopifySync: 'shopify-sync',
  seoAudit: 'seo-audit',
  /** Page performance via PageSpeed Insights and CrUX (P7-04). */
  performanceAudit: 'performance-audit',
  uiAudit: 'ui-audit',
  uxAudit: 'ux-audit',
  productAudit: 'product-audit',
  inventoryAudit: 'inventory-audit',
  collectionAudit: 'collection-audit',
  blogAudit: 'blog-audit',
  contentLinking: 'content-linking',
  mediaAudit: 'media-audit',
  securityAudit: 'security-audit',
  figmaSync: 'figma-sync',
  aiAnalysis: 'ai-analysis',
  /** The AI summary of a finished audit (P12-03), after `run.finalize`. */
  aiSummary: 'ai-summary',
  reportGeneration: 'report-generation',
  /** Fires scheduled audits (BullMQ job schedulers, P6-05). */
  schedules: 'schedules',
  /** Audit emails: completion summaries and new critical issues (P6-05). */
  notifications: 'notifications',
  /** The nightly clean-up: erasing what was deleted, ageing evidence (D-076). */
  maintenance: 'maintenance',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
export const ALL_QUEUES = Object.values(QUEUES) as readonly QueueName[];

export function isQueueName(value: string): value is QueueName {
  return (ALL_QUEUES as readonly string[]).includes(value);
}

export interface ModuleJobSpec {
  jobType: string;
  queue: QueueName;
}

/**
 * Jobs fanned out for each requested audit module. CONTENT is split into its PRD sub-modules so
 * they run in parallel and fail independently (partial completion).
 */
export const MODULE_JOBS: Record<AuditModule, readonly ModuleJobSpec[]> = {
  SEO: [
    { jobType: 'seo-audit', queue: QUEUES.seoAudit },
    { jobType: 'performance-audit', queue: QUEUES.performanceAudit },
  ],
  SECURITY: [{ jobType: 'security-audit', queue: QUEUES.securityAudit }],
  UI: [{ jobType: 'ui-audit', queue: QUEUES.uiAudit }],
  UX: [{ jobType: 'ux-audit', queue: QUEUES.uxAudit }],
  CONTENT: [
    { jobType: 'product-audit', queue: QUEUES.productAudit },
    { jobType: 'inventory-audit', queue: QUEUES.inventoryAudit },
    { jobType: 'collection-audit', queue: QUEUES.collectionAudit },
    { jobType: 'blog-audit', queue: QUEUES.blogAudit },
    { jobType: 'media-audit', queue: QUEUES.mediaAudit },
    { jobType: 'content-linking', queue: QUEUES.contentLinking },
    { jobType: 'ai-content', queue: QUEUES.aiAnalysis },
  ],
};

/** Queues that execute audit-module jobs (as opposed to orchestration/sync/reporting). */
export const MODULE_QUEUES: readonly QueueName[] = [
  ...new Set(Object.values(MODULE_JOBS).flatMap((jobs) => jobs.map((job) => job.queue))),
];

export const ORCHESTRATOR_JOBS = {
  start: 'run.start',
  /** Runs after discovery (and later Shopify sync) finished; fans out module jobs. */
  prepared: 'run.prepared',
  finalize: 'run.finalize',
} as const;

/** Job type of the crawl that every run performs before its module jobs. */
export const DISCOVERY_JOB_TYPE = 'discovery';
/** Store data sync as an audit stage (runs next to discovery when the project has a connection). */
export const SHOPIFY_SYNC_JOB_TYPE = 'shopify-sync';
/** Store data sync outside an audit (connect, "Sync now", webhooks); tracked in `sync_runs` only. */
export const STORE_SYNC_JOB = 'store-sync';

export const storeSyncJobPayloadSchema = z.object({
  projectId: z.uuid(),
  /** Created up front for connect/manual syncs; webhook syncs create theirs when they start. */
  syncRunId: z.uuid().optional(),
  /** Only entities changed since the last completed sync (webhook-triggered). */
  incremental: z.boolean().default(false),
});
export type StoreSyncJobPayload = z.infer<typeof storeSyncJobPayloadSchema>;

export const runJobPayloadSchema = z.object({
  testRunId: z.uuid(),
});
export type RunJobPayload = z.infer<typeof runJobPayloadSchema>;

/** Any job tracked in test_jobs (discovery, sync, module jobs). */
export const stageJobPayloadSchema = runJobPayloadSchema.extend({
  jobType: z.string().min(1),
});
export type StageJobPayload = z.infer<typeof stageJobPayloadSchema>;

export const moduleJobPayloadSchema = stageJobPayloadSchema.extend({
  module: z.enum(AUDIT_MODULES),
});
export type ModuleJobPayload = z.infer<typeof moduleJobPayloadSchema>;

/** Outbox event types and the queue/job each one is dispatched to. */
export const OUTBOX_EVENTS = {
  testRunRequested: 'test-run.requested',
  /** Emails about it go out. */
  testRunFinished: 'test-run.finished',
  /** Its AI summary is written. */
  aiSummaryRequested: 'ai-summary.requested',
} as const;
export type OutboxEventType = (typeof OUTBOX_EVENTS)[keyof typeof OUTBOX_EVENTS];

/** Valkey pub/sub channel carrying live progress for one test run. */
export function runProgressChannel(testRunId: string): string {
  return `qa:run-progress:${testRunId}`;
}

/** Reads a design file from Figma: its frames when the version changed, renders of chosen ones. */
export const figmaSyncJobPayloadSchema = z.object({ figmaFileId: z.uuid() });
export type FigmaSyncJobPayload = z.infer<typeof figmaSyncJobPayloadSchema>;

export const reportJobPayloadSchema = z.object({ reportId: z.uuid() });
export type ReportJobPayload = z.infer<typeof reportJobPayloadSchema>;

export const scheduleJobPayloadSchema = z.object({ projectId: z.uuid() });
export type ScheduleJobPayload = z.infer<typeof scheduleJobPayloadSchema>;

export const notificationJobPayloadSchema = z.object({
  testRunId: z.uuid(),
  /** Emails an earlier attempt of this job already sent; a retry must not send them again. */
  sent: z.array(z.enum(['AUDIT_COMPLETED', 'NEW_CRITICAL_ISSUES'])).default([]),
});
export type NotificationJobPayload = z.infer<typeof notificationJobPayloadSchema>;
