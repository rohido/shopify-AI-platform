/** Why a Figma request didn't give us what we asked for. */
export type FigmaErrorKind =
  /** Figma refused the token: wrong, expired, revoked or missing a scope. */
  | 'AUTH'
  /** The token works but can't open this file, or the file doesn't exist. */
  | 'NOT_FOUND'
  /** The seat's or plan's request limit is used up (`retryAfterS` says until when). */
  | 'RATE_LIMITED'
  /** More than we take in one response (`FIGMA_MAX_FILE_MB`). */
  | 'TOO_LARGE'
  /** Figma answered something we can't use (an error status or an unexpected shape). */
  | 'BAD_RESPONSE'
  /** Figma couldn't be reached. */
  | 'UNAVAILABLE';

/** What Figma says about a limit it applied (`429` headers). */
export interface FigmaRateLimit {
  retryAfterS: number | null;
  /** The plan of the file's workspace: `starter`, `pro`, `org`, `enterprise`, `student`. */
  planTier: string | null;
  /** `low` for View and Collab seats, `high` for Full and Dev seats. */
  limitType: string | null;
  /** Where Figma suggests upgrading the plan or seat. */
  upgradeLink: string | null;
}

export class FigmaApiError extends Error {
  constructor(
    readonly kind: FigmaErrorKind,
    message: string,
    readonly status: number | null = null,
    readonly rateLimit: FigmaRateLimit | null = null,
  ) {
    super(message);
    this.name = 'FigmaApiError';
  }
}
