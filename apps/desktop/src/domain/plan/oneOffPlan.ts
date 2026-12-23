import type { Plan } from '../../shared/types';
import { isValidYmd } from '../../shared/utils/date';
import { isValidMinuteOfDay } from '../../shared/utils/timeOfDay';
import { localPlanSource } from './plan';

export type OneOffPlanInput = {
  title: string;
  date: string;
  durationMinutes: number | null;
  scheduledMinute: number | null;
};

export function createOneOffPlan(id: string, input: OneOffPlanInput): Plan {
  const title = input.title.trim();
  if (!title) throw new Error('Title is required.');
  if (title.length > 80) throw new Error('Title is too long (max 80 characters).');
  if (!isValidYmd(input.date)) throw new Error('Enter a valid calendar date.');
  let baselineDurationMinutes: number | null = null;
  if (input.durationMinutes !== null) {
    if (
      !Number.isInteger(input.durationMinutes) ||
      input.durationMinutes < 1 ||
      input.durationMinutes > 720
    ) {
      throw new Error('Planned duration must be a whole number from 1 to 720 minutes.');
    }
    baselineDurationMinutes = input.durationMinutes;
  }
  if (input.scheduledMinute != null && !isValidMinuteOfDay(input.scheduledMinute)) {
    throw new Error('Enter a valid time of day.');
  }

  return {
    id,
    routineId: null,
    title,
    date: input.date,
    baselineDurationMinutes,
    durationOverrideMinutes: null,
    scheduledMinute: input.scheduledMinute,
    status: 'planned',
    movedToYmd: null,
    source: localPlanSource,
  };
}

/** One reminder belongs to one Plan, so edits replace it instead of adding another. */
export function planReminderId(planId: string): string {
  return `plan-reminder:${planId}`;
}
