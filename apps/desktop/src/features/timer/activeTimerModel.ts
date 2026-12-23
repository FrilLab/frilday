import type { TimeEntry } from '../../shared/types';

export const DIAL_CYCLE_SECONDS = 3600;

export const QUICK_GOAL_PRESETS_MINUTES = [15, 30, 60, 120] as const;

export type ActiveTimerPhase = 'ready' | 'running' | 'paused' | 'finished';

export type ActiveTimerStatus =
  | 'ready'
  | 'running'
  | 'paused'
  | 'overtime'
  | 'finished';

export type TimerDisplayMode = 'elapsed' | 'remaining';

export interface ActiveTimerDialModel {
  /** Seconds elapsed within the current 60-minute dial revolution (0..3600). */
  cycleElapsedSeconds: number;
  /** Elapsed ratio on the current 60-minute revolution (0..1). */
  elapsedRatio: number;
  /** Full 60-minute hours completed so far (0, 1, 2, ...). */
  completedHours: number;
  /** 1-based revolution currently shown on the 60-minute dial. */
  revolutionNumber: number;
  /** True when at least one full hour is completed and the dial has entered a subsequent revolution. */
  hasCompletedPriorHours: boolean;
  /** Ratio (0..1) of the current 60-minute cycle that falls within the planned goal. */
  plannedZoneRatio: number;
  /** Ratio (0..1) of the current 60-minute cycle filled with within-goal elapsed time. */
  withinGoalRatio: number;
  /** Start position ratio (0..1) of overtime on the current 60-minute cycle. */
  overtimeStartRatio: number;
  /** Arc ratio (0..1) of overtime on the current 60-minute cycle. */
  overtimeArcRatio: number;
  /** Position ratio (0..1, where 1 is 12 o'clock / 60m) of the planned goal marker on the current cycle, or null if the goal does not end in this cycle. */
  goalMarkerRatio: number | null;
}

export interface ActiveTimerViewModel {
  status: ActiveTimerStatus;
  displayMode: TimerDisplayMode;
  hasPlannedGoal: boolean;
  plannedSeconds: number;
  actualSeconds: number;
  remainingSeconds: number;
  overtimeSeconds: number;
  /** Goal progress ratio clamped to [0, 1], independent from the 60-minute dial ratio. */
  progressRatio: number;
  targetReached: boolean;
  displaySeconds: number;
  displayIsOvertime: boolean;
  dial: ActiveTimerDialModel;
}

