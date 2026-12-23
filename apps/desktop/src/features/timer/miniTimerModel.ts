import type { DesktopSessionSnapshot } from '../../infrastructure/tauri/desktopShell';
import {
  getActiveTimerViewModel,
  type ActiveTimerViewModel,
} from './activeTimerModel';

export interface MiniTimerViewModel {
  hasOpenSession: boolean;
  title: string | null;
  view: ActiveTimerViewModel;
  clockMovedBackwards: boolean;
  canPause: boolean;
  canResume: boolean;
  canFinish: boolean;
}

function parseFiniteMillis(iso: string | null): number | null {
  if (!iso) return null;
  const millis = new Date(iso).getTime();
  return Number.isFinite(millis) ? millis : null;
}

/**
 * Project the persisted desktop session snapshot to an explicit wall-clock
 * timestamp (`nowMillis`). This guarantees that Mini Timer never owns an
 * independent counter and recovers immediately after OS sleep or wake.
 */
export function projectMiniTimerSnapshot(
  snapshot: DesktopSessionSnapshot,
  nowMillis: number,
): MiniTimerViewModel {
  if (!snapshot.hasOpenSession) {
    return {
      hasOpenSession: false,
      title: null,
      view: getActiveTimerViewModel({
        phase: 'ready',
        plannedMinutes: null,
        actualElapsedSeconds: 0,
      }),
      clockMovedBackwards: false,
      canPause: false,
      canResume: false,
      canFinish: false,
    };
  }

  const isRunning = snapshot.phase === 'running';
  const priorMillis = Math.max(0, snapshot.priorElapsedMillis || 0);
  const accumulatedMillis = Math.max(0, snapshot.accumulatedMillis || 0);
  let elapsedSeconds = snapshot.elapsedSeconds;
  let clockMovedBackwards = snapshot.clockMovedBackwards;

  if (isRunning) {
    const activeStartedMillis =
      parseFiniteMillis(snapshot.activeStartedAt) ??
      parseFiniteMillis(snapshot.startedAt);

    if (activeStartedMillis != null && Number.isFinite(nowMillis)) {
      if (nowMillis < activeStartedMillis) {
        clockMovedBackwards = true;
        elapsedSeconds = Math.floor((priorMillis + accumulatedMillis) / 1000);
      } else {
        clockMovedBackwards = false;
        const activeDelta = nowMillis - activeStartedMillis;
        elapsedSeconds = Math.floor(
          (priorMillis + accumulatedMillis + activeDelta) / 1000,
        );
      }
    }
  } else {
    clockMovedBackwards = false;
    elapsedSeconds = Math.floor((priorMillis + accumulatedMillis) / 1000);
  }

  const view = getActiveTimerViewModel({
    phase: isRunning ? 'running' : 'paused',
    plannedMinutes: snapshot.plannedMinutes,
    actualElapsedSeconds: elapsedSeconds,
    displayMode: 'elapsed',
  });

  return {
    hasOpenSession: true,
    title: snapshot.title,
    view,
    clockMovedBackwards,
    canPause: isRunning,
    canResume: !isRunning,
    canFinish: true,
  };
}
