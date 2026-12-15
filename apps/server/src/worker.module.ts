import { type DynamicModule, Module } from '@nestjs/common';
import type { AppConfig } from './common/config/app-config.js';
import { ConfigModule } from './common/config/config.module.js';
import { CryptoModule } from './common/crypto/secret-box.js';
import { LoggingModule } from './common/logging/logging.module.js';
import { MailModule } from './common/mail/mail.module.js';
import { ObservabilityModule } from './common/observability/error-reporter.js';
import { PrismaModule } from './common/prisma/prisma.module.js';
import { QueueModule } from './common/queue/queue.module.js';
import { RedisModule } from './common/redis/redis.module.js';
import { StorageModule } from './common/storage/storage.module.js';
import { AiWorkerModule } from './modules/ai/ai.module.js';
import { RunSummaryHandler } from './modules/ai/run-summary.handler.js';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module.js';
import { ScheduleHandler } from './modules/automation/schedule.handler.js';
import { SchedulesWorkerModule } from './modules/automation/schedules-worker.module.js';
import { BrowserAuditModule } from './modules/browser-audit/browser-audit.module.js';
import { UiAuditHandler } from './modules/browser-audit/ui-audit.handler.js';
import { UxAuditHandler } from './modules/browser-audit/ux-audit.handler.js';
import { DiscoveryHandler } from './modules/discovery/discovery.handler.js';
import { DiscoveryModule } from './modules/discovery/discovery.module.js';
import { FigmaWorkerModule } from './modules/figma/figma.module.js';
import { FigmaSyncHandler } from './modules/figma/figma-sync.handler.js';
import { NotificationHandler } from './modules/notifications/notification.handler.js';
import { NotificationsWorkerModule } from './modules/notifications/notifications-worker.module.js';
import { OperationsWorkerModule } from './modules/operations/operations.module.js';
import { OrchestratorHandler } from './modules/orchestrator/orchestrator.handler.js';
import { OrchestratorModule } from './modules/orchestrator/orchestrator.module.js';
import { OutboxDispatcher } from './modules/outbox/outbox-dispatcher.service.js';
import { PerformanceModule } from './modules/performance/performance.module.js';
import { PerformanceAuditHandler } from './modules/performance/performance-audit.handler.js';
import { ReportHandler } from './modules/reports/report.handler.js';
import { ReportsWorkerModule } from './modules/reports/reports-worker.module.js';
import { MaintenanceHandler } from './modules/retention/maintenance.handler.js';
import { MaintenanceModule } from './modules/retention/retention.module.js';
import { CONTENT_AUDIT_HANDLERS } from './modules/rule-engine/content-audit.service.js';
import { RuleEngineModule } from './modules/rule-engine/rule-engine.module.js';
import { SecurityAuditHandler } from './modules/rule-engine/security-audit.handler.js';
import { SeoAuditHandler } from './modules/rule-engine/seo-audit.handler.js';
import { StorefrontAuditHandler } from './modules/rule-engine/storefront-audit.handler.js';
import { StoreSyncModule } from './modules/store/store.module.js';
import { StoreSyncHandler } from './modules/store/store-sync.handler.js';
import { QUEUE_HANDLERS, type QueueHandler } from './worker/queue-handler.js';
import { WorkerRunnerService } from './worker/worker-runner.service.js';

/** Root module of the worker process (no HTTP). Add each new queue handler to QUEUE_HANDLERS. */
@Module({})
export class WorkerModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        ConfigModule.forRoot(config),
        LoggingModule.forRoot(config, 'qa-worker'),
        ObservabilityModule,
        PrismaModule,
        RedisModule,
        QueueModule,
        CryptoModule,
        StorageModule,
        AuditLogsModule,
        OrchestratorModule,
        DiscoveryModule,
        RuleEngineModule,
        StoreSyncModule,
        BrowserAuditModule,
        ReportsWorkerModule,
        MailModule,
        NotificationsWorkerModule,
        SchedulesWorkerModule,
        PerformanceModule,
        FigmaWorkerModule,
        AiWorkerModule,
        MaintenanceModule,
        OperationsWorkerModule,
      ],
      providers: [
        OutboxDispatcher,
        WorkerRunnerService,
        {
          provide: QUEUE_HANDLERS,
          useFactory: (...handlers: (QueueHandler | QueueHandler[])[]) => handlers.flat(),
          inject: [
            OrchestratorHandler,
            DiscoveryHandler,
            StoreSyncHandler,
            SeoAuditHandler,
            SecurityAuditHandler,
            CONTENT_AUDIT_HANDLERS,
            StorefrontAuditHandler,
            UiAuditHandler,
            UxAuditHandler,
            ReportHandler,
            NotificationHandler,
            ScheduleHandler,
            PerformanceAuditHandler,
            FigmaSyncHandler,
            RunSummaryHandler,
            MaintenanceHandler,
          ],
        },
      ],
      exports: [OutboxDispatcher],
    };
  }
}