function nonNegativeFinite(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function deriveDialModel(
  actualSeconds: number,
  plannedSeconds: number,
): ActiveTimerDialModel {
  const completedHours = Math.floor(actualSeconds / DIAL_CYCLE_SECONDS);
  const currentCycleIndex =
    actualSeconds === 0
      ? 0
      : Math.floor((actualSeconds - 1) / DIAL_CYCLE_SECONDS);
  const cycleStartSeconds = currentCycleIndex * DIAL_CYCLE_SECONDS;
  const cycleEndSeconds = cycleStartSeconds + DIAL_CYCLE_SECONDS;
  const cycleElapsedSeconds = actualSeconds - cycleStartSeconds;
  const elapsedRatio = cycleElapsedSeconds / DIAL_CYCLE_SECONDS;
  const revolutionNumber = currentCycleIndex + 1;
  const hasCompletedPriorHours = currentCycleIndex > 0;

  if (plannedSeconds <= 0) {
    return {
      cycleElapsedSeconds,
      elapsedRatio,
      completedHours,
      revolutionNumber,
      hasCompletedPriorHours,
      plannedZoneRatio: 0,
      withinGoalRatio: elapsedRatio,
      overtimeStartRatio: 0,
      overtimeArcRatio: 0,
      goalMarkerRatio: null,
    };
  }

  const plannedInCycle = Math.max(
    0,
    Math.min(plannedSeconds, cycleEndSeconds) - cycleStartSeconds,
  );
  const plannedZoneRatio = plannedInCycle / DIAL_CYCLE_SECONDS;

  const withinGoalEnd = Math.min(actualSeconds, plannedSeconds);
  const withinGoalInCycle = Math.max(0, withinGoalEnd - cycleStartSeconds);
  const withinGoalRatio = withinGoalInCycle / DIAL_CYCLE_SECONDS;

  const overtimeInCycleStart = Math.max(cycleStartSeconds, plannedSeconds);
  const overtimeInCycle =
    actualSeconds > overtimeInCycleStart
      ? actualSeconds - overtimeInCycleStart
      : 0;
  const overtimeStartRatio =
    overtimeInCycle > 0
      ? Math.max(0, overtimeInCycleStart - cycleStartSeconds) /
        DIAL_CYCLE_SECONDS
      : 0;
  const overtimeArcRatio = overtimeInCycle / DIAL_CYCLE_SECONDS;

  const goalMarkerRatio =
    plannedSeconds > cycleStartSeconds && plannedSeconds <= cycleEndSeconds
      ? (plannedSeconds - cycleStartSeconds) / DIAL_CYCLE_SECONDS
      : null;

  return {
    cycleElapsedSeconds,
    elapsedRatio,
    completedHours,
    revolutionNumber,
    hasCompletedPriorHours,
    plannedZoneRatio,
    withinGoalRatio,
    overtimeStartRatio,
    overtimeArcRatio,
    goalMarkerRatio,
  };
}

/**
 * Derive the execution-facing visual timer state from application state.
 *
 * `actualElapsedSeconds` is intentionally an input rather than a counter
 * owned by the component. Callers derive it from persisted timestamps so a
 * render tick never becomes a source of timing drift.
 */
export function getActiveTimerViewModel(input: {
  phase: ActiveTimerPhase;
  plannedMinutes: number | null;
  actualElapsedSeconds: number;
  displayMode?: TimerDisplayMode;
}): ActiveTimerViewModel {
  const displayMode: TimerDisplayMode = input.displayMode ?? 'elapsed';
  const plannedSeconds =
    input.plannedMinutes == null
      ? 0
      : Math.floor(nonNegativeFinite(input.plannedMinutes) * 60);
  const actualSeconds = Math.floor(
    nonNegativeFinite(input.actualElapsedSeconds),
  );
  const hasPlannedGoal = input.plannedMinutes != null && plannedSeconds > 0;
  const targetReached = hasPlannedGoal && actualSeconds >= plannedSeconds;
  const remainingSeconds = hasPlannedGoal
    ? Math.max(plannedSeconds - actualSeconds, 0)
    : 0;
  const overtimeSeconds = hasPlannedGoal
    ? Math.max(actualSeconds - plannedSeconds, 0)
    : 0;
  const status: ActiveTimerStatus =
    input.phase === 'running' && targetReached ? 'overtime' : input.phase;
  const progressRatio = hasPlannedGoal
    ? Math.min(actualSeconds / plannedSeconds, 1)
    : 0;

  let displaySeconds = actualSeconds;
  let displayIsOvertime = false;

  if (displayMode === 'remaining' && hasPlannedGoal) {
    if (status === 'finished') {
      displaySeconds = actualSeconds;
    } else if (status === 'overtime' || (status === 'paused' && targetReached)) {
      displaySeconds = overtimeSeconds;
      displayIsOvertime = true;
    } else {
      displaySeconds = remainingSeconds;
    }
  }

  return {
    status,
    displayMode: hasPlannedGoal ? displayMode : 'elapsed',
    hasPlannedGoal,
    plannedSeconds,
    actualSeconds,
    remainingSeconds,
    overtimeSeconds,
    progressRatio,
    targetReached,
    displaySeconds,
    displayIsOvertime,
    dial: deriveDialModel(actualSeconds, plannedSeconds),
  };
}

export function formatTimerClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(nonNegativeFinite(totalSeconds)));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
  }

  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

