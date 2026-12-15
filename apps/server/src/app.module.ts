import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import type { AppConfig } from './common/config/app-config.js';
import { ConfigModule } from './common/config/config.module.js';
import { CryptoModule } from './common/crypto/secret-box.js';
import { ApiExceptionFilter } from './common/errors/api-exception.filter.js';
import { createValidationPipe } from './common/errors/validation.js';
import { OriginGuard } from './common/http/origin.guard.js';
import { LoggingModule } from './common/logging/logging.module.js';
import { MailModule } from './common/mail/mail.module.js';
import { ObservabilityModule } from './common/observability/error-reporter.js';
import { PrismaModule } from './common/prisma/prisma.module.js';
import { QueueModule } from './common/queue/queue.module.js';
import { RedisModule } from './common/redis/redis.module.js';
import { StorageModule } from './common/storage/storage.module.js';
import { AiModule } from './modules/ai/ai.module.js';
import { AuditLogApiModule } from './modules/audit-logs/audit-log-api.module.js';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { SessionGuard } from './modules/auth/session.guard.js';
import { AutomationModule } from './modules/automation/automation.controller.js';
import { BillingApiModule } from './modules/billing/billing.module.js';
import { FigmaModule } from './modules/figma/figma.module.js';
import { HealthModule } from './modules/health/health.controller.js';
import { InvitationsModule } from './modules/invitations/invitations.module.js';
import { IssuesModule } from './modules/issues/issues.module.js';
import { OperationsModule } from './modules/operations/operations.module.js';
import { OrganizationsModule } from './modules/organizations/organizations.module.js';
import { PagesModule } from './modules/pages/pages.controller.js';
import { PlansApiModule } from './modules/plans/plans-api.module.js';
import { PrivacyModule } from './modules/privacy/privacy.module.js';
import { ProjectsModule } from './modules/projects/projects.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { ResultsModule } from './modules/results/results.module.js';
import { WorkspaceDeletionModule } from './modules/retention/retention.module.js';
import { RulesModule } from './modules/rules/rules.module.js';
import { StoreModule } from './modules/store/store.module.js';
import { TestRunsModule } from './modules/test-runs/test-runs.module.js';

/** Root module of the HTTP API process. Guards run in order: origin (CSRF) → session. */
@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        LoggingModule.forRoot(config, 'qa-api'),
        ObservabilityModule,
        PrismaModule,
        RedisModule,
        QueueModule,
        CryptoModule,
        StorageModule,
        MailModule,
        AuditLogsModule,
        HealthModule,
        PrivacyModule,
        AuthModule,
        OrganizationsModule,
        PlansApiModule,
        BillingApiModule,
        AuditLogApiModule,
        ProjectsModule,
        TestRunsModule,
        PagesModule,
        ResultsModule,
        IssuesModule,
        StoreModule,
        FigmaModule,
        AiModule,
        RulesModule,
        ReportsModule,
        AutomationModule,
        InvitationsModule,
        WorkspaceDeletionModule,
        OperationsModule,
      ],
      providers: [
        { provide: APP_FILTER, useClass: ApiExceptionFilter },
        { provide: APP_PIPE, useFactory: createValidationPipe },
        { provide: APP_GUARD, useClass: OriginGuard },
        { provide: APP_GUARD, useClass: SessionGuard },
      ],
    };
  }
}
