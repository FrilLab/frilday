import { useContext, useEffect, useRef, useState } from 'react';
import { Monitor, Moon, PictureInPicture2, Sun } from 'lucide-react';
import type { Locale } from '../../i18n';
import { LocaleContext } from '../../i18n/context';
import { ThemeContext, type ThemePreference } from '../theme/theme';
import {
  MAX_DAILY_CAPACITY_MINUTES,
  MIN_DAILY_CAPACITY_MINUTES,
} from '../../domain/schedule/weeklyTimeBudget';
import {
  connectGoogleCalendar,
  getGoogleCalendarState,
  type GoogleCalendarViewState,
} from '../../infrastructure/tauri/googleCalendar';
import { toYmd } from '../../shared/utils/date';
import {
  disconnectCalendar,
  refreshCalendars,
  saveCalendarSelection,
  syncCalendarEvents,
} from './calendarSettingsActions';
import {
  CLOSE_TO_TRAY_KEY,
  MINI_TIMER_ALWAYS_ON_TOP_KEY,
  TRAY_SHOW_ACTIVITY_TITLE_KEY,
  createFallbackCapabilities,
  getDesktopCapabilities,
  getGlobalShortcutSettings,
  listenPreferencesChanged,
  openMiniTimer,
  quitDesktopApp,
  setCloseToTray,
  setMiniTimerAlwaysOnTop,
  setTrayShowActivityTitle,
  setGlobalShortcutSettings,
  type GlobalShortcutError,
  type GlobalShortcutSettings,
  type DesktopCapabilities,
} from '../../infrastructure/tauri/desktopShell';
import { platformRuntime } from '../../infrastructure/platform';
import { BackupSettings } from '../../features/backup/BackupSettings';
import { WebDeviceSettings } from '../../features/web/WebDeviceSettings';
import { Badge, Button, Input, Select } from '../../shared/ui';
import {
  detectShortcutPlatform,
  formatShortcutLabel,
  getBuiltInShortcuts,
  parseShortcutString,
  shortcutStringFromKeyboardEvent,
  validateShortcutCandidate,
} from '../../features/quickActions/shortcuts';

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return 'Google Calendar integration failed.';
}

function SettingsSection(props: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h2 className="border-b border-[var(--border-subtle)] pb-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {props.title}
      </h2>
      <div className="divide-y divide-[var(--border-subtle)]">
        {props.children}
      </div>
    </section>
  );
}

