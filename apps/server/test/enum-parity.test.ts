import {
  AUDIT_MODULES,
  COLLECTION_TYPES,
  DISCOVERY_SOURCES,
  INVENTORY_POLICIES,
  MEMBER_ROLES,
  PAGE_TYPES,
  PLATFORMS,
  PRODUCT_STATUSES,
  PROJECT_ENVIRONMENTS,
  PROJECT_STATUSES,
  STORE_CONNECTION_MODES,
  STORE_CONNECTION_STATUSES,
  SYNC_RUN_STATUSES,
  SYNC_TRIGGERS,
  TEST_JOB_STATUSES,
  TEST_RUN_STATUSES,
  VERIFICATION_METHODS,
  VERIFICATION_STATUSES,
} from '@qa/core';
import { describe, expect, it } from 'vitest';
import {
  AuditModule,
  CollectionType,
  DiscoverySource,
  InventoryPolicy,
  MemberRole,
  PageType,
  Platform,
  ProductStatus,
  ProjectEnvironment,
  ProjectStatus,
  StoreConnectionMode,
  StoreConnectionStatus,
  SyncRunStatus,
  SyncTrigger,
  TestJobStatus,
  TestRunStatus,
  VerificationMethod,
  VerificationStatus,
} from '../src/generated/prisma/enums.js';

/** The database enums and the shared @qa/core vocabularies must never drift apart. */
describe('enum parity between Prisma and @qa/core', () => {
  it.each([
    ['MemberRole', MemberRole, MEMBER_ROLES],
    ['AuditModule', AuditModule, AUDIT_MODULES],
    ['Platform', Platform, PLATFORMS],
    ['ProjectEnvironment', ProjectEnvironment, PROJECT_ENVIRONMENTS],
    ['ProjectStatus', ProjectStatus, PROJECT_STATUSES],
    ['TestRunStatus', TestRunStatus, TEST_RUN_STATUSES],
    ['TestJobStatus', TestJobStatus, TEST_JOB_STATUSES],
    ['PageType', PageType, PAGE_TYPES],
    ['DiscoverySource', DiscoverySource, DISCOVERY_SOURCES],
    ['StoreConnectionMode', StoreConnectionMode, STORE_CONNECTION_MODES],
    ['StoreConnectionStatus', StoreConnectionStatus, STORE_CONNECTION_STATUSES],
    ['SyncRunStatus', SyncRunStatus, SYNC_RUN_STATUSES],
    ['SyncTrigger', SyncTrigger, SYNC_TRIGGERS],
    ['ProductStatus', ProductStatus, PRODUCT_STATUSES],
    ['InventoryPolicy', InventoryPolicy, INVENTORY_POLICIES],
    ['CollectionType', CollectionType, COLLECTION_TYPES],
    ['VerificationStatus', VerificationStatus, VERIFICATION_STATUSES],
    ['VerificationMethod', VerificationMethod, VERIFICATION_METHODS],
  ])('%s', (_name, prismaEnum, coreValues) => {
    expect(Object.values(prismaEnum)).toEqual([...coreValues]);
  });
});
