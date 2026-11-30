import type {
  StoreConnectionMode,
  StoreConnectionStatus,
  SyncRunStatus,
  SyncTrigger,
} from '@qa/core';
import type { Tone } from './tones';

export const CONNECTION_MODE_LABELS: Record<StoreConnectionMode, string> = {
  OAUTH: 'App install (OAuth)',
  CLIENT_CREDENTIALS: 'Client credentials',
  ACCESS_TOKEN: 'Admin API token',
};

export const CONNECTION_STATUS_META: Record<StoreConnectionStatus, { label: string; tone: Tone }> =
  {
    ACTIVE: { label: 'Connected', tone: 'success' },
    NEEDS_REAUTH: { label: 'Needs re-authorization', tone: 'warning' },
    DISCONNECTED: { label: 'Disconnected', tone: 'danger' },
  };

export const SYNC_STATUS_META: Record<SyncRunStatus, { label: string; tone: Tone }> = {
  PENDING: { label: 'Queued', tone: 'neutral' },
  RUNNING: { label: 'Syncing', tone: 'info' },
  COMPLETED: { label: 'Synced', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
};

export const SYNC_TRIGGER_LABELS: Record<SyncTrigger, string> = {
  CONNECT: 'after connecting',
  MANUAL: 'manual',
  AUDIT: 'audit',
  WEBHOOK: 'live update',
};
