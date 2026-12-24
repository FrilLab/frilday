import { useContext, useEffect, useState, type ReactNode } from 'react';
import { LocaleContext } from '../../i18n/context';
import type {
  CalendarImportOutput,
  CalendarProviderState,
} from '../../infrastructure/tauri/calendarProvider';
import { defaultCalendarWindow } from '../../shared/utils/calendarWindow';
import { Badge, Button } from '../../shared/ui';

/** Provider commands; each resolves after stored Plans were reloaded. */
export type CalendarProviderActions<State extends CalendarProviderState> = {
  getState: () => Promise<State>;
  connect: () => Promise<State>;
  refresh: () => Promise<State>;
  saveSelection: (selectedCalendarIds: string[]) => Promise<State>;
  sync: (startYmd: string, endYmd: string) => Promise<CalendarImportOutput>;
  disconnect: () => Promise<State>;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function CalendarProviderSettings<State extends CalendarProviderState>({
  actions,
  messages,
  renderConnect,
  renderStatus,
}: {
  actions: CalendarProviderActions<State>;
  /** Catalog path holding the provider's own title, description and actions. */
  messages: string;
  /** Replaces the plain connect button when connecting needs input. */
  renderConnect?: (props: {
    state: State;
    busy: boolean;
    connect: (operation: () => Promise<State>) => Promise<void>;
  }) => ReactNode;
  /** Provider-specific guidance above the calendar controls. */
  renderStatus?: (state: State) => ReactNode;
}) {
  const { t } = useContext(LocaleContext);
  const [state, setState] = useState<State | null>(null);
  const [selectedCalendarIds, setSelectedCalendarIds] = useState<string[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void actions
      .getState()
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
  }, [actions]);

  const applyState = (nextState: State) => {
    setState(nextState);
    setSelectedCalendarIds(nextState.selectedCalendarIds);
  };

  const runAction = async (
    action: string,
    operation: () => Promise<State>,
  ) => {
    setBusyAction(action);
    setError(null);
    setNotice(null);
    try {
      applyState(await operation());
      if (action === 'save') setNotice(t('settings.calendars.saved'));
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
      ? t('settings.calendars.syncing')
      : busyAction === 'refresh'
        ? t('settings.calendars.refreshing')
        : busyAction === 'connect'
          ? t('settings.calendars.connecting')
          : busyAction === 'disconnect'
            ? t('settings.calendars.disconnecting')
            : busyAction === 'save'
              ? t('settings.calendars.saving')
              : null;

  const saveSelection = () => {
    if (selectedCalendarIds.length === 0) {
      setError(t('settings.calendars.selectAtLeastOne'));
      return;
    }
    void runAction('save', () => actions.saveSelection(selectedCalendarIds));
  };

  const syncNow = async () => {
    if (!state?.connected || selectedCalendarIds.length === 0) return;
    setBusyAction('sync');
    setError(null);
    setNotice(null);
    try {
      const { startYmd, endYmd } = defaultCalendarWindow();
      const result = await actions.sync(startYmd, endYmd);
      applyState(await actions.getState());
      setNotice(
        t('settings.calendars.syncComplete', {
          imported: result.importedEventCount,
          removed: result.removedEventCount,
        }),
      );
    } catch (syncError: unknown) {
      setError(errorMessage(syncError));
      try {
        applyState(await actions.getState());
      } catch {
        // Preserve the actionable sync error when the state refresh also fails.
      }
    } finally {
      setBusyAction(null);
    }
  };

  // Shown only where it can work, such as Apple Calendar on a Mac.
  if (state?.supported === false) return null;

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium text-[var(--text-primary)]">
              {t(`${messages}.title`)}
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
                  ? t('settings.calendars.connected')
                  : state.reauthorizationRequired
                    ? t('settings.calendars.reauthorizationRequired')
                    : t('settings.calendars.disconnected')}
              </Badge>
            )}
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-[var(--text-secondary)]">
            {t(`${messages}.desc`)}
          </p>
        </div>

        {state && !state.connected && !renderConnect && (
          <Button
            variant="primary"
            size="sm"
            disabled={busyAction !== null || !state.clientConfigured}
            onClick={() => void runAction('connect', () => actions.connect())}>
            {state.reauthorizationRequired
              ? t(`${messages}.reconnect`)
              : t(`${messages}.connect`)}
          </Button>
        )}
      </div>

      {!state && !error && (
        <p className="mt-3 text-xs text-[var(--text-muted)]">
          {t('settings.calendars.loading')}
        </p>
      )}

      {state && (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-[var(--text-muted)]">
            {t('settings.calendars.scope')}
          </p>

          {!state.clientConfigured && (
            <p className="rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning-fg)]">
              {t(`${messages}.clientSetup`)}
            </p>
          )}

          {renderStatus?.(state)}

          {!state.connected &&
            renderConnect?.({
              state,
              busy: busyAction !== null,
              connect: (operation) => runAction('connect', operation),
            })}

          {(state.connected || state.reauthorizationRequired) && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction !== null || !state.connected}
                onClick={() => void runAction('refresh', actions.refresh)}>
                {t('settings.calendars.refresh')}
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
                  ? t('settings.calendars.syncing')
                  : t('settings.calendars.syncNow')}
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction('disconnect', actions.disconnect)
                }>
                {t('settings.calendars.disconnect')}
              </Button>
            </div>
          )}

          {state.connected && state.calendars.length > 0 && (
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-[var(--text-primary)]">
                  {t('settings.calendars.calendars')}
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
                            ({t('settings.calendars.primary')})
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
              {t('settings.calendars.noCalendars')}
            </p>
          )}

          {(state.lastSyncAt || state.lastSyncError || state.connected) && (
            <div className="space-y-1 text-xs">
              {state.lastSyncAt && (
                <p className="tabular-nums text-[var(--text-muted)]">
                  {t('settings.calendars.lastSync')}{' '}
                  {new Date(state.lastSyncAt).toLocaleString()}
                </p>
              )}
              {!state.lastSyncAt && state.connected && !state.lastSyncError && (
                <p className="text-[var(--text-muted)]">
                  {t('settings.calendars.neverSynced')}
                </p>
              )}
              {state.lastSyncError && (
                <p className="text-[var(--status-warning-fg)]">
                  {t('settings.calendars.lastSyncError')}:{' '}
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
