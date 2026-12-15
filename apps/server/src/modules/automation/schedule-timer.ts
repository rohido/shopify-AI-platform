import type { ScheduleFrequency } from '@qa/core';
import type { Queue } from 'bullmq';

const SCHEDULE_JOB = 'schedule.fire';
export const schedulerId = (projectId: string) => `schedule__${projectId}`;

export interface ScheduleTimes {
  frequency: ScheduleFrequency;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  hourUtc: number;
}

/** Cron pattern (UTC) of a schedule: every day, a weekday or a day of the month, at a full hour. */
export function cronOf({ frequency, dayOfWeek, dayOfMonth, hourUtc }: ScheduleTimes): string {
  const month = frequency === 'MONTHLY' ? (dayOfMonth ?? 1) : '*';
  const week = frequency === 'WEEKLY' ? (dayOfWeek ?? 1) : '*';
  return `0 ${hourUtc} ${month} * ${week}`;
}

/** Lets the queue fire a project's audits; the workers do the rest, whoever is signed in. */
export async function startTimer(
  queue: Queue,
  projectId: string,
  schedule: ScheduleTimes,
): Promise<void> {
  await queue.upsertJobScheduler(
    schedulerId(projectId),
    { pattern: cronOf(schedule), tz: 'UTC' },
    {
      name: SCHEDULE_JOB,
      data: { projectId },
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } },
    },
  );
}
