import { invokeBackend } from '../backend';
import { toYmd } from '../../shared/utils/date';
import type {
  Completion,
  Plan,
  PlanSource,
  Task,
  TimeEntry,
} from '../../shared/types';

type CoreTaskInput = {
  id: string;
  title: string;
  daysOfWeek: readonly Task['daysOfWeek'][number][];
  durationMinutes: number | null;
  scheduledMinute: number | null;
  startYmd: string | null;
  completionLimit: number | null;
  occurrenceLimit: number | null;
  isActive: boolean;
  createdAtMillis: number;
  createdLocalDate: string;
  category: Task['category'];
};

type CoreCompletionInput = {
  taskId: string;
  planId: string | null;
  date: string;
};

type CoreTimeEntryInput = {
  id: string;
  taskId: string;
  planId: string | null;
  date: string;
  startedAt: string;
  endedAt: string | null;
  pausedAt: string | null;
  activeStartedAt: string | null;
  accumulatedMillis: number;
  startedAtMillis: number;
  endedAtMillis: number | null;
  pausedAtMillis: number | null;
  activeStartedAtMillis: number | null;
};

type CorePlanInput = {
  id: string;
  routineId: string | null;
  title: string | null;
  date: string;
  baselineDurationMinutes: number | null;
  durationOverrideMinutes: number | null;
  scheduledMinute: number | null;
  status: Plan['status'];
  movedToYmd: string | null;
  source: PlanSource;
};

export type CorePlan = CorePlanInput & {
  plannedDurationMinutes: number | null;
  effectiveDate: string;
  executable: boolean;
};

export type CoreScheduleSlot = {
  taskId: string;
  dates: string[];
  scheduledDates: string[];
  completedDates: string[];
  completionCount: number;
  plans: CorePlan[];
};

export type CoreWeeklyStats = {
  weekStart: string;
  totalRate: number;
  weekdayRate: number;
  weekendRate: number;
  dailyRate: number;
  customRate: number;
};

export type CoreRateStats = {
  scheduledCount: number;
  completedCount: number;
  rate: number;
};

export type CoreStatistics = {
  week: CoreWeeklyStats;
  weekRange: CoreRateStats;
  today: CoreRateStats;
  month: CoreRateStats;
  allTime: CoreRateStats;
  todayYmd: string;
  monthStartYmd: string;
  allStartYmd: string;
  weekEndYmd: string;
};

export type CoreReviewTotals = {
  plannedMinutes: number;
  actualMinutes: number;
  targetedActualMinutes: number;
  untargetedActualMinutes: number;
  varianceMinutes: number;
  targetedVarianceMinutes: number | null;
  executionRatio: number | null;
  plannedOccurrences: number;
  targetedPlannedOccurrences: number;
  openEndedOccurrences: number;
  completedOccurrences: number;
  unplannedActualMinutes: number;
};

export type CoreRoutineReview = {
  routineId: string;
  totals: CoreReviewTotals;
};

export type CoreReviewDay = {
  date: string;
  totals: CoreReviewTotals;
  routines: CoreRoutineReview[];
};

export type CoreReview = {
  startDate: string;
  endDate: string;
  totals: CoreReviewTotals;
  routines: CoreRoutineReview[];
  days: CoreReviewDay[];
};

export type CoreAverageBasis = 'executionDay' | 'scheduledDay' | 'calendarDay';

export type CoreAverageMetric = {
  numeratorMinutes: number;
  denominatorDays: number;
  averageMinutes: number | null;
  dailyInvestmentRatioPct: number | null;
};

export type CoreRoutineAverages = {
  executionDay: CoreAverageMetric;
  scheduledDay: CoreAverageMetric;
  calendarDay: CoreAverageMetric;
};

export type CoreRoutineDayStatus =
  | 'future'
  | 'incompleteSession'
  | 'executed'
  | 'zeroDurationRecorded'
  | 'noRecord'
  | 'skipped'
  | 'unscheduledExecution'
  | 'notScheduled';

