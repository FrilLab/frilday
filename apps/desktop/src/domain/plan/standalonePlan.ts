import type { DayOfWeek, Plan, Task } from '../../shared/types';
import { dayOfWeek } from '../../shared/utils/date';
import { localPlanSource } from './plan';

/** A Plan without a Routine: a FrilDay one-off or an imported event. */
export function isStandalonePlan(plan: Plan): boolean {
  return plan.routineId == null;
}

export function isExternalPlan(plan: Plan): boolean {
  return plan.source?.kind === 'externalCalendar' && isStandalonePlan(plan);
}

/** A user-owned date-specific Plan that is not derived from a Routine. */
export function isOneOffPlan(plan: Plan): boolean {
  return isStandalonePlan(plan) && !isExternalPlan(plan);
}

export function isExternalTask(task: Task): boolean {
  return task.source?.kind === 'externalCalendar';
}

/** Only synthetic standalone tasks carry a source marker. */
export function isStandaloneTask(task: Task): boolean {
  return task.source != null;
}

export function isOneOffTask(task: Task): boolean {
  return task.source?.kind === 'local';
}

export function effectivePlanDate(plan: Plan): string {
  return plan.status === 'moved' ? plan.movedToYmd ?? plan.date : plan.date;
}

export function planIsExecutable(plan: Plan): boolean {
  return (
    isStandalonePlan(plan) &&
    plan.status !== 'skipped' &&
    (plan.source?.availability ?? 'present') === 'present'
  );
}

/** Project a standalone Plan into the task-shaped view used by timer surfaces. */
export function standalonePlanToTask(
  plan: Plan,
  fallbackTitle = 'Imported calendar event',
): Task | null {
  if (!isStandalonePlan(plan)) return null;

  const date = effectivePlanDate(plan);
  const durationMinutes =
    plan.durationOverrideMinutes ?? plan.baselineDurationMinutes;
  const localDate = new Date(`${date}T00:00:00`);
  const weekday: DayOfWeek = dayOfWeek(localDate);

  return {
    id: plan.id,
    title: plan.title?.trim() || fallbackTitle,
    description: '',
    category: 'custom',
    daysOfWeek: [weekday],
    durationMinutes,
    scheduledMinute: plan.scheduledMinute ?? null,
    startYmd: date,
    completionLimit: null,
    occurrenceLimit: null,
    isActive: planIsExecutable(plan),
    createdAt: `${date}T00:00:00.000Z`,
    source: plan.source ?? localPlanSource,
  };
}
