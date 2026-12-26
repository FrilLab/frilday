import { invoke } from '@tauri-apps/api/core';
import type { TimeEntry } from '../../shared/types';
import { hasBackend, invokeBackend } from '../backend';
import { isTauri } from './runtime';

export const EVENT_SESSION_STATE_CHANGED = 'frilday://session-state-changed';
export const EVENT_PREFERENCES_CHANGED = 'frilday://preferences-changed';
export const EVENT_NAVIGATE_TAB = 'frilday://navigate-tab';
export const EVENT_OPEN_QUICK_ACTIONS = 'frilday://open-quick-actions';

export const MINI_TIMER_ALWAYS_ON_TOP_KEY = 'settings.desktop.miniTimerAlwaysOnTop';
export const CLOSE_TO_TRAY_KEY = 'settings.desktop.closeToTray';
export const TRAY_SHOW_ACTIVITY_TITLE_KEY = 'settings.desktop.trayShowActivityTitle';

export type DesktopSessionStatus = 'idle' | 'running' | 'paused' | 'overtime';
export type DesktopSessionPhase = 'ready' | 'running' | 'paused';

export type DesktopSessionSnapshot = {
  hasOpenSession: boolean;
  sessionId: string | null;
  taskId: string | null;
  planId: string | null;
  title: string | null;
  date: string | null;
  status: DesktopSessionStatus;
  phase: DesktopSessionPhase;
  plannedMinutes: number | null;
  elapsedSeconds: number;
  remainingSeconds: number;
  overtimeSeconds: number;
  targetReached: boolean;
  startedAt: string | null;
  pausedAt: string | null;
  activeStartedAt: string | null;
  accumulatedMillis: number;
  priorElapsedMillis: number;
  nowMillis: number;
  clockMovedBackwards: boolean;
};

export type DesktopSessionMutationOutput = {
  changed: boolean;
  timeEntries: TimeEntry[];
  snapshot: DesktopSessionSnapshot;
  lastFinishedTaskId: string | null;
};

export type DesktopCapabilities = {
  platform: string;
  traySupported: boolean;
  trayUnavailableReason: string | null;
  alwaysOnTopSupported: boolean;
  alwaysOnTopUnavailableReason: string | null;
  miniTimerOpen: boolean;
  miniTimerAlwaysOnTop: boolean;
  closeToTray: boolean;
  trayShowActivityTitle: boolean;
};

export type GlobalShortcutError =
  | 'unsupportedPlatform'
  | 'invalidShortcut'
  | 'shortcutConflict'
  | 'registrationFailed'
  | 'storageFailed';

export type GlobalShortcutSettings = {
  supported: boolean;
  enabled: boolean;
  accelerator: string;
  registered: boolean;
  error: GlobalShortcutError | null;
};

export type SessionStateChangedEvent = {
  changed: boolean;
  snapshot: DesktopSessionSnapshot;
  lastFinishedTaskId: string | null;
};

export type PreferenceChangeEvent = {
  key: string;
  value: unknown;
};

export function createIdleSessionSnapshot(nowMillis = Date.now()): DesktopSessionSnapshot {
  return {
    hasOpenSession: false,
    sessionId: null,
    taskId: null,
    planId: null,
    title: null,
    date: null,
    status: 'idle',
    phase: 'ready',
    plannedMinutes: null,
    elapsedSeconds: 0,
    remainingSeconds: 0,
    overtimeSeconds: 0,
    targetReached: false,
    startedAt: null,
    pausedAt: null,
    activeStartedAt: null,
    accumulatedMillis: 0,
    priorElapsedMillis: 0,
    nowMillis,
    clockMovedBackwards: false,
  };
}