export type CoreRoutineDayPoint = {
  date: string;
  plannedMinutes: number | null;
  hasTargetDuration: boolean;
  actualMinutes: number;
  scheduledActualMinutes: number;
  unscheduledActualMinutes: number;
  overtimeMinutes: number;
  sessionCount: number;
  hasIncompleteSession: boolean;
  isScheduled: boolean;
  isSkipped: boolean;
  isCompleted: boolean;
  targetAchieved: boolean;
  isFuture: boolean;
  isCurrentDay: boolean;
  status: CoreRoutineDayStatus;
};

export type CoreRoutineAnalyticsSummary = {
  totalActualMinutes: number;
  targetedActualMinutes: number;
  untargetedActualMinutes: number;
  scheduledActualMinutes: number;
  unscheduledActualMinutes: number;
  totalPlannedMinutes: number | null;
  varianceMinutes: number | null;
  timeAttainmentRatio: number | null;
  targetAchievedDays: number;
  targetedScheduledDays: number;
  targetAttainmentRatePct: number | null;
  executedDays: number;
  scheduledExecutedDays: number;
  unscheduledExecutionDays: number;
  scheduledDays: number;
  skippedDays: number;
  completedDays: number;
  zeroDurationRecordedDays: number;
  incompleteSessionDays: number;
  overtimeDays: number;
  overtimeMinutes: number;
  overlappingSessionsDetected: number;
  observedCalendarDays: number;
  isPartialPeriod: boolean;
  includesCurrentDay: boolean;
  averages: CoreRoutineAverages;
};

export type CoreRoutinePeriodDelta = {
  actualMinutesDelta: number;
  executionDayAverageDelta: number | null;
  scheduledDayAverageDelta: number | null;
  calendarDayAverageDelta: number | null;
  executionDayRatioDeltaPct: number | null;
  scheduledDayRatioDeltaPct: number | null;
  calendarDayRatioDeltaPct: number | null;
};

export type CoreRoutineTrendBucket = {
  startDate: string;
  endDate: string;
  observedEndDate: string | null;
  totalActualMinutes: number;
  totalPlannedMinutes: number;
  scheduledDays: number;
  executedDays: number;
  isPartialPeriod: boolean;
  averages: CoreRoutineAverages;
};

export type CoreRoutineAnalyticsPeriod = {
  startDate: string;
  endDate: string;
  observedEndDate: string | null;
  summary: CoreRoutineAnalyticsSummary;
  points: CoreRoutineDayPoint[];
};

export type CoreRoutineAnalyticsPeriodKind = 'week' | 'month' | 'lifetime' | 'custom';

export type CoreRoutineAnalytics = {
  routineId: string;
  periodKind: CoreRoutineAnalyticsPeriodKind;
  asOfDate: string;
  firstExecutionDate: string | null;
  current: CoreRoutineAnalyticsPeriod;
  previous: CoreRoutineAnalyticsPeriod | null;
  comparison: CoreRoutinePeriodDelta | null;
  weeklyChange: CoreRoutinePeriodDelta | null;
  monthlyChange: CoreRoutinePeriodDelta | null;
  trendBuckets: CoreRoutineTrendBucket[];
};

export type CoreRoutineComparisonItem = {
  routineId: string;
  totalActualMinutes: number;
  scheduledActualMinutes: number;
  unscheduledActualMinutes: number;
  totalPlannedMinutes: number;
  scheduledDays: number;
  executedDays: number;
  completedDays: number;
  observedCalendarDays: number;
  averages: CoreRoutineAverages;
};

export type CoreRoutinesComparison = {
  startDate: string;
  endDate: string;
  observedEndDate: string | null;
  observedCalendarDays: number;
  isPartialPeriod: boolean;
  includesCurrentDay: boolean;
  items: CoreRoutineComparisonItem[];
};

export type CoreTimeTotals = {
  plannedMinutes: number;
  actualMinutes: number;
  byTask: Array<{ taskId: string; actualMinutes: number }>;
};