function GoogleCalendarSettings() {
  const { t } = useContext(LocaleContext);
  const [state, setState] = useState<GoogleCalendarViewState | null>(null);
  const [selectedCalendarIds, setSelectedCalendarIds] = useState<string[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void getGoogleCalendarState()
      .then((nextState) => {
        if (!current) return;
        setState(nextState);
        setSelectedCalendarIds(nextState.selectedCalendarIds);
      })
      .catch((nextError: unknown) => {
        if (current) setError(errorMessage(nextError));
      });

    return () => {
      current = false;
    };
  }, []);

  const applyState = (nextState: GoogleCalendarViewState) => {
    setState(nextState);
    setSelectedCalendarIds(nextState.selectedCalendarIds);
  };

  const runAction = async (
    action: string,
    operation: () => Promise<GoogleCalendarViewState>,
  ) => {
    setBusyAction(action);
    setError(null);
    setNotice(null);
    try {
      applyState(await operation());
      if (action === 'save') setNotice(t('settings.googleCalendar.saved'));
    } catch (actionError: unknown) {
      setError(errorMessage(actionError));
    } finally {
      setBusyAction(null);
    }
  };

  const toggleCalendar = (calendarId: string) => {
    setSelectedCalendarIds((current) =>
      current.includes(calendarId)
        ? current.filter((id) => id !== calendarId)
        : [...current, calendarId],
    );
    setNotice(null);
    setError(null);
  };

  const selectionDirty =
    state != null &&
    [...selectedCalendarIds].sort().join('\u0000') !==
      [...state.selectedCalendarIds].sort().join('\u0000');

  const busyLabel =
    busyAction === 'sync'
      ? t('settings.googleCalendar.syncing')
      : busyAction === 'refresh'
        ? t('settings.googleCalendar.refreshing')
        : busyAction === 'connect'
          ? t('settings.googleCalendar.connecting')
          : busyAction === 'disconnect'
            ? t('settings.googleCalendar.disconnecting')
            : busyAction === 'save'
              ? t('settings.googleCalendar.saving')
              : null;

  const saveSelection = () => {
    if (selectedCalendarIds.length === 0) {
      setError(t('settings.googleCalendar.selectAtLeastOne'));
      return;
    }
    void runAction('save', () => saveCalendarSelection(selectedCalendarIds));
  };

  const syncNow = async () => {
    if (!state?.connected || selectedCalendarIds.length === 0) return;
    setBusyAction('sync');
    setError(null);
    setNotice(null);
    try {
      const end = new Date();
      const start = new Date(end);
      start.setDate(start.getDate() - 90);
      end.setDate(end.getDate() + 365);
      const result = await syncCalendarEvents(toYmd(start), toYmd(end));
      applyState(await getGoogleCalendarState());
      setNotice(
        t('settings.googleCalendar.syncComplete', {
          imported: result.importedEventCount,
          removed: result.removedEventCount,
        }),
      );
    } catch (syncError: unknown) {
      setError(errorMessage(syncError));
      try {
        applyState(await getGoogleCalendarState());
      } catch {
        // Preserve the actionable sync error when the state refresh also fails.
      }
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium text-[var(--text-primary)]">
              {t('settings.googleCalendar.title')}
            </h3>
            {state && (
              <Badge
                tone={
                  state.connected
                    ? 'info'
                    : state.reauthorizationRequired
                      ? 'warning'
                      : 'neutral'
                }>
                {state.connected
                  ? t('settings.googleCalendar.connected')
                  : state.reauthorizationRequired
                    ? t('settings.googleCalendar.reauthorizationRequired')
                    : t('settings.googleCalendar.disconnected')}
              </Badge>
            )}
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[var(--text-secondary)]">
            {t('settings.googleCalendar.desc')}
          </p>
        </div>

        {state && !state.connected && (
          <Button
            variant="primary"
            size="sm"
            disabled={busyAction !== null || !state.clientConfigured}
            onClick={() => void runAction('connect', connectGoogleCalendar)}>
            {state.reauthorizationRequired
              ? t('settings.googleCalendar.reconnect')
              : t('settings.googleCalendar.connect')}
          </Button>
        )}
      </div>

      {!state && !error && (
        <p className="mt-3 text-xs text-[var(--text-muted)]">
          {t('settings.googleCalendar.loading')}
        </p>
      )}

      {state && (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-[var(--text-muted)]">
            {t('settings.googleCalendar.scope')}
          </p>

          {!state.clientConfigured && (
            <p className="rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning-fg)]">
              {t('settings.googleCalendar.clientSetup')}
            </p>
          )}

          {(state.connected || state.reauthorizationRequired) && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction !== null || !state.connected}
                onClick={() => void runAction('refresh', refreshCalendars)}>
                {t('settings.googleCalendar.refresh')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={
                  busyAction !== null ||
                  !state.connected ||
                  selectedCalendarIds.length === 0 ||
                  selectionDirty
                }
                onClick={() => void syncNow()}>
                {busyAction === 'sync'
                  ? t('settings.googleCalendar.syncing')
                  : t('settings.googleCalendar.syncNow')}
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction('disconnect', disconnectCalendar)
                }>
                {t('settings.googleCalendar.disconnect')}
              </Button>
            </div>
          )}

          {state.connected && state.calendars.length > 0 && (
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-[var(--text-primary)]">
                  {t('settings.googleCalendar.calendars')}
                </p>
                <Button
                  variant="primary"
                  size="xs"
                  disabled={busyAction !== null}
                  onClick={saveSelection}>
                  {t('common.save')}
                </Button>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {state.calendars.map((calendar) => (
                  <label
                    key={calendar.id}
                    className="flex cursor-pointer items-start gap-2.5 py-2 first:pt-0 last:pb-0">
                    <input
                      type="checkbox"
                      checked={selectedCalendarIds.includes(calendar.id)}
                      onChange={() => toggleCalendar(calendar.id)}
                      className="mt-0.5 accent-[var(--accent-progress)]"
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-medium text-[var(--text-primary)]">
                        {calendar.summary}
                        {calendar.primary && (
                          <span className="ml-1.5 font-normal text-[var(--text-muted)]">
                            ({t('settings.googleCalendar.primary')})
                          </span>
                        )}
                      </span>
                      {calendar.description && (
                        <span className="mt-0.5 block truncate text-[11px] text-[var(--text-muted)]">
                          {calendar.description}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {state.connected && state.calendars.length === 0 && (
            <p className="text-xs text-[var(--text-muted)]">
              {t('settings.googleCalendar.noCalendars')}
            </p>
          )}

          {(state.lastSyncAt || state.lastSyncError || state.connected) && (
            <div className="space-y-1 text-xs">
              {state.lastSyncAt && (
                <p className="tabular-nums text-[var(--text-muted)]">
                  {t('settings.googleCalendar.lastSync')}{' '}
                  {new Date(state.lastSyncAt).toLocaleString()}
                </p>
              )}
              {!state.lastSyncAt && state.connected && !state.lastSyncError && (
                <p className="text-[var(--text-muted)]">
                  {t('settings.googleCalendar.neverSynced')}
                </p>
              )}
              {state.lastSyncError && (
                <p className="text-[var(--status-warning-fg)]">
                  {t('settings.googleCalendar.lastSyncError')}:{' '}
                  {state.lastSyncError}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {error && (
        <p className="mt-2.5 text-xs text-[var(--status-danger-fg)]" role="alert">
          {error}
        </p>
      )}
      {busyLabel && (
        <p
          className="mt-2.5 text-xs text-[var(--status-info-fg)]"
          aria-live="polite">
          {busyLabel}
        </p>
      )}
      {notice && (
        <p className="mt-2.5 text-xs text-[var(--text-primary)]">{notice}</p>
      )}
    </div>
  );
}

function DesktopTraySettings() {
  const { t } = useContext(LocaleContext);
  const isNative = platformRuntime.isNativeDesktop();
  const [capabilities, setCapabilities] = useState<DesktopCapabilities>(() =>
    createFallbackCapabilities(),
  );
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void getDesktopCapabilities()
      .then((next) => {
        if (active) {
          setCapabilities(next);
          setLoaded(true);
        }
      })
      .catch((nextError: unknown) => {
        if (active) {
          setError(errorMessage(nextError));
          setLoaded(true);
        }
      });

    let unlisten: (() => void) | null = null;
    void listenPreferencesChanged((event) => {
      if (!active) return;
      if (
        event.key === MINI_TIMER_ALWAYS_ON_TOP_KEY ||
        event.key === CLOSE_TO_TRAY_KEY ||
        event.key === TRAY_SHOW_ACTIVITY_TITLE_KEY
      ) {
        void getDesktopCapabilities()
          .then((next) => {
            if (active) setCapabilities(next);
          })
          .catch(() => {});
      }
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const runToggle = async (
    key: string,
    action: () => Promise<DesktopCapabilities>,
  ) => {
    setBusy(key);
    setError(null);
    try {
      setCapabilities(await action());
    } catch (actionError: unknown) {
      setError(errorMessage(actionError));
      try {
        setCapabilities(await getDesktopCapabilities());
      } catch {
        // Keep actionable error message visible.
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="divide-y divide-[var(--border-subtle)]">
      {/* Mini Timer window + always-on-top opt-in */}
      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-[var(--text-primary)]">
            {t('settings.desktop.miniTimer.title')}
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {t('settings.desktop.miniTimer.desc')}
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          disabled={!isNative || busy !== null}
          onClick={() => void runToggle('open', openMiniTimer)}>
          <PictureInPicture2 size={14} aria-hidden="true" />
          {t('miniTimer.open')}
        </Button>
      </div>

      {/* Opt-in Always on Top */}
      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-[var(--text-primary)]">
            {t('settings.desktop.alwaysOnTop.title')}
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {t('settings.desktop.alwaysOnTop.desc')}
          </p>
          {loaded && !capabilities.alwaysOnTopSupported && (
            <p className="mt-1 text-[11px] text-[var(--status-warning-fg)]">
              {t('settings.desktop.alwaysOnTop.unsupported')}
            </p>
          )}
        </div>

        <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={capabilities.miniTimerAlwaysOnTop}
            disabled={
              !isNative || !capabilities.alwaysOnTopSupported || busy !== null
            }
            onChange={(event) =>
              void runToggle('alwaysOnTop', () =>
                setMiniTimerAlwaysOnTop(event.target.checked),
              )
            }
            className="accent-[var(--accent-progress)]"
          />
          <span>
            {capabilities.miniTimerAlwaysOnTop
              ? t('settings.desktop.enabled')
              : t('settings.desktop.disabled')}
          </span>
        </label>
      </div>

      <GlobalQuickActionsShortcutSettings />

      {/* Close window vs Quit semantics */}
      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium text-[var(--text-primary)]">
              {t('settings.desktop.closeToTray.title')}
            </h3>
            {loaded && (
              <Badge tone={capabilities.traySupported ? 'info' : 'warning'}>
                {capabilities.traySupported
                  ? t('settings.desktop.trayAvailable')
                  : t('settings.desktop.trayUnavailable')}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {t('settings.desktop.closeToTray.desc')}
          </p>
          {loaded && !capabilities.traySupported && (
            <p className="mt-1 text-[11px] text-[var(--status-warning-fg)]">
              {t('settings.desktop.closeToTray.unsupported')}
            </p>
          )}
        </div>

        <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={capabilities.traySupported && capabilities.closeToTray}
            disabled={!isNative || !capabilities.traySupported || busy !== null}
            onChange={(event) =>
              void runToggle('closeToTray', () =>
                setCloseToTray(event.target.checked),
              )
            }
            className="accent-[var(--accent-progress)]"
          />
          <span>
            {capabilities.traySupported && capabilities.closeToTray
              ? t('settings.desktop.enabled')
              : t('settings.desktop.disabled')}
          </span>
        </label>
      </div>

      {/* Tray privacy control (hidden by default) */}
      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-[var(--text-primary)]">
            {t('settings.desktop.trayPrivacy.title')}
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {t('settings.desktop.trayPrivacy.desc')}
          </p>
        </div>

        <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={capabilities.trayShowActivityTitle}
            disabled={!isNative || !capabilities.traySupported || busy !== null}
            onChange={(event) =>
              void runToggle('trayPrivacy', () =>
                setTrayShowActivityTitle(event.target.checked),
              )
            }
            className="accent-[var(--accent-progress)]"
          />
          <span>
            {capabilities.trayShowActivityTitle
              ? t('settings.desktop.enabled')
              : t('settings.desktop.disabled')}
          </span>
        </label>
      </div>

      {/* Explicit Quit control */}
      {isNative && (
        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-medium text-[var(--text-primary)]">
              {t('settings.desktop.quit.title')}
            </h3>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {t('settings.desktop.quit.desc')}
            </p>
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => void quitDesktopApp()}>
            {t('settings.desktop.quit.action')}
          </Button>
        </div>
      )}

      {error && (
        <p className="py-2 text-xs text-[var(--status-danger-fg)]" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function GlobalQuickActionsShortcutSettings() {
  const { t } = useContext(LocaleContext);
  const isNative = platformRuntime.isNativeDesktop();
  const platform = detectShortcutPlatform();
  const [settings, setSettings] = useState<GlobalShortcutSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [accelerator, setAccelerator] = useState('CommandOrControl+Shift+Space');
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<GlobalShortcutError | null>(null);

  useEffect(() => {
    let active = true;
    void getGlobalShortcutSettings()
      .then((next) => {
        if (!active) return;
        setSettings(next);
        setEnabled(next.enabled);
        setAccelerator(next.accelerator);
        setError(next.error);
      })
      .catch(() => {
        if (active) setError('registrationFailed');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!recording) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (
        event.key === 'Escape' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        setRecording(false);
        return;
      }
      const captured = shortcutStringFromKeyboardEvent(event);
      if (captured) {
        setAccelerator(captured);
        setError(null);
        setRecording(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [recording]);

  const validation = validateShortcutCandidate(
    accelerator,
    getBuiltInShortcuts(platform),
    platform,
  );
  const dirty =
    settings != null &&
    (enabled !== settings.enabled || accelerator !== settings.accelerator);
  const retryRegistration = Boolean(settings?.enabled && !settings.registered);
  const canSave =
    isNative &&
    Boolean(settings?.supported) &&
    !busy &&
    (dirty || retryRegistration) &&
    (!enabled || validation.ok);

  const errorText = (value: GlobalShortcutError): string => {
    switch (value) {
      case 'unsupportedPlatform':
        return t('settings.desktop.globalShortcut.errors.unsupported');
      case 'invalidShortcut':
        return t('settings.desktop.globalShortcut.errors.invalid');
      case 'shortcutConflict':
        return t('settings.desktop.globalShortcut.errors.conflict');
      case 'registrationFailed':
        return t('settings.desktop.globalShortcut.errors.registration');
      case 'storageFailed':
        return t('settings.desktop.globalShortcut.errors.storage');
    }
  };

  const validationText = () => {
    if (validation.ok) return null;
    if (validation.reason === 'conflict') {
      return t('settings.desktop.globalShortcut.errors.conflict');
    }
    if (validation.reason === 'missing-modifier') {
      return t('settings.desktop.globalShortcut.errors.modifierRequired');
    }
    return t('settings.desktop.globalShortcut.errors.invalid');
  };

  const shownShortcut = (() => {
    const parsed = parseShortcutString(accelerator, platform);
    return parsed.ok ? formatShortcutLabel(parsed.binding, platform) : accelerator;
  })();

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await setGlobalShortcutSettings({ enabled, accelerator });
      setSettings(next);
      setEnabled(next.enabled);
      setAccelerator(next.accelerator);
      setError(next.error);
    } catch {
      setError('storageFailed');
    } finally {
      setBusy(false);
    }
  };

  const statusText = settings?.registered
    ? t('settings.desktop.globalShortcut.registered')
    : t('settings.desktop.globalShortcut.notRegistered');

  return (
    <div className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium text-[var(--text-primary)]">
            {t('settings.desktop.globalShortcut.title')}
          </h3>
          {settings && (
            <Badge tone={settings.registered ? 'info' : 'neutral'}>
              {statusText}
            </Badge>
          )}
        </div>
        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
          {t('settings.desktop.globalShortcut.desc')}
        </p>
        {settings && !settings.supported && (
          <p className="mt-1 text-[11px] text-[var(--status-warning-fg)]">
            {t('settings.desktop.globalShortcut.errors.unsupported')}
          </p>
        )}
        {recording && (
          <p className="mt-1 text-[11px] text-[var(--status-info-fg)]" aria-live="polite">
            {t('settings.desktop.globalShortcut.recording')}
          </p>
        )}
        {enabled && validationText() && (
          <p className="mt-1 text-[11px] text-[var(--status-danger-fg)]" role="alert">
            {validationText()}
          </p>
        )}
        {error && settings?.supported && (
          <p className="mt-1 text-[11px] text-[var(--status-danger-fg)]" role="alert">
            {errorText(error)}
          </p>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={enabled}
            aria-label={t('settings.desktop.globalShortcut.title')}
            disabled={!isNative || !settings?.supported || busy}
            onChange={(event) => {
              setEnabled(event.target.checked);
              setError(null);
            }}
            className="accent-[var(--accent-progress)]"
          />
          <span>
            {enabled
              ? t('settings.desktop.enabled')
              : t('settings.desktop.disabled')}
          </span>
        </label>
        <kbd className="rounded border border-[var(--border-default)] bg-[var(--surface-muted)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)]">
          {shownShortcut}
        </kbd>
        <Button
          variant="secondary"
          size="sm"
          aria-pressed={recording}
          disabled={!isNative || !settings?.supported || busy}
          onClick={() => setRecording((current) => !current)}>
          {recording
            ? t('settings.desktop.globalShortcut.recording')
            : t('settings.desktop.globalShortcut.record')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={!canSave}
          onClick={() => void save()}>
          {busy
            ? t('settings.desktop.globalShortcut.saving')
            : t('settings.desktop.globalShortcut.save')}
        </Button>
      </div>
    </div>
  );
}

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  labelKey: string;
  icon: typeof Monitor;
}> = [
  { value: 'system', labelKey: 'settings.theme.options.system', icon: Monitor },
  { value: 'light', labelKey: 'settings.theme.options.light', icon: Sun },
  { value: 'dark', labelKey: 'settings.theme.options.dark', icon: Moon },
];

export function SettingsPage(props: {
  dailyCapacityMinutes: number;
  onSetDailyCapacity: (minutes: number) => boolean;
}) {
  const { locale, setLocale, t } = useContext(LocaleContext);
  const { theme, setTheme } = useContext(ThemeContext);
  const isNative = platformRuntime.isNativeDesktop();
  const isWeb = platformRuntime.isWebClient();
  const capacityInputRef = useRef<HTMLInputElement>(null);
  const [capacityError, setCapacityError] = useState<string | null>(null);

  const onChangeLocale = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setLocale(e.target.value as Locale);
  };

  const saveCapacity = () => {
    const minutes = Number(capacityInputRef.current?.value.trim() ?? '');
    if (
      !Number.isInteger(minutes) ||
      minutes < MIN_DAILY_CAPACITY_MINUTES ||
      minutes > MAX_DAILY_CAPACITY_MINUTES
    ) {
      setCapacityError(t('settings.capacity.validation'));
      return;
    }

    if (props.onSetDailyCapacity(minutes)) {
      setCapacityError(null);
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex h-12 shrink-0 items-center border-b border-[var(--border-subtle)] px-4">
        <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
          {t('common.settings')}
        </h1>
      </header>

      <div className="scroll-region min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-5 sm:px-6">
          <SettingsSection title={t('settings.sections.appearance')}>
            {/* Theme */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-medium text-[var(--text-primary)]">
                  {t('settings.theme.title')}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  {t('settings.theme.desc')}
                </p>
              </div>

              <div
                className="flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--surface-subtle)] p-0.5"
                role="group"
                aria-label={t('settings.theme.title')}>
                {THEME_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = theme === opt.value;
                  return (
                    <Button
                      key={opt.value}
                      size="xs"
                      variant="ghost"
                      active={active}
                      aria-pressed={active}
                      onClick={() => setTheme(opt.value)}>
                      <Icon size={12} aria-hidden="true" />
                      {t(opt.labelKey)}
                    </Button>
                  );
                })}
              </div>
            </div>

            {/* Language */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-medium text-[var(--text-primary)]">
                  {t('settings.language.title')}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  {t('settings.language.desc')}
                </p>
              </div>

              <div className="shrink-0">
                <label className="sr-only" htmlFor="settings-locale-select">
                  {t('settings.language.title')}
                </label>
                <Select
                  id="settings-locale-select"
                  value={locale}
                  onChange={onChangeLocale}
                  className="w-36">
                  <option value="en">{t('settings.language.options.en')}</option>
                  <option value="ko">{t('settings.language.options.ko')}</option>
                  <option value="ja">{t('settings.language.options.ja')}</option>
                </Select>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection title={t('settings.sections.planning')}>
            <div className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-medium text-[var(--text-primary)]">
                    {t('settings.capacity.title')}
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    {t('settings.capacity.desc')}
                  </p>
                </div>

                <div className="flex shrink-0 items-end gap-2">
                  <label className="flex flex-col gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                    <span>{t('settings.capacity.label')}</span>
                    <Input
                      key={props.dailyCapacityMinutes}
                      type="number"
                      min={MIN_DAILY_CAPACITY_MINUTES}
                      max={MAX_DAILY_CAPACITY_MINUTES}
                      defaultValue={props.dailyCapacityMinutes}
                      ref={capacityInputRef}
                      onChange={() => setCapacityError(null)}
                      className="w-28 text-right tabular-nums"
                      aria-label={t('settings.capacity.label')}
                    />
                  </label>
                  <Button variant="primary" size="sm" onClick={saveCapacity}>
                    {t('common.save')}
                  </Button>
                </div>
              </div>

              <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                {t('settings.capacity.range')}
              </p>
              {capacityError && (
                <p
                  className="mt-1.5 text-xs text-[var(--status-danger-fg)]"
                  role="alert">
                  {capacityError}
                </p>
              )}
            </div>
          </SettingsSection>

          <SettingsSection title={t('settings.sections.data')}>
            <BackupSettings available={isNative || isWeb} />
            {isWeb && <WebDeviceSettings />}
          </SettingsSection>

          {!isWeb && (
            <>
              <SettingsSection title={t('settings.sections.desktop')}>
                <DesktopTraySettings />
              </SettingsSection>

              <SettingsSection title={t('settings.sections.integrations')}>
                <GoogleCalendarSettings />
              </SettingsSection>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
