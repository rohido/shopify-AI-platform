import { Module } from '@nestjs/common';
import { RuleSettingsService } from './rule-settings.service.js';
import { RulesController } from './rules.controller.js';

@Module({
  controllers: [RulesController],
  providers: [RuleSettingsService],
})
export class RulesModule {}