export type CoreTargetReachedResult = {
  tasks: Array<{
    sessionId: string;
    taskId: string;
    title: string;
    actualMinutes: number;
    plannedMinutes: number;
  }>;
};
function assertFiniteMillis(value: string, field: string): number {
  const millis = new Date(value).getTime();
  if (!Number.isFinite(millis)) {
    throw new Error(`${field} must be a valid timestamp.`);
  }
  return millis;
}

function toCoreTask(task: Task): CoreTaskInput {
  const createdAtMillis = assertFiniteMillis(task.createdAt, 'createdAt');
  return {
    id: task.id,
    title: task.title,
    daysOfWeek: [...task.daysOfWeek],
    durationMinutes: task.durationMinutes,
    scheduledMinute: task.scheduledMinute ?? null,
    startYmd: task.startYmd ?? null,
    completionLimit: task.completionLimit ?? null,
    occurrenceLimit: task.occurrenceLimit ?? null,
    isActive: task.isActive,
    createdAtMillis,
    // Date conversion is deliberately at the desktop/local-time boundary.
    createdLocalDate: toYmd(new Date(createdAtMillis)),
    category: task.category,
  };
}

function toCoreCompletion(completion: Completion): CoreCompletionInput {
  return {
    taskId: completion.taskId,
    planId: completion.planId ?? null,
    date: completion.date,
  };
}

function toCoreTimeEntry(entry: TimeEntry): CoreTimeEntryInput {
  return {
    id: entry.id,
    taskId: entry.taskId,
    planId: entry.planId ?? null,
    date: entry.date,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    pausedAt: entry.pausedAt,
    activeStartedAt: entry.activeStartedAt,
    accumulatedMillis: entry.accumulatedMillis,
    startedAtMillis: assertFiniteMillis(entry.startedAt, 'startedAt'),
    endedAtMillis:
      entry.endedAt == null
        ? null
        : assertFiniteMillis(entry.endedAt, 'endedAt'),
    pausedAtMillis:
      entry.pausedAt == null
        ? null
        : assertFiniteMillis(entry.pausedAt, 'pausedAt'),
    activeStartedAtMillis:
      entry.activeStartedAt == null
        ? null
        : assertFiniteMillis(entry.activeStartedAt, 'activeStartedAt'),
  };
}

function toCorePlan(plan: Plan): CorePlanInput {
  return {
    id: plan.id,
    routineId: plan.routineId,
    title: plan.title ?? null,
    date: plan.date,
    baselineDurationMinutes: plan.baselineDurationMinutes,
    durationOverrideMinutes: plan.durationOverrideMinutes,
    scheduledMinute: plan.scheduledMinute ?? null,
    status: plan.status,
    movedToYmd: plan.movedToYmd,
    source: plan.source ?? localPlanSource(),
  };
}

function localPlanSource(): PlanSource {
  return {
    kind: 'local',
    providerId: null,
    calendarId: null,
    eventId: null,
    occurrenceId: null,
    availability: 'present',
  };
}

async function invokeCore<T>(
  command: string,
  request: Record<string, unknown>,
): Promise<T> {
  return invokeBackend<T>(command, { request });
}

export async function getVisibleScheduleSlots(input: {
  tasks: Task[];
  completions: Completion[];
  plans?: Plan[];
  weekStartYmd: string;
  includeArchived?: boolean;
}): Promise<CoreScheduleSlot[]> {
  return invokeCore<CoreScheduleSlot[]>('core_visible_schedule', {
    tasks: input.tasks.map(toCoreTask),
    completions: input.completions.map(toCoreCompletion),
    plans: (input.plans ?? []).map(toCorePlan),
    weekStartYmd: input.weekStartYmd,
    includeArchived: input.includeArchived ?? false,
  });
}

export async function hasVirtualPlanOnDateWithCore(input: {
  tasks: Task[];
  completions: Completion[];
  taskId: string;
  dateYmd: string;
}): Promise<boolean> {
  return invokeCore<boolean>('core_virtual_plan_exists', {
    tasks: input.tasks.map(toCoreTask),
    completions: input.completions.map(toCoreCompletion),
    taskId: input.taskId,
    dateYmd: input.dateYmd,
  });
}

