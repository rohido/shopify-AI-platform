import { Module } from '@nestjs/common';
import { RunProgressService } from './run-progress.service.js';

@Module({
  providers: [RunProgressService],
  exports: [RunProgressService],
})
export class RunProgressModule {}