export function formatDurationSummary(
  totalMinutes: number,
  labels: { hourShort: string; minuteShort: string },
): string {
  const minutes = Math.max(0, Math.floor(nonNegativeFinite(totalMinutes)));
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;

  if (hours <= 0) return `${remainder}${labels.minuteShort}`;
  if (remainder === 0) return `${hours}${labels.hourShort}`;
  return `${hours}${labels.hourShort} ${remainder}${labels.minuteShort}`;
}

export function formatCompactDialElapsed(
  totalSeconds: number,
  labels: { hourShort: string; minuteShort: string },
): string {
  const minutes = Math.floor(
    Math.max(0, Math.floor(nonNegativeFinite(totalSeconds))) / 60,
  );
  return formatDurationSummary(minutes, labels);
}

/**
 * Detect whether wall-clock time moved earlier than the active running
 * segment start timestamp. Used for parity with frilday-core's backward-clock
 * protection without mutating persisted state.
 */
export function hasClockMovedBackwards(
  entries: readonly TimeEntry[],
  taskId: string,
  nowIso: string,
): boolean {
  const nowMillis = new Date(nowIso).getTime();
  if (!Number.isFinite(nowMillis)) return false;

  for (const entry of entries) {
    if (
      entry.taskId !== taskId ||
      entry.endedAt != null ||
      entry.pausedAt != null
    ) {
      continue;
    }
    const baselineIso = entry.activeStartedAt ?? entry.startedAt;
    const baselineMillis = new Date(baselineIso).getTime();
    if (Number.isFinite(baselineMillis) && nowMillis < baselineMillis) {
      return true;
    }
  }

  return false;
}

/**
 * Calculate tracked time from durable session state. Running entries use the
 * supplied wall-clock timestamp and are never incremented by render count;
 * paused time is excluded because a paused entry has no active segment.
 * If the system clock moves backwards before activeStartedAt, active delta is
 * clamped to 0 (matching frilday-core's elapsed_millis_until semantics).
 */
export function getTrackedElapsedSeconds(
  entries: readonly TimeEntry[],
  taskId: string,
  nowIso: string,
  dateYmd?: string,
): number {
  const nowMillis = new Date(nowIso).getTime();
  let elapsedMillis = 0;

  for (const entry of entries) {
    if (entry.taskId !== taskId) continue;
    if (
      dateYmd != null &&
      entry.date !== dateYmd &&
      entry.endedAt != null
    ) {
      continue;
    }

    const startedMillis = new Date(entry.startedAt).getTime();
    if (!Number.isFinite(startedMillis)) {
      continue;
    }

    const persistedMillis = Number(entry.accumulatedMillis);
    const accumulatedMillis = Number.isFinite(persistedMillis)
      ? Math.max(0, persistedMillis)
      : 0;

    if (entry.endedAt != null) {
      const endedMillis = new Date(entry.endedAt).getTime();
      if (!Number.isFinite(endedMillis)) continue;

      // Entries written before durable lifecycle fields were introduced have
      // zero accumulatedMillis. Recover their exact duration from timestamps.
      elapsedMillis +=
        accumulatedMillis > 0
          ? accumulatedMillis
          : Math.max(0, endedMillis - startedMillis);
      continue;
    }

    if (entry.pausedAt != null) {
      elapsedMillis += accumulatedMillis;
      continue;
    }

    const activeStartedMillis = entry.activeStartedAt
      ? new Date(entry.activeStartedAt).getTime()
      : startedMillis;
    if (!Number.isFinite(activeStartedMillis)) continue;
    const currentMillis = Number.isFinite(nowMillis)
      ? nowMillis
      : activeStartedMillis;
    elapsedMillis +=
      accumulatedMillis + Math.max(0, currentMillis - activeStartedMillis);
  }

  return Math.floor(elapsedMillis / 1000);
}
