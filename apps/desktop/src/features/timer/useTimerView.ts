import { useLayoutEffect, useMemo, useState } from 'react';
import type { Task, TimeEntry } from '../../shared/types';
import {
  getActiveTimerViewModel,
  getTrackedElapsedSeconds,
  hasClockMovedBackwards,
  type ActiveTimerPhase,
  type ActiveTimerStatus,
  type ActiveTimerViewModel,
  type TimerDisplayMode,
} from './activeTimerModel';

function parseMillis(iso: string): number {
  const millis = new Date(iso).getTime();
  return Number.isFinite(millis) ? millis : Date.now();
}

function useTimerClock(nowIso: string, isRunning: boolean): string {
  const [tick, setTick] = useState<{ baseIso: string; millis: number }>(() => ({
    baseIso: nowIso,
    millis: parseMillis(nowIso),
  }));

  // Before paint: nowIso can be 30s old, even older than the Session's start.
  useLayoutEffect(() => {
    if (!isRunning || typeof window === 'undefined') return;

    const syncNow = () => {
      setTick({ baseIso: nowIso, millis: Date.now() });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncNow();
      }
    };

    syncNow();
    const intervalId = window.setInterval(syncNow, 1000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', syncNow);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', syncNow);
    };
  }, [isRunning, nowIso]);

  const effectiveMillis =
    tick.baseIso === nowIso ? tick.millis : parseMillis(nowIso);
  return new Date(effectiveMillis).toISOString();
}

export interface TimerViewInput {
  task: Pick<Task, 'id' | 'title' | 'durationMinutes'>;
  /** Undefined falls back to the task's own target; null means no target. */
  plannedMinutes?: number | null;
  timeEntries: readonly TimeEntry[];
  dateYmd: string;
  nowIso: string;
  phase: ActiveTimerPhase;
  displayMode?: TimerDisplayMode;
}

/**
 * Read-only presentation of the durable Session, shared by the dial and the
 * minimized bar. It owns a render tick, never elapsed time.
 */
export function useTimerView(input: TimerViewInput): {
  view: ActiveTimerViewModel;
  plannedMinutes: number | null;
  clockMovedBackwards: boolean;
} {
  const { task, timeEntries, dateYmd, nowIso, phase, displayMode } = input;
  const isRunningPhase = phase === 'running';
  const clockIso = useTimerClock(nowIso, isRunningPhase);

  const actualElapsedSeconds = useMemo(
    () => getTrackedElapsedSeconds(timeEntries, task.id, clockIso, dateYmd),
    [dateYmd, task.id, timeEntries, clockIso],
  );

  const clockMovedBackwards = useMemo(
    () =>
      isRunningPhase && hasClockMovedBackwards(timeEntries, task.id, clockIso),
    [clockIso, isRunningPhase, task.id, timeEntries],
  );

  const plannedMinutes =
    input.plannedMinutes !== undefined
      ? input.plannedMinutes
      : task.durationMinutes;

  return {
    view: getActiveTimerViewModel({
      phase,
      plannedMinutes,
      actualElapsedSeconds,
      displayMode,
    }),
    plannedMinutes,
    clockMovedBackwards,
  };
}

export function timerStatusLabel(
  status: ActiveTimerStatus,
  targetReached: boolean,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (status === 'overtime') return t('timer.overtime');
  if (status === 'paused' && targetReached) {
    return `${t('timer.paused')} · ${t('timer.targetReached')}`;
  }
  return t(`timer.${status}`);
}
