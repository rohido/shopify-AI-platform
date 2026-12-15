export const DAY_MS = 24 * 60 * 60 * 1000;

/** The moment `ms` before `now`: things older than that are due. */
export const before = (now: Date, ms: number): Date => new Date(now.getTime() - ms);
export const after = (now: Date, ms: number): Date => new Date(now.getTime() + ms);