export function createFallbackCapabilities(): DesktopCapabilities {
  return {
    platform: 'web',
    traySupported: false,
    trayUnavailableReason:
      'System tray is only available in the native desktop runtime.',
    alwaysOnTopSupported: false,
    alwaysOnTopUnavailableReason:
      'Always-on-top is only available in the native desktop runtime.',
    miniTimerOpen: false,
    miniTimerAlwaysOnTop: false,
    closeToTray: false,
    trayShowActivityTitle: false,
  };
}

export function createFallbackGlobalShortcutSettings(): GlobalShortcutSettings {
  return {
    supported: false,
    enabled: false,
    accelerator: 'CommandOrControl+Shift+Space',
    registered: false,
    error: 'unsupportedPlatform',
  };
}

export function isMiniTimerSurface(): boolean {
  if (typeof window === 'undefined' || !window.location) {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('surface') === 'mini-timer';
}

export async function getDesktopCapabilities(): Promise<DesktopCapabilities> {
  if (!isTauri()) {
    return createFallbackCapabilities();
  }
  return invoke<DesktopCapabilities>('desktop_get_capabilities');
}

export async function openMiniTimer(): Promise<DesktopCapabilities> {
  if (!isTauri()) {
    throw new Error('Mini Timer window requires the native desktop runtime.');
  }
  return invoke<DesktopCapabilities>('desktop_open_mini_timer');
}

export async function closeMiniTimer(): Promise<DesktopCapabilities> {
  if (!isTauri()) {
    return createFallbackCapabilities();
  }
  return invoke<DesktopCapabilities>('desktop_close_mini_timer');
}

export async function focusMainWindow(navigateTab?: string): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke<void>('desktop_focus_main_window', {
    request: { navigateTab: navigateTab ?? null },
  });
}

export async function setMiniTimerAlwaysOnTop(
  enabled: boolean,
): Promise<DesktopCapabilities> {
  if (!isTauri()) {
    throw new Error('Always-on-top requires the native desktop runtime.');
  }
  return invoke<DesktopCapabilities>('desktop_set_mini_timer_always_on_top', {
    request: { enabled },
  });
}

export async function setCloseToTray(
  enabled: boolean,
): Promise<DesktopCapabilities> {
  if (!isTauri()) {
    return createFallbackCapabilities();
  }
  return invoke<DesktopCapabilities>('desktop_set_close_to_tray', {
    request: { enabled },
  });
}

export async function setTrayShowActivityTitle(
  enabled: boolean,
): Promise<DesktopCapabilities> {
  if (!isTauri()) {
    return createFallbackCapabilities();
  }
  return invoke<DesktopCapabilities>('desktop_set_tray_show_activity_title', {
    request: { enabled },
  });
}

export async function quitDesktopApp(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  await invoke<void>('desktop_quit_app');
}

export async function getGlobalShortcutSettings(): Promise<GlobalShortcutSettings> {
  if (!isTauri()) return createFallbackGlobalShortcutSettings();
  return invoke<GlobalShortcutSettings>('desktop_get_global_shortcut');
}

export async function setGlobalShortcutSettings(input: {
  enabled: boolean;
  accelerator: string;
}): Promise<GlobalShortcutSettings> {
  if (!isTauri()) return createFallbackGlobalShortcutSettings();
  return invoke<GlobalShortcutSettings>('desktop_set_global_shortcut', {
    request: input,
  });
}

export async function takePendingQuickActionsRequest(): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>('desktop_take_pending_request');
}

export async function getDesktopSessionSnapshot(): Promise<DesktopSessionSnapshot> {
  if (!isTauri()) {
    return createIdleSessionSnapshot();
  }
  return invoke<DesktopSessionSnapshot>('desktop_get_session_snapshot');
}

export async function startDesktopSession(input: {
  sessionId: string;
  taskId: string;
  planId?: string | null;
  dateYmd: string;
  startedAt: string;
}): Promise<DesktopSessionMutationOutput> {
  if (!hasBackend()) {
    throw new Error('Timer changes need FrilDay storage, which is unavailable in this runtime.');
  }
  return invokeBackend<DesktopSessionMutationOutput>('desktop_session_start', {
    request: {
      sessionId: input.sessionId,
      taskId: input.taskId,
      planId: input.planId ?? null,
      dateYmd: input.dateYmd,
      startedAt: input.startedAt,
    },
  });
}

