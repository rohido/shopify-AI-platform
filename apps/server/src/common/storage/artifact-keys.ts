/**
 * Where stored files live. The kind comes first, because S3 lifecycle rules match prefixes, and the
 * project second, so everything kept for one project can be erased by prefix.
 */
export const ARTIFACT_KINDS = [
  /** Page copies of a crawl (gzipped HTML). */
  'html',
  /** Screenshots of UI audits, with thumbnails, visual diffs and designs laid over them. */
  'captures',
  /** Screenshots and recordings of UX journeys. */
  'journeys',
  /** Renders of the Figma frames a project is compared with. */
  'designs',
  /** PDF reports. */
  'reports',
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/** The kinds that belong to one audit. */
export type AuditArtifactKind = Exclude<ArtifactKind, 'designs'>;

/** An audit, as far as its files go. */
export interface AuditRef {
  projectId: string;
  testRunId: string;
}

export const projectPrefix = (kind: ArtifactKind, projectId: string): string =>
  `${kind}/${projectId}/`;
export const auditPrefix = (kind: AuditArtifactKind, audit: AuditRef): string =>
  `${projectPrefix(kind, audit.projectId)}${audit.testRunId}/`;

export const pageCopyKey = (audit: AuditRef, pageId: string): string =>
  `${auditPrefix('html', audit)}${pageId}.html.gz`;
export const CAPTURE_FILES = ['full', 'thumb', 'diff', 'design', 'design-diff'] as const;
export const captureKey = (
  audit: AuditRef,
  captureId: string,
  variant: (typeof CAPTURE_FILES)[number],
): string => `${auditPrefix('captures', audit)}${captureId}-${variant}.webp`;
export const journeyScreenshotKey = (audit: AuditRef, resultId: string): string =>
  `${auditPrefix('journeys', audit)}${resultId}.webp`;
/** A failed journey's recording, stored once per session under its first failed result. */
export const journeyVideoKey = (audit: AuditRef, resultId: string): string =>
  `${auditPrefix('journeys', audit)}${resultId}.webm`;
export const reportKey = (audit: AuditRef, reportId: string): string =>
  `${auditPrefix('reports', audit)}${reportId}.pdf`;
export const designFilePrefix = (projectId: string, fileId: string): string =>
  `${projectPrefix('designs', projectId)}${fileId}/`;
/** A screenshot uploaded as a page's reference (P10-02). */
export const designUploadKey = (
  projectId: string,
  referenceId: string,
  variant: 'full' | 'thumb',
): string => `${projectPrefix('designs', projectId)}uploads/${referenceId}-${variant}.webp`;
export const designKey = (
  projectId: string,
  fileId: string,
  frameId: string,
  variant: 'full' | 'thumb',
): string => `${designFilePrefix(projectId, fileId)}${frameId}-${variant}.webp`;
