import { Controller, Get, Inject, Module } from '@nestjs/common';
import type { PrivacyDto } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import { Public } from '../../common/http/request-context.js';
import { DAY_MS } from '../../common/time/day.js';
import { subProcessorsOf } from './sub-processors.js';

/** What the privacy policy says about this deployment (P13-06, D-082); no policy without a company. */
@Controller('privacy')
@Public()
export class PrivacyController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  @Get()
  get(): PrivacyDto {
    const { company, supportEmail, retention, sessionTtlMs, billing } = this.config;
    if (!company || !supportEmail) {
      throw AppError.notFound('Privacy policy');
    }
    return {
      company: { name: company.name, address: company.address, email: supportEmail },
      subProcessors: subProcessorsOf(this.config, company.hosting),
      retention: {
        graceDays: retention.graceMs / DAY_MS,
        evidenceDays: retention.evidenceMs / DAY_MS,
        pageCopyDays: retention.pageCopiesMs / DAY_MS,
        sessionDays: sessionTtlMs / DAY_MS,
        backupDays: company.backupDays,
      },
      sellsPlans: billing !== null,
    };
  }
}

@Module({ controllers: [PrivacyController] })
export class PrivacyModule {}