export async function toggleCompletionWithCore(input: {
  tasks: Task[];
  completions: Completion[];
  plans?: Plan[];
  taskId: string;
  date: string;
}): Promise<{ completions: Completion[]; autoArchived: boolean }> {
  return invokeCore<{ completions: Completion[]; autoArchived: boolean }>(
    'core_toggle_completion',
    {
      tasks: input.tasks.map(toCoreTask),
      completions: input.completions.map(toCoreCompletion),
      plans: (input.plans ?? []).map(toCorePlan),
      taskId: input.taskId,
      date: input.date,
    },
  );
}

export async function getCoreStatistics(input: {
  tasks: Task[];
  completions: Completion[];
  plans?: Plan[];
  weekStartYmd: string;
  todayYmd: string;
  monthStartYmd: string;
}): Promise<CoreStatistics> {
  return invokeCore<CoreStatistics>('core_statistics', {
    tasks: input.tasks.map(toCoreTask),
    completions: input.completions.map(toCoreCompletion),
    plans: (input.plans ?? []).map(toCorePlan),
    weekStartYmd: input.weekStartYmd,
    todayYmd: input.todayYmd,
    monthStartYmd: input.monthStartYmd,
  });
}

export async function getCoreReview(input: {
  tasks: Task[];
  completions: Completion[];
  plans?: Plan[];
  timeEntries: TimeEntry[];
  startYmd: string;
  endYmd: string;
  nowIso: string;
}): Promise<CoreReview> {
  return invokeCore<CoreReview>('core_review', {
    tasks: input.tasks.map(toCoreTask),
    completions: input.completions.map(toCoreCompletion),
    plans: (input.plans ?? []).map(toCorePlan),
    timeEntries: input.timeEntries.map(toCoreTimeEntry),
    startYmd: input.startYmd,
    endYmd: input.endYmd,
    nowMillis: assertFiniteMillis(input.nowIso, 'nowIso'),
  });
}

export async function getCoreRoutineAnalytics(input: {
  tasks: Task[];
  completions: Completion[];
  plans?: Plan[];
  timeEntries: TimeEntry[];
  routineId: string;
  periodKind: CoreRoutineAnalyticsPeriodKind;
  anchorDateYmd: string;
  startYmd?: string;
  endYmd?: string;
  todayYmd: string;
  nowIso: string;
  includePreviousPeriod?: boolean;
}): Promise<CoreRoutineAnalytics> {
  return invokeCore<CoreRoutineAnalytics>('core_routine_analytics', {
    tasks: input.tasks.map(toCoreTask),
    completions: input.completions.map(toCoreCompletion),
    plans: (input.plans ?? []).map(toCorePlan),
    timeEntries: input.timeEntries.map(toCoreTimeEntry),
    routineId: input.routineId,
    periodKind: input.periodKind,
    anchorDateYmd: input.anchorDateYmd,
    startYmd: input.startYmd ?? null,
    endYmd: input.endYmd ?? null,
    todayYmd: input.todayYmd,
    nowMillis: assertFiniteMillis(input.nowIso, 'nowIso'),
    includePreviousPeriod: input.includePreviousPeriod ?? false,
  });
}

export async function getCoreRoutinesComparison(input: {
  tasks: Task[];
  completions: Completion[];
  plans?: Plan[];
  timeEntries: TimeEntry[];
  startYmd: string;
  endYmd: string;
  todayYmd: string;
  nowIso: string;
}): Promise<CoreRoutinesComparison> {
  return invokeCore<CoreRoutinesComparison>('core_routines_comparison', {
    tasks: input.tasks.map(toCoreTask),
    completions: input.completions.map(toCoreCompletion),
    plans: (input.plans ?? []).map(toCorePlan),
    timeEntries: input.timeEntries.map(toCoreTimeEntry),
    startYmd: input.startYmd,
    endYmd: input.endYmd,
    todayYmd: input.todayYmd,
    nowMillis: assertFiniteMillis(input.nowIso, 'nowIso'),
  });
}

