import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleContext } from '../src/i18n/context';
import { translate } from '../src/i18n/translate';
import { TaskListItem } from '../src/features/task/components/TaskListItem';
import { TodayPage } from '../src/app/pages/TodayPage';
import { SchedulePage } from '../src/app/pages/SchedulePage';
import { TimeInvestmentRing } from '../src/features/review/components/TimeInvestmentRing';
import { RoutineTrendChart } from '../src/features/review/components/RoutineTrendChart';
import type { Task } from '../src/shared/types';

const noop = () => {};

function withLocale(locale: 'en' | 'ko' | 'ja', child: React.ReactElement): string {
  return renderToStaticMarkup(
    createElement(
      LocaleContext.Provider,
      {
        value: {
          locale,
          setLocale: noop,
          t: (key, params) => translate(locale, key, params),
        },
      },
      child,
    ),
  );
}

const sampleTask: Task = {
  id: 'routine-english',
  title: 'English Study',
  description: '',
  category: 'daily',
  daysOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  durationMinutes: 30,
  scheduledMinute: 540,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('Today compact task row', () => {
  test('omits duplicate timer controls and preserves selection, completion, memo, and adjust controls', () => {
    const html = withLocale(
      'en',
      createElement(TaskListItem, {
        task: sampleTask,
        completions: [],
        timeEntries: [],
        todayYmd: '2026-12-23',
        todayDow: 'Wed',
        nowIso: '2026-12-23T09:15:00.000Z',
        runningTaskId: 'routine-english',
        openTimerTaskId: 'routine-english',
        selectedTaskId: 'routine-english',
        variant: 'today',
        onSelectTask: noop,
        onToggleToday: noop,
        onSetPlanDuration: noop,
        onArchive: noop,
        onStartTimer: noop,
        onStopTimer: noop,
        onFinishTimer: noop,
        onError: noop,
        taskDayState: {
          scheduled: true,
          completed: false,
          completionCount: 0,
          actualMinutes: 15,
          plannedMinutes: 30,
          scheduledMinute: 540,
          planId: 'plan-1',
          planStatus: 'planned',
          planHasOverride: false,
        },
      }),
    );

    expect(html).toContain('English Study');
    expect(html).toContain('15m');
    expect(html).toContain('30m');
    expect(html).toContain('Running');
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('Mark &quot;English Study&quot; complete');
    expect(html).toContain('Toggle memo for &quot;English Study&quot;');
    // Duplicate execution buttons must not exist inside Today task rows.
    expect(html).not.toContain('data-timer-control="true"');
    expect(html).not.toContain('>Pause<');
    expect(html).not.toContain('>Resume<');
    expect(html).not.toContain('>Finish<');
  });
});

describe('Schedule compact weekly date selector', () => {
  test('renders persistent Mon-Sun selector with direct Sunday access and single selected-day panel', () => {
    const html = withLocale(
      'en',
      createElement(SchedulePage, {
        tasks: [sampleTask],
        completions: [],
        plans: [],
        weekStartYmd: '2026-12-21',
        todayYmd: '2026-12-23',
        onAddPlan: noop,
        onEditOneOff: noop,
      }),
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-schedule-day="Mon"');
    expect(html).toContain('data-schedule-day="Sun"');
    // Defaults to current local date (2026-12-23).
    expect(html).toContain('data-schedule-date="2026-12-23" aria-selected="true"');
    // Only one tabpanel is rendered (no repeated stacked 7-day empty sections).
    const tabPanels = (html.match(/role="tabpanel"/g) ?? []).length;
    expect(tabPanels).toBe(1);
    expect(html).toContain('aria-label="Jump to date"');
    expect(html).toContain('aria-label="Previous month"');
    expect(html).toContain('aria-label="Next month"');
  });
});

describe('Routine analytics visualizations', () => {
  const t = (key: string, params?: Record<string, string | number>) =>
    translate('en', key, params);

  test('displays unavailable cleanly when denominator is zero and renders 24h ratio otherwise', () => {
    const unavailableHtml = renderToStaticMarkup(
      createElement(TimeInvestmentRing, {
        metric: {
          numeratorMinutes: 0,
          denominatorDays: 0,
          averageMinutes: null,
          dailyInvestmentRatioPct: null,
        },
        basis: 'scheduledDay',
        totalActualMinutes: 0,
        t,
      }),
    );
    expect(unavailableHtml).toContain('Unavailable');
    expect(unavailableHtml).toContain('0 scheduled days');

    const activeHtml = renderToStaticMarkup(
      createElement(TimeInvestmentRing, {
        metric: {
          numeratorMinutes: 180,
          denominatorDays: 4,
          averageMinutes: 45,
          dailyInvestmentRatioPct: (45 / 1440) * 100,
        },
        basis: 'executionDay',
        totalActualMinutes: 180,
        t,
      }),
    );
    expect(activeHtml).toContain('3.13%');
    expect(activeHtml).toContain('45m');
    expect(activeHtml).toContain('4 execution days');
  });

  test('renders Fril blue actual line, Fril yellow target line, and optional dashed previous-period line', () => {
    const current = {
      startDate: '2026-12-14',
      endDate: '2026-12-16',
      observedEndDate: '2026-12-16',
      summary: {
        totalActualMinutes: 90,
        scheduledActualMinutes: 90,
        unscheduledActualMinutes: 0,
        totalPlannedMinutes: 75,
        varianceMinutes: 15,
        timeAttainmentRatio: 1.2,
        targetAchievedDays: 2,
        targetAttainmentRatePct: 100,
        executedDays: 2,
        scheduledExecutedDays: 2,
        unscheduledExecutionDays: 0,
        scheduledDays: 2,
        skippedDays: 0,
        completedDays: 1,
        zeroDurationRecordedDays: 0,
        incompleteSessionDays: 0,
        overtimeDays: 1,
        overtimeMinutes: 15,
        overlappingSessionsDetected: 0,
        observedCalendarDays: 3,
        isPartialPeriod: false,
        includesCurrentDay: false,
        averages: {
          executionDay: { numeratorMinutes: 90, denominatorDays: 2, averageMinutes: 45, dailyInvestmentRatioPct: 3.125 },
          scheduledDay: { numeratorMinutes: 90, denominatorDays: 2, averageMinutes: 45, dailyInvestmentRatioPct: 3.125 },
          calendarDay: { numeratorMinutes: 90, denominatorDays: 3, averageMinutes: 30, dailyInvestmentRatioPct: 2.083 },
        },
      },
      points: [
        { date: '2026-12-14', plannedMinutes: 30, actualMinutes: 30, scheduledActualMinutes: 30, unscheduledActualMinutes: 0, overtimeMinutes: 0, sessionCount: 1, hasIncompleteSession: false, isScheduled: true, isSkipped: false, isCompleted: true, targetAchieved: true, isFuture: false, isCurrentDay: false, status: 'executed' as const },
        { date: '2026-12-15', plannedMinutes: 45, actualMinutes: 60, scheduledActualMinutes: 60, unscheduledActualMinutes: 0, overtimeMinutes: 15, sessionCount: 1, hasIncompleteSession: false, isScheduled: true, isSkipped: false, isCompleted: false, targetAchieved: true, isFuture: false, isCurrentDay: false, status: 'executed' as const },
        { date: '2026-12-16', plannedMinutes: 0, actualMinutes: 0, scheduledActualMinutes: 0, unscheduledActualMinutes: 0, overtimeMinutes: 0, sessionCount: 0, hasIncompleteSession: false, isScheduled: false, isSkipped: false, isCompleted: false, targetAchieved: false, isFuture: false, isCurrentDay: false, status: 'notScheduled' as const },
      ],
    };

    const withoutPrev = renderToStaticMarkup(
      createElement(RoutineTrendChart, {
        current,
        previous: current,
        trendBuckets: [],
        basis: 'executionDay',
        showPrevious: false,
        selectedDate: null,
        onSelectDate: noop,
        locale: 'en',
        t,
      }),
    );
    expect(withoutPrev).toContain('stroke="var(--chart-actual)"');
    expect(withoutPrev).toContain('stroke="var(--chart-planned)"');
    expect(withoutPrev).not.toContain('stroke-dasharray="4 4"');

    const withPrev = renderToStaticMarkup(
      createElement(RoutineTrendChart, {
        current,
        previous: current,
        trendBuckets: [],
        basis: 'executionDay',
        showPrevious: true,
        selectedDate: null,
        onSelectDate: noop,
        locale: 'en',
        t,
      }),
    );
    expect(withPrev).toContain('stroke-dasharray="4 4"');
  });
});

function renderToday(
  overrides: Partial<Parameters<typeof TodayPage>[0]> = {},
  locale: 'en' | 'ko' | 'ja' = 'en',
): string {
  return withLocale(
    locale,
    createElement(TodayPage, {
      todayYmd: '2026-12-23',
      activeTimerDate: '2026-12-23',
      todayDow: 'Wed',
      todayTasks: [sampleTask],
      todayStats: { scheduledCount: 1, completedCount: 0, rate: 0 },
      todayTimeTotals: { plannedMinutes: 30, actualMinutes: 0, byTask: [] },
      taskDayStates: new Map([
        [
          sampleTask.id,
          {
            scheduled: true,
            completed: false,
            completionCount: 0,
            actualMinutes: 0,
            plannedMinutes: 30,
            scheduledMinute: 540,
            planId: null,
            planStatus: null,
            planHasOverride: false,
          },
        ],
      ]),
      completions: [],
      timeEntries: [],
      nowIso: '2026-12-23T09:00:00.000Z',
      runningTaskId: null,
      openTimerTaskId: null,
      activeTimerTask: null,
      activeTimerPlannedMinutes: null,
      activeTimerPhase: 'ready',
      getMemoText: () => '',
      onSaveMemo: noop,
      onToggleToday: noop,
      onSetPlanDuration: noop,
      onAddPlan: noop,
      onEditOneOff: noop,
      onSkipPlan: noop,
      onRestorePlan: noop,
      onArchive: noop,
      onStartTimer: noop,
      onStopTimer: noop,
      onFinishTimer: noop,
      targetReachedTaskIds: new Set(),
      onPauseTimer: noop,
      onResumeTimer: noop,
      onBackToPlan: noop,
      onError: noop,
      ...overrides,
    }),
  );
}

describe('Today secondary surface draft preservation', () => {
  test('keeps JournalSection mounted inside a hidden container when collapsed so quick memo drafts are never discarded', () => {
    const html = renderToday();

    expect(html).toContain('Quick journal memo');
    expect(html).toContain('hidden');
  });
});

describe('Today sections and minimized timer', () => {
  const finishedSession: Partial<Parameters<typeof TodayPage>[0]> = {
    activeTimerTask: sampleTask,
    activeTimerPlannedMinutes: 30,
    activeTimerPhase: 'finished',
  };

  test('exposes one tab per section with only the selected panel visible', () => {
    const html = renderToday();
    for (const id of ['today', 'reading', 'journal', 'reminder']) {
      expect(html).toContain(`data-today-tab="${id}"`);
      expect(html).toContain(`id="today-panel-${id}"`);
    }
    expect((html.match(/role="tab" [^>]*aria-selected="true"/g) ?? []).length).toBe(1);
    expect((html.match(/role="tabpanel"[^>]*hidden=""/g) ?? []).length).toBe(3);
    expect(html).not.toContain('max-h-60');
  });

  test('a finished session is minimized and offers completion without applying it', () => {
    let toggles = 0;
    const html = renderToday({ ...finishedSession, onToggleToday: () => { toggles += 1; } }, 'ko');
    expect(html).toContain('data-compact-timer="true"');
    expect(html).not.toContain('data-timer-dial="true"');
    expect(html).toContain('세션 종료됨');
    expect(html).toContain('완료로 표시');
    expect(html).toContain('aria-label="타이머 펼치기"');
    expect(toggles).toBe(0);
  });

  test('finishing yesterday’s session never offers to complete today’s routine', () => {
    const html = renderToday({ ...finishedSession, activeTimerDate: '2026-12-22' }, 'ko');
    expect(html).toContain('세션 종료됨');
    expect(html).not.toContain('완료로 표시');
    expect(html).toContain('aria-label="타이머 펼치기"');
  });

  test('a running session keeps the dominant dial', () => {
    const html = renderToday({
      ...finishedSession,
      activeTimerPhase: 'running',
      runningTaskId: sampleTask.id,
      openTimerTaskId: sampleTask.id,
    });
    expect(html).toContain('data-timer-dial="true"');
    expect(html).not.toContain('data-compact-timer="true"');
  });
});
