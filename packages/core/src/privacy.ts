import type { RetentionDto } from './api-types.js';

/** A company that handles data for whoever runs the platform. */
export interface SubProcessorDto {
  name: string;
  purpose: string;
  /** What it gets to see. */
  data: string;
  /** Country or region; null when it isn't known. */
  location: string | null;
}

/** What the privacy policy says about this deployment (P13-06, D-082): read from its settings. */
export interface PrivacyDto {
  /** Who runs it and answers for the data. */
  company: { name: string; address: string; email: string };
  subProcessors: SubProcessorDto[];
  retention: RetentionDto & {
    /** Days copies of crawled pages are kept. */
    pageCopyDays: number;
    /** Days after the last visit that a sign-in ends by itself. */
    sessionDays: number;
    /** Days until what was erased is gone from backups, too. */
    backupDays: number;
  };
  /** Plans are sold here, so payments are part of the policy. */
  sellsPlans: boolean;
}
