import { beforeEach, describe, expect, mock, test } from 'bun:test';

const calls: Array<{ command: string; request: Record<string, unknown> }> = [];

mock.module('@tauri-apps/api/core', () => ({
  invoke: async (
    command: string,
    payload: { request: Record<string, unknown> },
  ) => {
    calls.push({ command, request: payload.request });
    switch (command) {
      case 'core_visible_schedule':
        return [
          {
            taskId: 'task-1',
            dates: ['2026-01-05'],
            scheduledDates: ['2026-01-05'],
            completedDates: [],
            completionCount: 0,
          },
        ];
      case 'core_toggle_completion':
        return {
          completions: [{ taskId: 'task-1', date: '2026-01-05' }],
          autoArchived: false,
        };
      case 'core_statistics':
        return {
          week: {
            weekStart: '2026-01-05',
            totalRate: 100,
            weekdayRate: 100,
            weekendRate: 0,
            dailyRate: 0,
            customRate: 0,
          },
          weekRange: { scheduledCount: 1, completedCount: 1, rate: 100 },
          today: { scheduledCount: 1, completedCount: 1, rate: 100 },
          month: { scheduledCount: 1, completedCount: 1, rate: 100 },
          allTime: { scheduledCount: 1, completedCount: 1, rate: 100 },
          todayYmd: '2026-01-05',
          monthStartYmd: '2026-01-01',
          allStartYmd: '2026-01-05',
          weekEndYmd: '2026-01-11',
        };
      case 'core_review':
        return {
          startDate: '2026-01-05',
          endDate: '2026-01-11',
          totals: {
            plannedMinutes: 30,
            actualMinutes: 45,
            varianceMinutes: 15,
            executionRatio: 1.5,
            plannedOccurrences: 1,
            completedOccurrences: 1,
            unplannedActualMinutes: 0,
          },
          routines: [],
          days: [],
        };
      case 'core_routine_analytics':
        return {
          routineId: 'task-1',
          periodKind: 'week',
          asOfDate: '2026-01-11',
          firstExecutionDate: '2026-01-05',
          current: {
            startDate: '2026-01-05',
            endDate: '2026-01-11',
            observedEndDate: '2026-01-11',
            summary: {
              totalActualMinutes: 45,
              scheduledActualMinutes: 45,
              unscheduledActualMinutes: 0,
              totalPlannedMinutes: 150,
              varianceMinutes: -105,
              timeAttainmentRatio: 0.3,
              targetAchievedDays: 1,
              targetAttainmentRatePct: 20,
              executedDays: 1,
              scheduledExecutedDays: 1,
              unscheduledExecutionDays: 0,
              scheduledDays: 5,
              skippedDays: 0,
              completedDays: 1,
              zeroDurationRecordedDays: 0,
              incompleteSessionDays: 0,
              overtimeDays: 1,
              overtimeMinutes: 15,
              overlappingSessionsDetected: 0,
              observedCalendarDays: 7,
              isPartialPeriod: false,
              includesCurrentDay: true,
              averages: {
                executionDay: { numeratorMinutes: 45, denominatorDays: 1, averageMinutes: 45, dailyInvestmentRatioPct: 3.125 },
                scheduledDay: { numeratorMinutes: 45, denominatorDays: 5, averageMinutes: 9, dailyInvestmentRatioPct: 0.625 },
                calendarDay: { numeratorMinutes: 45, denominatorDays: 7, averageMinutes: 45 / 7, dailyInvestmentRatioPct: (45 / 7 / 1440) * 100 },
              },
            },
            points: [],
          },
          previous: null,
          comparison: null,
          weeklyChange: null,
          monthlyChange: null,
          trendBuckets: [],
        };
      case 'core_routines_comparison':
        return {
          startDate: '2026-01-05',
          endDate: '2026-01-11',
          observedEndDate: '2026-01-11',
          observedCalendarDays: 7,
          isPartialPeriod: false,
          includesCurrentDay: true,
          items: [],
        };
      case 'core_time_totals':
        return { plannedMinutes: 30, actualMinutes: 90, byTask: [] };
      case 'core_running_task_id':
        return 'task-1';
      case 'core_start_timer':
      case 'core_stop_timer':
      case 'core_pause_timer':
      case 'core_resume_timer':
        return { timeEntries: [] };
      case 'core_target_reached':
        return { tasks: [] };
      default:
        throw new Error(`unexpected command: ${command}`);
    }
  },
}));

Object.assign(globalThis, {
  window: {},
  __TAURI_INTERNALS__: {},
});

const {
  getCoreReview,
  getCoreRoutineAnalytics,
  getCoreRoutinesComparison,
  getCoreStatistics,
  getCoreTimeTotals,
  getRunningTaskIdWithCore,
  getVisibleScheduleSlots,
  getTargetReachedWithCore,
  pauseTimerWithCore,
  resumeTimerWithCore,
  startTimerWithCore,
  stopTimerWithCore,
  toggleCompletionWithCore,
} = await import('../src/infrastructure/tauri/core.ts');

