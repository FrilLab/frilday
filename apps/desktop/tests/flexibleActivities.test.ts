import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTaskEntity, updateTaskEntity } from '../src/domain/task/taskFactory';
import { createOneOffPlan } from '../src/domain/plan/oneOffPlan';
import { PlanSchema, TaskSchema } from '../src/shared/schemas';
import {
  getActiveTimerViewModel,
  getTrackedElapsedSeconds,
} from '../src/features/timer/activeTimerModel';
import { ActiveTimer } from '../src/features/timer/components/ActiveTimer';
import { projectMiniTimerSnapshot } from '../src/features/timer/miniTimerModel';
import { MiniTimerView } from '../src/features/timer/components/MiniTimerView';
import { TaskForm } from '../src/features/task/components/TaskForm';
import { OneOffPlanDialog } from '../src/features/plan/components/OneOffPlanDialog';
import { TaskListItem } from '../src/features/task/components/TaskListItem';
import { RoutineTrendChart } from '../src/features/review/components/RoutineTrendChart';
import { useFrilDayStore } from '../src/app/store/useFrilDayStore';
import { createRoutinePlan } from '../src/domain/plan/plan';
import { LocaleContext } from '../src/i18n/context';
import { translate } from '../src/i18n/translate';
import type { Task, TimeEntry } from '../src/shared/types';
import type { DesktopSessionSnapshot } from '../src/infrastructure/tauri/desktopShell';

function withLocale(
  locale: 'en' | 'ko' | 'ja',
  node: ReturnType<typeof createElement>,
) {
  return createElement(
    LocaleContext.Provider,
    {
      value: {
        locale,
        setLocale: () => {},
        t: (key, params) => translate(locale, key, params),
      },
    },
    node,
  );
}

