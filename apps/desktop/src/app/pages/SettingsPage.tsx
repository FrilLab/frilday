import { useContext, useEffect, useRef, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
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
import { Badge, Button, Input, Select } from '../../shared/ui';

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

          <SettingsSection title={t('settings.sections.integrations')}>
            <GoogleCalendarSettings />
          </SettingsSection>
        </div>
      </div>
    </div>
  );
}
