import { Module } from '@nestjs/common';
import { OrgGuard } from './org.guard.js';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsService } from './organizations.service.js';

@Module({
  controllers: [OrganizationsController],
  providers: [OrganizationsService, OrgGuard],
  exports: [OrganizationsService, OrgGuard],
})
export class OrganizationsModule {}