describe('flexible activities (optional planned duration)', () => {
  test('explicitly represents absent target as null while rejecting zero or negative targets', () => {
    const openRoutine = createTaskEntity({
      id: 'r-open',
      title: 'Evening Walk',
      category: 'daily',
      durationMinutes: null,
      nowIso: '2026-04-12T08:00:00.000Z',
    });
    expect(openRoutine.durationMinutes).toBeNull();
    expect(TaskSchema.parse(openRoutine).durationMinutes).toBeNull();

    const updatedRoutine = updateTaskEntity(openRoutine, {
      title: 'Evening Walk',
      category: 'daily',
      durationMinutes: 45,
    });
    expect(updatedRoutine.durationMinutes).toBe(45);

    expect(() =>
      createTaskEntity({
        id: 'r-zero',
        title: 'Bad Zero',
        category: 'daily',
        durationMinutes: 0,
        nowIso: '2026-04-12T08:00:00.000Z',
      }),
    ).toThrow();

    expect(() =>
      createTaskEntity({
        id: 'r-neg',
        title: 'Bad Negative',
        category: 'daily',
        durationMinutes: -10,
        nowIso: '2026-04-12T08:00:00.000Z',
      }),
    ).toThrow();

    const openOneOff = createOneOffPlan('one-off:open', {
      title: 'Explore Rust macros',
      date: '2026-04-12',
      durationMinutes: null,
      scheduledMinute: null,
    });
    expect(openOneOff.baselineDurationMinutes).toBeNull();
    expect(PlanSchema.parse(openOneOff).baselineDurationMinutes).toBeNull();

    expect(() =>
      createOneOffPlan('one-off:zero', {
        title: 'Invalid Zero',
        date: '2026-04-12',
        durationMinutes: 0,
        scheduledMinute: null,
      }),
    ).toThrow();
  });

  test('open-ended stopwatch timer tracks elapsed time across restart and midnight without countdown or fictitious overtime', () => {
    // Session started before midnight, paused, resumed, and still running after midnight.
    const entries: TimeEntry[] = [
      {
        id: 'sess-midnight',
        taskId: 'r-open',
        planId: 'routine-plan:6:r-open:2026-04-12',
        date: '2026-04-12',
        startedAt: '2026-04-12T23:30:00.000Z',
        endedAt: null,
        pausedAt: null,
        activeStartedAt: '2026-04-13T00:00:00.000Z',
        accumulatedMillis: 25 * 60_000, // 25m before pause
        minutes: 25,
      },
    ];

    // After restart at 01:15 UTC on the next day -> 25m + 75m = 100m (6000s)
    const elapsedSeconds = getTrackedElapsedSeconds(
      entries,
      'r-open',
      '2026-04-13T01:15:00.000Z',
      '2026-04-13',
    );
    expect(elapsedSeconds).toBe(6000);

    const view = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: null,
      actualElapsedSeconds: elapsedSeconds,
      displayMode: 'remaining', // Must stay in elapsed stopwatch mode
    });

    expect(view.hasPlannedGoal).toBe(false);
    expect(view.status).toBe('running'); // Never 'overtime'
    expect(view.targetReached).toBe(false);
    expect(view.overtimeSeconds).toBe(0);
    expect(view.remainingSeconds).toBe(0);
    expect(view.progressRatio).toBe(0);
    expect(view.displayMode).toBe('elapsed');
    expect(view.displaySeconds).toBe(6000);
    expect(view.displayIsOvertime).toBe(false);
    expect(view.dial.completedHours).toBe(1);
    expect(view.dial.plannedZoneRatio).toBe(0);
    expect(view.dial.goalMarkerRatio).toBeNull();
    expect(view.dial.overtimeArcRatio).toBe(0);

    // ActiveTimer markup omits Remaining toggle and shows elapsed clock + No target
    const html = renderToStaticMarkup(
      withLocale(
        'en',
        createElement(ActiveTimer, {
          task: { id: 'r-open', title: 'Late Night Reading', durationMinutes: null },
          plannedMinutes: null,
          timeEntries: entries,
          dateYmd: '2026-04-12',
          nowIso: '2026-04-13T01:15:00.000Z',
          phase: 'running',
          onStart: () => {},
          onPause: () => {},
          onResume: () => {},
          onFinish: () => {},
        }),
      ),
    );
    expect(html).toContain('Late Night Reading');
    expect(html).toContain('1:40:00');
    expect(html).toContain('No target');
    expect(html).not.toContain('Remaining');
    expect(html).not.toContain('Overtime');
  });

  test('MiniTimer renders open-ended session cleanly without progress bar or overtime', () => {
    const snapshot: DesktopSessionSnapshot = {
      hasOpenSession: true,
      sessionId: 'sess-1',
      taskId: 'r-open',
      planId: 'plan-1',
      title: 'Free Sketching',
      date: '2026-04-12',
      status: 'running',
      phase: 'running',
      plannedMinutes: null,
      elapsedSeconds: 900,
      remainingSeconds: 0,
      overtimeSeconds: 0,
      targetReached: false,
      startedAt: '2026-04-12T10:00:00.000Z',
      pausedAt: null,
      activeStartedAt: '2026-04-12T10:00:00.000Z',
      accumulatedMillis: 0,
      priorElapsedMillis: 0,
      nowMillis: Date.parse('2026-04-12T10:15:00.000Z'),
      clockMovedBackwards: false,
    };

    const model = projectMiniTimerSnapshot(
      snapshot,
      Date.parse('2026-04-12T10:15:00.000Z'),
    );
    expect(model.view.hasPlannedGoal).toBe(false);
    expect(model.view.targetReached).toBe(false);

    const html = renderToStaticMarkup(
      withLocale(
        'en',
        createElement(MiniTimerView, {
          model,
          alwaysOnTop: false,
          alwaysOnTopSupported: true,
          busyAction: null,
          errorMsg: null,
          onDismissError: () => {},
          onPause: () => {},
          onResume: () => {},
          onFinish: () => {},
          onReturnToMain: () => {},
          onToggleAlwaysOnTop: () => {},
        }),
      ),
    );

    expect(html).toContain('15:00');
    expect(html).toContain('No target');
    expect(html).not.toContain('role="progressbar"');
  });

  test('forms expose explicit "No target duration" checkbox and TaskListItem displays "No target"', () => {
    const taskFormHtml = renderToStaticMarkup(
      withLocale(
        'en',
        createElement(TaskForm, {
          onCreate: () => {},
        }),
      ),
    );
    expect(taskFormHtml).toContain('No target duration');
    expect(taskFormHtml).toContain('type="checkbox"');

    const oneOffHtml = renderToStaticMarkup(
      withLocale(
        'en',
        createElement(OneOffPlanDialog, {
          target: { date: '2026-04-12' },
          onClose: () => {},
          onSave: () => true,
          onDelete: () => true,
        }),
      ),
    );
    expect(oneOffHtml).toContain('No target duration');
    expect(oneOffHtml).toContain('role="combobox"');

    const openTask: Task = {
      id: 'r-open',
      title: 'Journal Walk',
      description: '',
      category: 'daily',
      daysOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      durationMinutes: null,
      scheduledMinute: null,
      startYmd: null,
      completionLimit: null,
      occurrenceLimit: null,
      isActive: true,
      createdAt: '2026-04-01T09:00:00.000Z',
    };

    const todayRowHtml = renderToStaticMarkup(
      withLocale(
        'en',
        createElement(TaskListItem, {
          variant: 'today',
          task: openTask,
          completions: [],
          timeEntries: [],
          todayYmd: '2026-04-12',
          todayDow: 'Sun',
          nowIso: '2026-04-12T10:00:00.000Z',
          runningTaskId: null,
          openTimerTaskId: null,
          onToggleToday: () => {},
          onArchive: () => {},
          onStartTimer: () => {},
          onStopTimer: () => {},
          onError: () => {},
          taskDayState: {
            scheduled: true,
            completed: false,
            completionCount: 0,
            actualMinutes: 22,
            plannedMinutes: null,
            scheduledMinute: null,
            planId: null,
            planStatus: null,
            planHasOverride: false,
          },
        }),
      ),
    );

    expect(todayRowHtml).toContain('22m');
    expect(todayRowHtml).toContain('No target');
    expect(todayRowHtml).not.toContain('/ 0m');
  });

  test('RoutineTrendChart omits planned target line when occurrences have no target duration', () => {
    const t = (key: string, params?: Record<string, string | number>) =>
      translate('en', key, params);
    const html = renderToStaticMarkup(
      createElement(RoutineTrendChart, {
        current: {
          startDate: '2026-04-06',
          endDate: '2026-04-08',
          observedEndDate: '2026-04-08',
          summary: {
            totalActualMinutes: 70,
            targetedActualMinutes: 0,
            untargetedActualMinutes: 70,
            scheduledActualMinutes: 70,
            unscheduledActualMinutes: 0,
            totalPlannedMinutes: null,
            varianceMinutes: null,
            timeAttainmentRatio: null,
            targetAchievedDays: 0,
            targetedScheduledDays: 0,
            targetAttainmentRatePct: null,
            executedDays: 2,
            scheduledExecutedDays: 2,
            unscheduledExecutionDays: 0,
            scheduledDays: 3,
            skippedDays: 0,
            completedDays: 0,
            zeroDurationRecordedDays: 0,
            incompleteSessionDays: 0,
            overtimeDays: 0,
            overtimeMinutes: 0,
            overlappingSessionsDetected: 0,
            observedCalendarDays: 3,
            isPartialPeriod: false,
            includesCurrentDay: false,
            averages: {
              executionDay: {
                numeratorMinutes: 70,
                denominatorDays: 2,
                averageMinutes: 35,
                dailyInvestmentRatioPct: (35 / 1440) * 100,
              },
              scheduledDay: {
                numeratorMinutes: 70,
                denominatorDays: 3,
                averageMinutes: 70 / 3,
                dailyInvestmentRatioPct: (70 / 3 / 1440) * 100,
              },
              calendarDay: {
                numeratorMinutes: 70,
                denominatorDays: 3,
                averageMinutes: 70 / 3,
                dailyInvestmentRatioPct: (70 / 3 / 1440) * 100,
              },
            },
          },
          points: [
            {
              date: '2026-04-06',
              plannedMinutes: null,
              hasTargetDuration: false,
              actualMinutes: 30,
              scheduledActualMinutes: 30,
              unscheduledActualMinutes: 0,
              overtimeMinutes: 0,
              sessionCount: 1,
              hasIncompleteSession: false,
              isScheduled: true,
              isSkipped: false,
              isCompleted: false,
              targetAchieved: false,
              isFuture: false,
              isCurrentDay: false,
              status: 'executed',
            },
            {
              date: '2026-04-07',
              plannedMinutes: null,
              hasTargetDuration: false,
              actualMinutes: 40,
              scheduledActualMinutes: 40,
              unscheduledActualMinutes: 0,
              overtimeMinutes: 0,
              sessionCount: 1,
              hasIncompleteSession: false,
              isScheduled: true,
              isSkipped: false,
              isCompleted: false,
              targetAchieved: false,
              isFuture: false,
              isCurrentDay: false,
              status: 'executed',
            },
          ],
        },
        previous: null,
        trendBuckets: [],
        basis: 'executionDay',
        showPrevious: false,
        selectedDate: '2026-04-07',
        onSelectDate: () => {},
        locale: 'en',
        t,
      }),
    );

    expect(html).toContain('var(--chart-actual)');
    expect(html).not.toContain('var(--chart-planned)');
    expect(html).toContain('No target');
  });

  test('provides complete flexible activity localizations across en, ko, and ja', () => {
    for (const loc of ['en', 'ko', 'ja'] as const) {
      expect(translate(loc, 'task.noTargetDuration')).not.toBe(
        'task.noTargetDuration',
      );
      expect(translate(loc, 'task.noTargetShort')).not.toBe(
        'task.noTargetShort',
      );
      expect(translate(loc, 'timer.openEnded')).not.toBe('timer.openEnded');
      expect(translate(loc, 'review.openEndedTime')).not.toBe(
        'review.openEndedTime',
      );
      expect(translate(loc, 'review.excludedFromTarget')).not.toBe(
        'review.excludedFromTarget',
      );
    }
  });

  test('rejects linking a routine onto a date that already has a moved plan destination', async () => {
    const routine: Task = {
      id: 'routine-focus',
      title: 'Deep Focus',
      description: '',
      category: 'weekday',
      daysOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      durationMinutes: 30,
      scheduledMinute: null,
      startYmd: null,
      completionLimit: null,
      occurrenceLimit: null,
      isActive: true,
      createdAt: '2026-12-01T08:00:00.000Z',
    };
    const movedPlan = createRoutinePlan({
      routineId: routine.id,
      date: '2026-12-28',
      baselineDurationMinutes: 30,
      status: 'moved',
      movedToYmd: '2026-12-27',
    });

    useFrilDayStore.setState({
      tasks: [routine],
      plans: [movedPlan],
      completions: [],
      timeEntries: [],
      errorMsg: '',
    });

    const saved = await useFrilDayStore.getState().saveOneOffPlan({
      linkedRoutineId: routine.id,
      title: routine.title,
      date: '2026-12-27',
      durationMinutes: 90,
      scheduledMinute: null,
      remind: false,
    });

    expect(saved).toBe(false);
    expect(useFrilDayStore.getState().plans).toHaveLength(1);
    expect(useFrilDayStore.getState().plans[0]?.id).toBe(movedPlan.id);
    expect(useFrilDayStore.getState().errorMsg).toContain('already has a plan');
  });
});
