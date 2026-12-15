import { z } from 'zod';
import { paginationQuerySchema } from './schemas.js';

/** What a recorded action is about: the sections a workspace's audit log is filtered by (P13-03). */
export const AUDIT_LOG_AREAS = ['WORKSPACE', 'PROJECTS', 'AUDITS', 'INTEGRATIONS'] as const;
export type AuditLogArea = (typeof AUDIT_LOG_AREAS)[number];

/** Actions nobody signed in for: a schedule, the store itself or the platform's operator. */
export const SYSTEM_ACTOR = 'system';

export const auditLogQuerySchema = paginationQuerySchema.extend({
  area: z.enum(AUDIT_LOG_AREAS).optional(),
  actor: z.union([z.literal(SYSTEM_ACTOR), z.uuid()]).optional(),
  /** Only the last so many days; every entry without it. */
  days: z.coerce.number().int().min(1).max(3650).optional(),
});
export type AuditLogQuery = z.infer<typeof auditLogQuerySchema>;

/** Someone who did something in the workspace, also after they left it: the log's “who” filter. */
export interface AuditLogPersonDto {
  id: string;
  name: string;
  email: string | null;
}

/** One recorded action, in words. What it was recorded with (ids, raw metadata) stays on the server. */
export interface AuditLogEntryDto {
  id: string;
  at: string;
  /** Stable id of the action, e.g. `project.deleted`. */
  action: string;
  /** Null for an action this version no longer records. */
  area: AuditLogArea | null;
  title: string;
  /** What it was done to, and how: “Summer shop · SEO, UX”. */
  detail: string | null;
  /** Null when no person did it (`SYSTEM_ACTOR`); without an email once the account is gone. */
  actor: { name: string; email: string | null } | null;
}
