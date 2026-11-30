import { Module } from '@nestjs/common';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { ReportModelModule } from './report-model.module.js';
import { ReportsController, ShareController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

/** API side of reports and share links (P6-02, P6-03, P6-06). */
@Module({
  imports: [OrganizationsModule, ReportModelModule],
  controllers: [ReportsController, ShareController],
  providers: [ReportsService],
})
export class ReportsModule {}
