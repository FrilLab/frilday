import type { Completion, DayOfWeek, PlanSource, Task } from '../../shared/types';
import { compareTimeOfDay } from '../../shared/utils/timeOfDay';
import { WEEK_ORDER } from './scheduleView';

export const DEFAULT_DAILY_CAPACITY_MINUTES = 8 * 60;
export const MIN_DAILY_CAPACITY_MINUTES = 1;
export const MAX_DAILY_CAPACITY_MINUTES = 24 * 60;

// Kept as a compatibility alias for callers that used the original fixed
// threshold before daily capacity became configurable.
export const OVERLOADED_DAY_MINUTES = DEFAULT_DAILY_CAPACITY_MINUTES;

export type WeeklyPlanProjection = {
  id: string;
  routineId: string | null;
  date: string;
  baselineDurationMinutes: number | null;
  plannedDurationMinutes: number | null;
  durationOverrideMinutes: number | null;
  scheduledMinute?: number | null;
  status: 'planned' | 'skipped' | 'moved';
  effectiveDate: string;
  movedToYmd: string | null;
  executable: boolean;
  source?: PlanSource;
};

export type WeeklyScheduleSlot = {
  taskId: string;
  plans?: readonly WeeklyPlanProjection[];
};

export type WeeklyPlanItem = {
  task: Task;
  plan: WeeklyPlanProjection;
  dateYmd: string;
  completed: boolean;
  memoText?: string;
};

export type WeeklyDayBudget = {
  day: DayOfWeek;
  dateYmd: string;
  plans: WeeklyPlanItem[];
  plannedMinutes: number;
  skippedMinutes: number;
  completedCount: number;
  capacityMinutes: number;
  overloaded: boolean;
};

/**
 * Past weekly plans are historical context in the planner and cannot be
 * adjusted from this view. YYYY-MM-DD strings sort chronologically.
 */
export function canAdjustPlanDate(dateYmd: string, todayYmd: string): boolean {
  return dateYmd >= todayYmd;
}

function isCompletionForPlan(
  completions: Completion[],
  item: WeeklyPlanItem,
): boolean {
  return completions.some(
    (completion) =>
      completion.planId === item.plan.id ||
      (completion.planId == null &&
        completion.taskId === item.task.id &&
        completion.date === item.dateYmd),
  );
}

/**
 * Convert core's schedule projection into the seven day buckets used by the
 * weekly planner. Skipped Plans remain in their day bucket for visibility,
 * but never contribute to the executable time budget.
 */
export function buildWeeklyTimeBudget(input: {
  tasks: Task[];
  scheduleSlots: readonly WeeklyScheduleSlot[];
  weekDates: readonly string[];
  completions: Completion[];
  getMemoText?: (taskId: string, date: string) => string;
  dailyCapacityMinutes?: number;
}): WeeklyDayBudget[] {
  const slotsByTask = new Map(
    input.scheduleSlots.map((slot) => [slot.taskId, slot]),
  );
  const dailyCapacityMinutes =
    Number.isInteger(input.dailyCapacityMinutes) &&
    input.dailyCapacityMinutes! >= MIN_DAILY_CAPACITY_MINUTES &&
    input.dailyCapacityMinutes! <= MAX_DAILY_CAPACITY_MINUTES
      ? input.dailyCapacityMinutes!
      : DEFAULT_DAILY_CAPACITY_MINUTES;

  return input.weekDates.slice(0, 7).map((dateYmd, index) => {
    const day = WEEK_ORDER[index] ?? 'Sun';
    const plans = input.tasks
      .flatMap((task) => {
        const slot = slotsByTask.get(task.id);
        return (slot?.plans ?? [])
          .filter((plan) => plan.effectiveDate === dateYmd)
          .map((plan) => {
            const item: WeeklyPlanItem = {
              task,
              plan,
              dateYmd,
              completed: false,
              memoText: input.getMemoText?.(task.id, dateYmd) || undefined,
            };
            return {
              ...item,
              completed: isCompletionForPlan(input.completions, item),
            };
          });
      })
      .sort((left, right) => {
        if (left.plan.executable !== right.plan.executable) {
          return left.plan.executable ? -1 : 1;
        }
        const byTime = compareTimeOfDay(
          left.plan.scheduledMinute,
          right.plan.scheduledMinute,
        );
        if (byTime !== 0) return byTime;
        const leftDuration = left.plan.plannedDurationMinutes ?? -1;
        const rightDuration = right.plan.plannedDurationMinutes ?? -1;
        if (leftDuration !== rightDuration) {
          return rightDuration - leftDuration;
        }
        if (left.task.category !== right.task.category) {
          return left.task.category.localeCompare(right.task.category);
        }
        return left.task.title.localeCompare(right.task.title);
      });

    const plannedMinutes = plans.reduce(
      (total, item) =>
        total +
        (item.plan.executable ? (item.plan.plannedDurationMinutes ?? 0) : 0),
      0,
    );
    const skippedMinutes = plans.reduce(
      (total, item) =>
        total +
        (item.plan.executable ? 0 : (item.plan.plannedDurationMinutes ?? 0)),
      0,
    );

    return {
      day,
      dateYmd,
      plans,
      plannedMinutes,
      skippedMinutes,
      completedCount: plans.filter((item) => item.completed).length,
      capacityMinutes: dailyCapacityMinutes,
      overloaded: plannedMinutes > dailyCapacityMinutes,
    };
  });
}

export function totalPlannedMinutes(days: WeeklyDayBudget[]): number {
  return days.reduce((total, day) => total + day.plannedMinutes, 0);
}
