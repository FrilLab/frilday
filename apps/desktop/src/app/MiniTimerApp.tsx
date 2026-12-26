import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CLOSE_TO_TRAY_KEY,
  MINI_TIMER_ALWAYS_ON_TOP_KEY,
  TRAY_SHOW_ACTIVITY_TITLE_KEY,
  createFallbackCapabilities,
  createIdleSessionSnapshot,
  finishDesktopSession,
  focusMainWindow,
  getDesktopCapabilities,
  getDesktopSessionSnapshot,
  listenPreferencesChanged,
  listenSessionStateChanged,
  pauseDesktopSession,
  resumeDesktopSession,
  setMiniTimerAlwaysOnTop,
  type DesktopCapabilities,
  type DesktopSessionSnapshot,
} from '../infrastructure/tauri/desktopShell';
import { projectMiniTimerSnapshot } from '../features/timer/miniTimerModel';
import { MiniTimerView } from '../features/timer/components/MiniTimerView';
import { message } from '../i18n/current';

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return message('error.action');
}

export function MiniTimerApp() {
  const [snapshot, setSnapshot] = useState<DesktopSessionSnapshot>(() =>
    createIdleSessionSnapshot(),
  );
  const [capabilities, setCapabilities] = useState<DesktopCapabilities>(() =>
    createFallbackCapabilities(),
  );
  const [nowMillis, setNowMillis] = useState<number>(() => Date.now());
  const [busyAction, setBusyAction] = useState<
    'pause' | 'resume' | 'finish' | 'pin' | null
  >(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const refreshFromBackend = useCallback(async () => {
    try {
      const [nextSnapshot, nextCaps] = await Promise.all([
        getDesktopSessionSnapshot(),
        getDesktopCapabilities(),
      ]);
      setSnapshot(nextSnapshot);
      setCapabilities(nextCaps);
      setNowMillis(Date.now());
    } catch (error) {
      setErrorMsg(formatError(error));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.all([getDesktopSessionSnapshot(), getDesktopCapabilities()])
      .then(([nextSnapshot, nextCaps]) => {
        if (!alive) return;
        setSnapshot(nextSnapshot);
        setCapabilities(nextCaps);
        setNowMillis(Date.now());
      })
      .catch((error: unknown) => {
        if (alive) setErrorMsg(formatError(error));
      });

    return () => {
      alive = false;
    };
  }, []);

  // Listen for authoritative session & preference updates from Main Window / Tray
  useEffect(() => {
    let active = true;
    let unlistenSession: (() => void) | null = null;
    let unlistenPrefs: (() => void) | null = null;

    void listenSessionStateChanged((event) => {
      if (!active) return;
      setSnapshot(event.snapshot);
      setNowMillis(Date.now());
      setErrorMsg(null);
    }).then((fn) => {
      if (active) unlistenSession = fn;
      else fn();
    });

    void listenPreferencesChanged((event) => {
      if (!active) return;
      if (
        event.key === MINI_TIMER_ALWAYS_ON_TOP_KEY ||
        event.key === CLOSE_TO_TRAY_KEY ||
        event.key === TRAY_SHOW_ACTIVITY_TITLE_KEY
      ) {
        void getDesktopCapabilities()
          .then((caps) => {
            if (active) setCapabilities(caps);
          })
          .catch(() => {});
      }
    }).then((fn) => {
      if (active) unlistenPrefs = fn;
      else fn();
    });

    return () => {
      active = false;
      unlistenSession?.();
      unlistenPrefs?.();
    };
  }, []);

  // Re-sync wall clock immediately on tick, focus, or wake from OS sleep
  const isRunning = snapshot.hasOpenSession && snapshot.phase === 'running';
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const syncClock = () => {
      setNowMillis(Date.now());
    };
    const onWake = () => {
      syncClock();
      void refreshFromBackend();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        onWake();
      }
    };

    const intervalId = isRunning ? window.setInterval(syncClock, 1000) : null;
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      if (intervalId != null) window.clearInterval(intervalId);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isRunning, refreshFromBackend]);

  const model = useMemo(
    () => projectMiniTimerSnapshot(snapshot, nowMillis),
    [snapshot, nowMillis],
  );

  const runSessionAction = async (
    action: 'pause' | 'resume' | 'finish',
    operation: () => Promise<{ snapshot: DesktopSessionSnapshot }>,
  ) => {
    if (busyAction !== null) return;
    setBusyAction(action);
    setErrorMsg(null);
    try {
      const result = await operation();
      setSnapshot(result.snapshot);
      setNowMillis(Date.now());
    } catch (error) {
      setErrorMsg(formatError(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handlePause = () => {
    void runSessionAction('pause', () => pauseDesktopSession());
  };

  const handleResume = () => {
    void runSessionAction('resume', () => resumeDesktopSession());
  };

  const handleFinish = () => {
    void runSessionAction('finish', () => finishDesktopSession());
  };

  const handleReturnToMain = () => {
    void focusMainWindow('today').catch((error) => {
      setErrorMsg(formatError(error));
    });
  };

  const handleToggleAlwaysOnTop = () => {
    if (busyAction !== null) return;
    const next = !capabilities.miniTimerAlwaysOnTop;
    setBusyAction('pin');
    setErrorMsg(null);
    void setMiniTimerAlwaysOnTop(next)
      .then((updated) => {
        setCapabilities(updated);
      })
      .catch((error) => {
        setErrorMsg(formatError(error));
        void getDesktopCapabilities()
          .then(setCapabilities)
          .catch(() => {});
      })
      .finally(() => {
        setBusyAction(null);
      });
  };

  return (
    <MiniTimerView
      model={model}
      alwaysOnTop={capabilities.miniTimerAlwaysOnTop}
      alwaysOnTopSupported={capabilities.alwaysOnTopSupported}
      busyAction={busyAction}
      errorMsg={errorMsg}
      onDismissError={() => setErrorMsg(null)}
      onPause={handlePause}
      onResume={handleResume}
      onFinish={handleFinish}
      onReturnToMain={handleReturnToMain}
      onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
    />
  );
}
