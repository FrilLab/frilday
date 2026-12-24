import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleContext } from '../src/i18n/context';
import { translate } from '../src/i18n/translate';
import {
  QUICK_GOAL_PRESETS_MINUTES,
  formatCompactDialElapsed,
  formatDurationSummary,
  formatTimerClock,
  getActiveTimerViewModel,
  getTrackedElapsedSeconds,
  hasClockMovedBackwards,
} from '../src/features/timer/activeTimerModel';
import { ActiveTimer } from '../src/features/timer/components/ActiveTimer';

describe('active timer view model', () => {
  test('defaults to elapsed view while exposing remaining view across lifecycle states', () => {
    const readyElapsed = getActiveTimerViewModel({
      phase: 'ready',
      plannedMinutes: 30,
      actualElapsedSeconds: 0,
    });
    expect(readyElapsed.status).toBe('ready');
    expect(readyElapsed.displayMode).toBe('elapsed');
    expect(readyElapsed.displaySeconds).toBe(0);
    expect(readyElapsed.remainingSeconds).toBe(1800);
    expect(readyElapsed.progressRatio).toBe(0);

    const readyRemaining = getActiveTimerViewModel({
      phase: 'ready',
      plannedMinutes: 30,
      actualElapsedSeconds: 0,
      displayMode: 'remaining',
    });
    expect(readyRemaining.displaySeconds).toBe(1800);
    expect(readyRemaining.displayIsOvertime).toBe(false);

    const runningElapsed = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 30,
      actualElapsedSeconds: 12 * 60 + 15,
      displayMode: 'elapsed',
    });
    expect(runningElapsed.status).toBe('running');
    expect(runningElapsed.displaySeconds).toBe(12 * 60 + 15);
    expect(runningElapsed.remainingSeconds).toBe(17 * 60 + 45);
    expect(runningElapsed.progressRatio).toBeCloseTo(0.4083, 4);

    const runningRemaining = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 30,
      actualElapsedSeconds: 12 * 60 + 15,
      displayMode: 'remaining',
    });
    expect(runningRemaining.displaySeconds).toBe(17 * 60 + 45);
    expect(runningRemaining.displayIsOvertime).toBe(false);
  });

  test('switches to overtime without capping actual time in elapsed and remaining views', () => {
    const overtimeElapsed = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 30,
      actualElapsedSeconds: 35 * 60 + 12,
      displayMode: 'elapsed',
    });
    expect(overtimeElapsed.status).toBe('overtime');
    expect(overtimeElapsed.targetReached).toBe(true);
    expect(overtimeElapsed.displaySeconds).toBe(35 * 60 + 12);
    expect(overtimeElapsed.displayIsOvertime).toBe(false);
    expect(overtimeElapsed.overtimeSeconds).toBe(5 * 60 + 12);
    expect(overtimeElapsed.progressRatio).toBe(1);

    const overtimeRemaining = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 30,
      actualElapsedSeconds: 35 * 60 + 12,
      displayMode: 'remaining',
    });
    expect(overtimeRemaining.status).toBe('overtime');
    expect(overtimeRemaining.displaySeconds).toBe(5 * 60 + 12);
    expect(overtimeRemaining.displayIsOvertime).toBe(true);
  });

  test('keeps paused and finished states stable before and after target', () => {
    const paused = getActiveTimerViewModel({
      phase: 'paused',
      plannedMinutes: 30,
      actualElapsedSeconds: 10 * 60,
      displayMode: 'remaining',
    });
    expect(paused.status).toBe('paused');
    expect(paused.displaySeconds).toBe(20 * 60);
    expect(paused.actualSeconds).toBe(10 * 60);

    const pausedOvertime = getActiveTimerViewModel({
      phase: 'paused',
      plannedMinutes: 30,
      actualElapsedSeconds: 35 * 60 + 12,
      displayMode: 'remaining',
    });
    expect(pausedOvertime.status).toBe('paused');
    expect(pausedOvertime.targetReached).toBe(true);
    expect(pausedOvertime.displaySeconds).toBe(5 * 60 + 12);
    expect(pausedOvertime.displayIsOvertime).toBe(true);

    const finished = getActiveTimerViewModel({
      phase: 'finished',
      plannedMinutes: 30,
      actualElapsedSeconds: 42 * 60,
      displayMode: 'remaining',
    });
    expect(finished.status).toBe('finished');
    expect(finished.displaySeconds).toBe(42 * 60);
    expect(finished.displayIsOvertime).toBe(false);
    expect(finished.targetReached).toBe(true);
  });

  test('keeps the 60-minute dial independent from 15m, 30m, 60m, and 120m goals', () => {
    expect(QUICK_GOAL_PRESETS_MINUTES).toEqual([15, 30, 60, 120]);

    // 15m goal at 10m elapsed: dial shows 10/60, marker at 15/60, goal progress is 10/15.
    const goal15 = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 15,
      actualElapsedSeconds: 10 * 60,
    });
    expect(goal15.dial.elapsedRatio).toBeCloseTo(10 / 60, 4);
    expect(goal15.dial.withinGoalRatio).toBeCloseTo(10 / 60, 4);
    expect(goal15.dial.overtimeArcRatio).toBe(0);
    expect(goal15.dial.plannedZoneRatio).toBeCloseTo(0.25, 4);
    expect(goal15.dial.goalMarkerRatio).toBeCloseTo(0.25, 4);
    expect(goal15.progressRatio).toBeCloseTo(10 / 15, 4);

    // 15m goal at 22m elapsed: 0..15m within-goal arc + 15..22m overtime arc.
    const goal15Overtime = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 15,
      actualElapsedSeconds: 22 * 60,
    });
    expect(goal15Overtime.dial.withinGoalRatio).toBeCloseTo(0.25, 4);
    expect(goal15Overtime.dial.overtimeStartRatio).toBeCloseTo(0.25, 4);
    expect(goal15Overtime.dial.overtimeArcRatio).toBeCloseTo(7 / 60, 4);
    expect(goal15Overtime.overtimeSeconds).toBe(7 * 60);

    // 30m goal at 45m elapsed: 0..30m within-goal + 30..45m overtime.
    const goal30Overtime = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 30,
      actualElapsedSeconds: 45 * 60,
    });
    expect(goal30Overtime.dial.goalMarkerRatio).toBeCloseTo(0.5, 4);
    expect(goal30Overtime.dial.withinGoalRatio).toBeCloseTo(0.5, 4);
    expect(goal30Overtime.dial.overtimeStartRatio).toBeCloseTo(0.5, 4);
    expect(goal30Overtime.dial.overtimeArcRatio).toBeCloseTo(0.25, 4);

    // 60m goal at exact 60:00 keeps full first revolution ring and marks 1h completed.
    const goal60Exact = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 60,
      actualElapsedSeconds: 60 * 60,
    });
    expect(goal60Exact.targetReached).toBe(true);
    expect(goal60Exact.dial.completedHours).toBe(1);
    expect(goal60Exact.dial.revolutionNumber).toBe(1);
    expect(goal60Exact.dial.withinGoalRatio).toBe(1);
    expect(goal60Exact.dial.overtimeArcRatio).toBe(0);
    expect(goal60Exact.dial.goalMarkerRatio).toBe(1);

    // 60m goal at 1h 05m enters revolution 2 with overtime starting at 12 o'clock.
    const goal60Rev2 = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 60,
      actualElapsedSeconds: 65 * 60,
    });
    expect(goal60Rev2.dial.completedHours).toBe(1);
    expect(goal60Rev2.dial.revolutionNumber).toBe(2);
    expect(goal60Rev2.dial.hasCompletedPriorHours).toBe(true);
    expect(goal60Rev2.dial.withinGoalRatio).toBe(0);
    expect(goal60Rev2.dial.overtimeStartRatio).toBe(0);
    expect(goal60Rev2.dial.overtimeArcRatio).toBeCloseTo(5 / 60, 4);
    expect(goal60Rev2.dial.goalMarkerRatio).toBeNull();
  });

  test('supports 120-minute goals across multiple revolutions without implying 60m is the target', () => {
    const rev1 = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 120,
      actualElapsedSeconds: 45 * 60,
    });
    expect(rev1.targetReached).toBe(false);
    expect(rev1.dial.completedHours).toBe(0);
    expect(rev1.dial.revolutionNumber).toBe(1);
    expect(rev1.dial.goalMarkerRatio).toBeNull();
    expect(rev1.dial.plannedZoneRatio).toBe(1);
    expect(rev1.dial.withinGoalRatio).toBeCloseTo(0.75, 4);
    expect(rev1.progressRatio).toBeCloseTo(45 / 120, 4);

    const rev2 = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 120,
      actualElapsedSeconds: 90 * 60,
    });
    expect(rev2.targetReached).toBe(false);
    expect(rev2.dial.completedHours).toBe(1);
    expect(rev2.dial.revolutionNumber).toBe(2);
    expect(rev2.dial.hasCompletedPriorHours).toBe(true);
    expect(rev2.dial.goalMarkerRatio).toBe(1);
    expect(rev2.dial.withinGoalRatio).toBeCloseTo(0.5, 4);
    expect(rev2.progressRatio).toBeCloseTo(0.75, 4);

    const rev3Overtime = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 120,
      actualElapsedSeconds: 135 * 60,
    });
    expect(rev3Overtime.status).toBe('overtime');
    expect(rev3Overtime.targetReached).toBe(true);
    expect(rev3Overtime.overtimeSeconds).toBe(15 * 60);
    expect(rev3Overtime.dial.completedHours).toBe(2);
    expect(rev3Overtime.dial.revolutionNumber).toBe(3);
    expect(rev3Overtime.dial.hasCompletedPriorHours).toBe(true);
    expect(rev3Overtime.dial.goalMarkerRatio).toBeNull();
    expect(rev3Overtime.dial.withinGoalRatio).toBe(0);
    expect(rev3Overtime.dial.overtimeStartRatio).toBe(0);
    expect(rev3Overtime.dial.overtimeArcRatio).toBeCloseTo(0.25, 4);
  });

  test('tracks unplanned ad-hoc sessions without inventing a planned duration', () => {
    const unplanned = getActiveTimerViewModel({
      phase: 'running',
      plannedMinutes: 0,
      actualElapsedSeconds: 75 * 60,
      displayMode: 'remaining',
    });
    expect(unplanned.hasPlannedGoal).toBe(false);
    expect(unplanned.plannedSeconds).toBe(0);
    expect(unplanned.targetReached).toBe(false);
    expect(unplanned.progressRatio).toBe(0);
    expect(unplanned.displaySeconds).toBe(75 * 60);
    expect(unplanned.displayIsOvertime).toBe(false);
    expect(unplanned.dial.completedHours).toBe(1);
    expect(unplanned.dial.withinGoalRatio).toBeCloseTo(0.25, 4);
    expect(unplanned.dial.overtimeArcRatio).toBe(0);
    expect(unplanned.dial.goalMarkerRatio).toBeNull();
  });

  test('formats clock digits, duration summaries, and compact dial labels consistently', () => {
    expect(formatTimerClock(0)).toBe('00:00');
    expect(formatTimerClock(15 * 60)).toBe('15:00');
    expect(formatTimerClock(59 * 60 + 59)).toBe('59:59');
    expect(formatTimerClock(60 * 60)).toBe('1:00:00');
    expect(formatTimerClock(2 * 3600 + 15 * 60 + 5)).toBe('2:15:05');

    const labels = { hourShort: 'h', minuteShort: 'm' };
    expect(formatDurationSummary(15, labels)).toBe('15m');
    expect(formatDurationSummary(60, labels)).toBe('1h');
    expect(formatDurationSummary(90, labels)).toBe('1h 30m');
    expect(formatDurationSummary(120, labels)).toBe('2h');

    expect(formatCompactDialElapsed(30, labels)).toBe('0m');
    expect(formatCompactDialElapsed(15 * 60, labels)).toBe('15m');
    expect(formatCompactDialElapsed(75 * 60, labels)).toBe('1h 15m');
  });
});