export async function pauseDesktopSession(input?: {
  taskId?: string;
  dateYmd?: string;
  timestampIso?: string;
}): Promise<DesktopSessionMutationOutput> {
  if (!hasBackend()) {
    throw new Error('Timer changes need FrilDay storage, which is unavailable in this runtime.');
  }
  return invokeBackend<DesktopSessionMutationOutput>('desktop_session_pause', {
    request: {
      taskId: input?.taskId ?? null,
      dateYmd: input?.dateYmd ?? null,
      timestampIso: input?.timestampIso ?? null,
    },
  });
}

export async function resumeDesktopSession(input?: {
  taskId?: string;
  dateYmd?: string;
  timestampIso?: string;
}): Promise<DesktopSessionMutationOutput> {
  if (!hasBackend()) {
    throw new Error('Timer changes need FrilDay storage, which is unavailable in this runtime.');
  }
  return invokeBackend<DesktopSessionMutationOutput>('desktop_session_resume', {
    request: {
      taskId: input?.taskId ?? null,
      dateYmd: input?.dateYmd ?? null,
      timestampIso: input?.timestampIso ?? null,
    },
  });
}

export async function finishDesktopSession(input?: {
  taskId?: string;
  dateYmd?: string;
  timestampIso?: string;
}): Promise<DesktopSessionMutationOutput> {
  if (!hasBackend()) {
    throw new Error('Timer changes need FrilDay storage, which is unavailable in this runtime.');
  }
  return invokeBackend<DesktopSessionMutationOutput>('desktop_session_finish', {
    request: {
      taskId: input?.taskId ?? null,
      dateYmd: input?.dateYmd ?? null,
      timestampIso: input?.timestampIso ?? null,
    },
  });
}

export async function shortenDesktopSession(input: {
  sessionId: string;
  minutes: number;
  timestampIso: string;
}): Promise<DesktopSessionMutationOutput> {
  return invokeBackend<DesktopSessionMutationOutput>('desktop_session_shorten', {
    request: input,
  });
}

/** What shortening would store. The rule stays in Rust; nothing is saved. */
export async function previewShortenedSession(
  timeEntry: TimeEntry,
  minutes: number,
): Promise<TimeEntry> {
  return invokeBackend<TimeEntry>('core_shorten_session', {
    request: { timeEntry, minutes },
  });
}

export async function listenSessionStateChanged(
  handler: (payload: SessionStateChangedEvent) => void,
): Promise<() => void> {
  if (!isTauri()) {
    return () => {};
  }
  const { listen } = await import('@tauri-apps/api/event');
  return listen<SessionStateChangedEvent>(EVENT_SESSION_STATE_CHANGED, (event) => {
    handler(event.payload);
  });
}

export async function listenPreferencesChanged(
  handler: (payload: PreferenceChangeEvent) => void,
): Promise<() => void> {
  if (!isTauri()) {
    return () => {};
  }
  const { listen } = await import('@tauri-apps/api/event');
  return listen<PreferenceChangeEvent>(EVENT_PREFERENCES_CHANGED, (event) => {
    handler(event.payload);
  });
}

export async function listenNavigateTab(
  handler: (tab: string) => void,
): Promise<() => void> {
  if (!isTauri()) {
    return () => {};
  }
  const { listen } = await import('@tauri-apps/api/event');
  return listen<string>(EVENT_NAVIGATE_TAB, (event) => {
    if (typeof event.payload === 'string') {
      handler(event.payload);
    }
  });
}

export async function listenQuickActionsRequested(
  handler: () => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen(EVENT_OPEN_QUICK_ACTIONS, handler);
}
