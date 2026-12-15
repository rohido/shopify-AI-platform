import { Module } from '@nestjs/common';
import { PlansService } from './plans.service.js';
import { UsageService } from './usage.service.js';

/** Plans and usage for the modules that check or meter them, in the API and the worker. */
@Module({
  providers: [PlansService, UsageService],
  exports: [PlansService, UsageService],
})
export class PlansModule {}