export async function getCoreTimeTotals(input: {
  tasks: Task[];
  plans?: Plan[];
  timeEntries: TimeEntry[];
  dateYmd: string;
  nowIso: string;
  taskIds: string[];
}): Promise<CoreTimeTotals> {
  return invokeCore<CoreTimeTotals>('core_time_totals', {
    tasks: input.tasks.map(toCoreTask),
    plans: (input.plans ?? []).map(toCorePlan),
    timeEntries: input.timeEntries.map(toCoreTimeEntry),
    dateYmd: input.dateYmd,
    nowMillis: assertFiniteMillis(input.nowIso, 'nowIso'),
    taskIds: input.taskIds,
  });
}

export async function getRunningTaskIdWithCore(
  timeEntries: TimeEntry[],
): Promise<string | null> {
  return invokeCore<string | null>('core_running_task_id', {
    timeEntries: timeEntries.map(toCoreTimeEntry),
  });
}

export async function startTimerWithCore(input: {
  timeEntries: TimeEntry[];
  sessionId: string;
  taskId: string;
  planId?: string | null;
  dateYmd: string;
  startedAt: string;
}): Promise<TimeEntry[]> {
  return (
    await invokeCore<{ timeEntries: TimeEntry[] }>('core_start_timer', {
      timeEntries: input.timeEntries.map(toCoreTimeEntry),
      sessionId: input.sessionId,
      taskId: input.taskId,
      planId: input.planId ?? null,
      dateYmd: input.dateYmd,
      startedAt: input.startedAt,
      startedAtMillis: assertFiniteMillis(input.startedAt, 'startedAt'),
    })
  ).timeEntries;
}

export async function stopTimerWithCore(input: {
  timeEntries: TimeEntry[];
  taskId: string;
  dateYmd: string;
  endedAt: string;
}): Promise<TimeEntry[]> {
  return (
    await invokeCore<{ timeEntries: TimeEntry[] }>('core_stop_timer', {
      timeEntries: input.timeEntries.map(toCoreTimeEntry),
      taskId: input.taskId,
      dateYmd: input.dateYmd,
      endedAt: input.endedAt,
      endedAtMillis: assertFiniteMillis(input.endedAt, 'endedAt'),
    })
  ).timeEntries;
}

export async function getTargetReachedWithCore(input: {
  tasks: Task[];
  plans?: Plan[];
  timeEntries: TimeEntry[];
  nowIso: string;
}): Promise<CoreTargetReachedResult> {
  return invokeCore<CoreTargetReachedResult>('core_target_reached', {
    tasks: input.tasks.map(toCoreTask),
    plans: (input.plans ?? []).map(toCorePlan),
    timeEntries: input.timeEntries.map(toCoreTimeEntry),
    nowIso: input.nowIso,
    nowMillis: assertFiniteMillis(input.nowIso, 'nowIso'),
  });
}

export async function pauseTimerWithCore(input: {
  timeEntries: TimeEntry[];
  taskId: string;
  dateYmd: string;
  pausedAt: string;
}): Promise<TimeEntry[]> {
  return (
    await invokeCore<{ timeEntries: TimeEntry[] }>('core_pause_timer', {
      timeEntries: input.timeEntries.map(toCoreTimeEntry),
      taskId: input.taskId,
      dateYmd: input.dateYmd,
      pausedAt: input.pausedAt,
      pausedAtMillis: assertFiniteMillis(input.pausedAt, 'pausedAt'),
    })
  ).timeEntries;
}

export async function resumeTimerWithCore(input: {
  timeEntries: TimeEntry[];
  taskId: string;
  dateYmd: string;
  resumedAt: string;
}): Promise<TimeEntry[]> {
  return (
    await invokeCore<{ timeEntries: TimeEntry[] }>('core_resume_timer', {
      timeEntries: input.timeEntries.map(toCoreTimeEntry),
      taskId: input.taskId,
      dateYmd: input.dateYmd,
      resumedAt: input.resumedAt,
      resumedAtMillis: assertFiniteMillis(input.resumedAt, 'resumedAt'),
    })
  ).timeEntries;
}
