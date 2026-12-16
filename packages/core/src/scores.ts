/** How a score from 0 to 100 reads, in the app and in reports alike: green, amber or red. */
export type ScoreBand = 'GOOD' | 'FAIR' | 'POOR';

export const scoreBand = (score: number): ScoreBand =>
  score >= 90 ? 'GOOD' : score >= 50 ? 'FAIR' : 'POOR';