describe('tracked timer elapsed time and core parity', () => {
  test('derives running and paused segments from timestamps', () => {
    const elapsed = getTrackedElapsedSeconds(
      [
        {
          id: 'first',
          taskId: 'task-1',
          date: '2026-01-05',
          startedAt: '2026-01-05T10:00:00.000Z',
          endedAt: '2026-01-05T10:05:30.000Z',
          pausedAt: null,
          activeStartedAt: null,
          accumulatedMillis: 0,
          minutes: 5,
        },
        {
          id: 'second',
          taskId: 'task-1',
          date: '2026-01-05',
          startedAt: '2026-01-05T10:10:00.000Z',
          endedAt: null,
          pausedAt: null,
          activeStartedAt: '2026-01-05T10:10:00.000Z',
          accumulatedMillis: 0,
          minutes: 0,
        },
      ],
      'task-1',
      '2026-01-05T10:12:15.000Z',
      '2026-01-05',
    );

    expect(elapsed).toBe(7 * 60 + 45);
  });

  test('restores a paused session without counting the paused wall time', () => {
    const elapsed = getTrackedElapsedSeconds(
      [
        {
          id: 'paused',
          taskId: 'task-1',
          date: '2026-01-05',
          startedAt: '2026-01-05T10:00:00.000Z',
          endedAt: null,
          pausedAt: '2026-01-05T10:10:00.000Z',
          activeStartedAt: null,
          accumulatedMillis: 10 * 60 * 1000,
          minutes: 10,
        },
      ],
      'task-1',
      '2026-01-05T12:00:00.000Z',
      '2026-01-05',
    );

    expect(elapsed).toBe(10 * 60);
  });

  test('recovers multi-hour elapsed time after sleep or restart without UI tick drift', () => {
    const elapsed = getTrackedElapsedSeconds(
      [
        {
          id: 'resumed',
          taskId: 'task-1',
          date: '2026-01-05',
          startedAt: '2026-01-05T09:00:00.000Z',
          endedAt: null,
          pausedAt: null,
          activeStartedAt: '2026-01-05T10:00:00.000Z',
          accumulatedMillis: 25 * 60 * 1000,
          minutes: 25,
        },
      ],
      'task-1',
      '2026-01-05T12:15:30.000Z',
      '2026-01-05',
    );

    expect(elapsed).toBe(160 * 60 + 30);
  });

  test('clamps active delta to zero and detects backward clock jumps safely', () => {
    const entries = [
      {
        id: 'running',
        taskId: 'task-1',
        date: '2026-01-05',
        startedAt: '2026-01-05T10:00:00.000Z',
        endedAt: null,
        pausedAt: null,
        activeStartedAt: '2026-01-05T11:00:00.000Z',
        accumulatedMillis: 15 * 60 * 1000,
        minutes: 15,
      },
    ];

    expect(
      getTrackedElapsedSeconds(
        entries,
        'task-1',
        '2026-01-05T10:45:00.000Z',
        '2026-01-05',
      ),
    ).toBe(15 * 60);
    expect(
      hasClockMovedBackwards(entries, 'task-1', '2026-01-05T10:45:00.000Z'),
    ).toBe(true);
    expect(
      hasClockMovedBackwards(entries, 'task-1', '2026-01-05T11:05:00.000Z'),
    ).toBe(false);
  });
});

