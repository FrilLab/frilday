import type { Plan } from '../../shared/types';
import { isValidYmd } from '../../shared/utils/date';
import { isValidMinuteOfDay } from '../../shared/utils/timeOfDay';
import { localPlanSource } from './plan';
import { message } from '../../i18n/current';

export type OneOffPlanInput = {
  title: string;
  date: string;
  durationMinutes: number | null;
  scheduledMinute: number | null;
};

export function createOneOffPlan(id: string, input: OneOffPlanInput): Plan {
  const title = input.title.trim();
  if (!title) throw new Error(message('task.validation.titleRequired'));
  if (title.length > 80) throw new Error(message('task.validation.titleTooLong'));
  if (!isValidYmd(input.date)) throw new Error(message('task.validation.invalidDate'));
  let baselineDurationMinutes: number | null = null;
  if (input.durationMinutes !== null) {
    if (
      !Number.isInteger(input.durationMinutes) ||
      input.durationMinutes < 1 ||
      input.durationMinutes > 720
    ) {
      throw new Error(message('task.validation.durationInvalid'));
    }
    baselineDurationMinutes = input.durationMinutes;
  }
  if (input.scheduledMinute != null && !isValidMinuteOfDay(input.scheduledMinute)) {
    throw new Error(message('task.validation.invalidTime'));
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
