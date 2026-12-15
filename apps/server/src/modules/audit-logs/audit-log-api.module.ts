import { Controller, Get, Module, Query, type StreamableFile, UseGuards } from '@nestjs/common';
import {
  type AuditLogEntryDto,
  type AuditLogPersonDto,
  type AuditLogQuery,
  auditLogQuerySchema,
  type Paginated,
} from '@qa/core';
import { csvFile } from '../../common/http/csv.js';
import { CurrentOrg, MinRole, type OrgContext } from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { AuditLogQueryService } from './audit-log-query.service.js';

const CSV_HEADER = ['at', 'actor', 'actor_email', 'area', 'action', 'title', 'detail'];

/** The workspace's audit log (P13-03): admins only, as it names people and what they did. */
@Controller('organizations/:organizationId/audit-log')
@UseGuards(OrgGuard)
@MinRole('ADMIN')
export class AuditLogController {
  constructor(private readonly auditLog: AuditLogQueryService) {}

  @Get()
  list(
    @CurrentOrg() org: OrgContext,
    @Query({ schema: auditLogQuerySchema }) query: AuditLogQuery,
  ): Promise<Paginated<AuditLogEntryDto>> {
    return this.auditLog.list(org.organizationId, query);
  }

  @Get('people')
  people(@CurrentOrg() org: OrgContext): Promise<AuditLogPersonDto[]> {
    return this.auditLog.people(org.organizationId);
  }

  /** CSV of every entry matching the filters. */
  @Get('export')
  export(
    @CurrentOrg() org: OrgContext,
    @Query({ schema: auditLogQuerySchema }) query: AuditLogQuery,
  ): StreamableFile {
    return csvFile(
      'audit-log.csv',
      CSV_HEADER,
      this.auditLog.exportRows(org.organizationId, query),
    );
  }
}

@Module({
  imports: [OrganizationsModule],
  controllers: [AuditLogController],
  providers: [AuditLogQueryService],
})
export class AuditLogApiModule {}