describe('ActiveTimer visual states and accessibility markup', () => {
  const noop = () => {};
  const localeValue = {
    locale: 'en' as const,
    setLocale: noop,
    t: (key: string, params?: Record<string, string | number>) =>
      translate('en', key, params),
  };

  function renderTimer(
    overrides: Partial<Parameters<typeof ActiveTimer>[0]> = {},
  ): string {
    return renderToStaticMarkup(
      createElement(
        LocaleContext.Provider,
        { value: localeValue },
        createElement(ActiveTimer, {
          task: { id: 'task-1', title: 'Deep Work', durationMinutes: 15 },
          plannedMinutes: 15,
          timeEntries: [],
          dateYmd: '2026-01-05',
          nowIso: '2026-01-05T10:10:00.000Z',
          phase: 'ready',
          onStart: noop,
          onPause: noop,
          onResume: noop,
          onFinish: noop,
          onBackToPlan: noop,
          ...overrides,
        }),
      ),
    );
  }

  test('renders 60 minute ticks, cardinal scale numerals, elapsed/remaining toggle, and presets when ready', () => {
    const html = renderTimer({
      phase: 'ready',
      plannedMinutes: 15,
      canAdjustPlannedMinutes: true,
      onSelectPlannedMinutes: noop,
    });

    // 60 minute ticks + 1 planned goal marker tick = 61 lines in the dial SVG.
    const lineCount = (html.match(/<line /g) ?? []).length;
    expect(lineCount).toBe(61);
    expect(html).toContain('>60<');
    expect(html).toContain('>15<');
    expect(html).toContain('>30<');
    expect(html).toContain('>45<');
    expect(html).toContain('role="timer"');
    expect(html).toContain('aria-live="off"');
    expect(html).not.toContain('role="progressbar"');
    expect(html).toContain('role="status"');
    expect(html).toContain('Quick goal presets');
    expect(html).toContain('15m');
    expect(html).toContain('30m');
    expect(html).toContain('60m');
    expect(html).toContain('120m');
    expect(html).toContain('data-timer-dial="true"');
  });

  test('renders running 120m multi-revolution and overtime visual states cleanly', () => {
    const running120 = renderTimer({
      task: { id: 'task-1', title: 'Architecture Review', durationMinutes: 120 },
      plannedMinutes: 120,
      phase: 'running',
      nowIso: '2026-01-05T11:30:00.000Z',
      timeEntries: [
        {
          id: 'session-1',
          taskId: 'task-1',
          date: '2026-01-05',
          startedAt: '2026-01-05T10:00:00.000Z',
          endedAt: null,
          pausedAt: null,
          activeStartedAt: '2026-01-05T10:00:00.000Z',
          accumulatedMillis: 0,
          minutes: 0,
        },
      ],
    });
    expect(running120).toContain('1:30:00');
    expect(running120).toContain('1h elapsed');
    expect(running120).toContain('Goal 2h');
    expect(running120).not.toContain('Quick goal presets');

    const overtime15 = renderTimer({
      task: { id: 'task-1', title: 'Daily Reading', durationMinutes: 15 },
      plannedMinutes: 15,
      phase: 'running',
      nowIso: '2026-01-05T10:22:00.000Z',
      timeEntries: [
        {
          id: 'session-2',
          taskId: 'task-1',
          date: '2026-01-05',
          startedAt: '2026-01-05T10:00:00.000Z',
          endedAt: null,
          pausedAt: null,
          activeStartedAt: '2026-01-05T10:00:00.000Z',
          accumulatedMillis: 0,
          minutes: 0,
        },
      ],
    });
    expect(overtime15).toContain('22:00');
    expect(overtime15).toContain('Overtime');
    expect(overtime15).toContain('+07:00 over');
    expect(overtime15).toContain('Keep tracking if the work continues');
  });

  test('shows the overtime hint only while a session is open', () => {
    const entry = {
      id: 'session-hint',
      taskId: 'task-1',
      date: '2026-01-05',
      startedAt: '2026-01-05T09:00:00.000Z',
      activeStartedAt: null,
      accumulatedMillis: 20 * 60 * 1000,
      minutes: 20,
    };
    const closed = [
      { ...entry, pausedAt: null, endedAt: '2026-01-05T09:20:00.000Z' },
    ];
    const paused = [
      { ...entry, pausedAt: '2026-01-05T09:20:00.000Z', endedAt: null },
    ];
    const hint = 'Keep tracking if the work continues';
    expect(renderTimer({ phase: 'ready', timeEntries: closed })).not.toContain(hint);
    expect(renderTimer({ phase: 'finished', timeEntries: closed })).not.toContain(hint);
    expect(renderTimer({ phase: 'paused', timeEntries: paused })).toContain(hint);
  });

  test('renders paused, finished, and backward-clock states clearly', () => {
    const pausedHtml = renderTimer({
      phase: 'paused',
      plannedMinutes: 30,
      nowIso: '2026-01-05T11:00:00.000Z',
      timeEntries: [
        {
          id: 'session-3',
          taskId: 'task-1',
          date: '2026-01-05',
          startedAt: '2026-01-05T10:00:00.000Z',
          endedAt: null,
          pausedAt: '2026-01-05T10:12:00.000Z',
          activeStartedAt: null,
          accumulatedMillis: 12 * 60 * 1000,
          minutes: 12,
        },
      ],
    });
    expect(pausedHtml).toContain('Paused');
    expect(pausedHtml).toContain('12:00');
    expect(pausedHtml).toContain('Resume');

    const finishedHtml = renderTimer({
      phase: 'finished',
      plannedMinutes: 30,
      nowIso: '2026-01-05T11:00:00.000Z',
      timeEntries: [
        {
          id: 'session-4',
          taskId: 'task-1',
          date: '2026-01-05',
          startedAt: '2026-01-05T10:00:00.000Z',
          endedAt: '2026-01-05T10:35:00.000Z',
          pausedAt: null,
          activeStartedAt: null,
          accumulatedMillis: 35 * 60 * 1000,
          minutes: 35,
        },
      ],
    });
    expect(finishedHtml).toContain('Session ended');
    expect(finishedHtml).toContain('35:00');
    expect(finishedHtml).toContain('Back to plan');

    const backwardClockHtml = renderTimer({
      phase: 'running',
      plannedMinutes: 30,
      nowIso: '2026-01-05T10:05:00.000Z',
      timeEntries: [
        {
          id: 'session-5',
          taskId: 'task-1',
          date: '2026-01-05',
          startedAt: '2026-01-05T10:00:00.000Z',
          endedAt: null,
          pausedAt: null,
          activeStartedAt: '2026-01-05T10:15:00.000Z',
          accumulatedMillis: 10 * 60 * 1000,
          minutes: 10,
        },
      ],
    });
    expect(backwardClockHtml).toContain('10:00');
    expect(backwardClockHtml).toContain('System clock moved earlier');
  });
});