const task = {
  id: 'task-1',
  title: 'Focus',
  description: '',
  category: 'weekday' as const,
  daysOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] as const,
  durationMinutes: 30,
  startYmd: null,
  completionLimit: 3,
  occurrenceLimit: 5,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('desktop core adapter', () => {
  beforeEach(() => calls.splice(0));

  test('sends local task and completion records to core schedule rules', async () => {
    const result = await getVisibleScheduleSlots({
      tasks: [task],
      completions: [],
      weekStartYmd: '2026-01-05',
    });

    expect(result[0]?.scheduledDates).toEqual(['2026-01-05']);
    expect(calls[0]?.command).toBe('core_visible_schedule');
    expect(
      (calls[0]?.request.tasks as Array<{ createdLocalDate: string }>)[0]
        ?.createdLocalDate,
    ).toBe('2026-01-01');
    expect(
      (calls[0]?.request.tasks as Array<Record<string, unknown>>)[0],
    ).toMatchObject({ completionLimit: 3, occurrenceLimit: 5 });
  });

  test('routes completion, statistics, time, and session operations through commands', async () => {
    await toggleCompletionWithCore({
      tasks: [task],
      completions: [],
      taskId: task.id,
      date: '2026-01-05',
    });
    await getCoreStatistics({
      tasks: [task],
      completions: [],
      plans: [
        {
          id: 'routine-plan:6:task-1:2026-01-05',
          routineId: task.id,
          date: '2026-01-05',
          baselineDurationMinutes: 30,
          durationOverrideMinutes: null,
          status: 'planned',
          movedToYmd: null,
        },
      ],
      weekStartYmd: '2026-01-05',
      todayYmd: '2026-01-05',
      monthStartYmd: '2026-01-01',
    });
    await getCoreTimeTotals({
      tasks: [task],
      timeEntries: [],
      dateYmd: '2026-01-05',
      nowIso: '2026-01-05T10:00:00.000Z',
      taskIds: [task.id],
    });
    await getRunningTaskIdWithCore([
      {
        id: 'session-1',
        taskId: task.id,
        date: '2026-01-05',
        startedAt: '2026-01-05T10:00:00.000Z',
        endedAt: null,
        pausedAt: '2026-01-05T10:10:00.000Z',
        activeStartedAt: null,
        accumulatedMillis: 10 * 60 * 1000,
        minutes: 10,
      },
    ]);
    expect(
      (calls[3]?.request.timeEntries as Array<Record<string, unknown>>)[0],
    ).toMatchObject({
      pausedAt: '2026-01-05T10:10:00.000Z',
      accumulatedMillis: 10 * 60 * 1000,
      pausedAtMillis: Date.parse('2026-01-05T10:10:00.000Z'),
    });
    await startTimerWithCore({
      timeEntries: [],
      sessionId: 'session-1',
      taskId: task.id,
      dateYmd: '2026-01-05',
      startedAt: '2026-01-05T10:00:00.000Z',
    });
    await stopTimerWithCore({
      timeEntries: [],
      taskId: task.id,
      dateYmd: '2026-01-05',
      endedAt: '2026-01-05T10:01:00.000Z',
    });
    await pauseTimerWithCore({
      timeEntries: [],
      taskId: task.id,
      dateYmd: '2026-01-05',
      pausedAt: '2026-01-05T10:01:00.000Z',
    });
    await resumeTimerWithCore({
      timeEntries: [],
      taskId: task.id,
      dateYmd: '2026-01-05',
      resumedAt: '2026-01-05T10:02:00.000Z',
    });
    await getTargetReachedWithCore({
      tasks: [task],
      timeEntries: [],
      nowIso: '2026-01-05T10:03:00.000Z',
    });

    expect(calls.map((call) => call.command)).toEqual([
      'core_toggle_completion',
      'core_statistics',
      'core_time_totals',
      'core_running_task_id',
      'core_start_timer',
      'core_stop_timer',
      'core_pause_timer',
      'core_resume_timer',
      'core_target_reached',
    ]);
    expect(calls[1]?.request.plans).toEqual([
      expect.objectContaining({
        routineId: task.id,
        date: '2026-01-05',
      }),
    ]);
  });

  test('checks a target without changing timer or completion records', async () => {
    const result = await getTargetReachedWithCore({
      tasks: [task],
      timeEntries: [],
      nowIso: '2026-01-05T10:01:00.000Z',
    });

    expect(result.tasks).toEqual([]);
    expect(calls[0]?.command).toBe('core_target_reached');
  });

  test('routes planned-vs-actual review through the core adapter', async () => {
    const result = await getCoreReview({
      tasks: [task],
      completions: [],
      plans: [],
      timeEntries: [],
      startYmd: '2026-01-05',
      endYmd: '2026-01-11',
      nowIso: '2026-01-11T10:00:00.000Z',
    });

    expect(result.totals).toMatchObject({
      plannedMinutes: 30,
      actualMinutes: 45,
      varianceMinutes: 15,
      executionRatio: 1.5,
    });
    expect(calls[0]?.command).toBe('core_review');
    expect(calls[0]?.request).toMatchObject({
      startYmd: '2026-01-05',
      endYmd: '2026-01-11',
      nowMillis: Date.parse('2026-01-11T10:00:00.000Z'),
    });
  });

  test('routes routine analytics and cross-routine comparison through the core adapter', async () => {
    const analytics = await getCoreRoutineAnalytics({
      tasks: [task],
      completions: [],
      plans: [],
      timeEntries: [],
      routineId: task.id,
      periodKind: 'week',
      anchorDateYmd: '2026-01-11',
      todayYmd: '2026-01-11',
      nowIso: '2026-01-11T10:00:00.000Z',
      includePreviousPeriod: true,
    });
    const comparison = await getCoreRoutinesComparison({
      tasks: [task],
      completions: [],
      plans: [],
      timeEntries: [],
      startYmd: '2026-01-05',
      endYmd: '2026-01-11',
      todayYmd: '2026-01-11',
      nowIso: '2026-01-11T10:00:00.000Z',
    });

    expect(analytics.routineId).toBe('task-1');
    expect(comparison.observedCalendarDays).toBe(7);
    expect(calls.map((c) => c.command)).toEqual([
      'core_routine_analytics',
      'core_routines_comparison',
    ]);
    expect(calls[0]?.request).toMatchObject({
      routineId: 'task-1',
      periodKind: 'week',
      includePreviousPeriod: true,
    });
  });
});
