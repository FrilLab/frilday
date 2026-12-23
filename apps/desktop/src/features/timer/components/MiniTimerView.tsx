import { useContext, useMemo } from 'react';
import {
  AlertTriangle,
  Clock,
  Flag,
  Maximize2,
  Pause,
  Pin,
  PinOff,
  Play,
  Square,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import { Badge, Button } from '../../../shared/ui';
import {
  formatDurationSummary,
  formatTimerClock,
  type ActiveTimerStatus,
} from '../activeTimerModel';
import type { MiniTimerViewModel } from '../miniTimerModel';

function MiniStatusIcon({
  status,
  targetReached,
}: {
  status: ActiveTimerStatus;
  targetReached: boolean;
}) {
  if (status === 'overtime') {
    return <Flag size={11} aria-hidden="true" />;
  }
  if (status === 'paused') {
    return targetReached ? (
      <Flag size={11} aria-hidden="true" />
    ) : (
      <Pause size={10} aria-hidden="true" />
    );
  }
  if (status === 'running') {
    return <Play size={10} fill="currentColor" aria-hidden="true" />;
  }
  return <Clock size={11} aria-hidden="true" />;
}

export function MiniTimerView(props: {
  model: MiniTimerViewModel;
  alwaysOnTop: boolean;
  alwaysOnTopSupported: boolean;
  busyAction: 'pause' | 'resume' | 'finish' | 'pin' | null;
  errorMsg: string | null;
  onDismissError: () => void;
  onPause: () => void;
  onResume: () => void;
  onFinish: () => void;
  onReturnToMain: () => void;
  onToggleAlwaysOnTop: () => void;
}) {
  const { t } = useContext(LocaleContext);
  const {
    model,
    alwaysOnTop,
    alwaysOnTopSupported,
    busyAction,
    errorMsg,
    onDismissError,
    onPause,
    onResume,
    onFinish,
    onReturnToMain,
    onToggleAlwaysOnTop,
  } = props;
  const { view } = model;

  const durationLabels = useMemo(
    () => ({
      hourShort: t('time.hourShort'),
      minuteShort: t('time.minuteShort'),
    }),
    [t],
  );

  const badgeTone = !model.hasOpenSession
    ? 'neutral'
    : view.status === 'overtime' || (view.status === 'paused' && view.targetReached)
      ? 'warning'
      : view.status === 'running'
        ? 'info'
        : 'neutral';

  const statusText = !model.hasOpenSession
    ? t('miniTimer.idle')
    : view.status === 'overtime'
      ? t('timer.overtime')
      : view.status === 'paused' && view.targetReached
        ? `${t('timer.paused')} · ${t('timer.targetReached')}`
        : t(`timer.${view.status}`);

  const elapsedClock = formatTimerClock(view.actualSeconds);
  const secondaryLabel = !view.hasPlannedGoal
    ? t('task.noTargetShort')
    : view.targetReached
      ? t('timer.overtime')
      : t('timer.remaining');
  const secondaryClock = !view.hasPlannedGoal
    ? t('timer.openEnded')
    : view.targetReached
      ? `+${formatTimerClock(view.overtimeSeconds)}`
      : formatTimerClock(view.remainingSeconds);

  const plannedSummary = view.hasPlannedGoal
    ? formatDurationSummary(Math.round(view.plannedSeconds / 60), durationLabels)
    : t('task.noTargetShort');

  const progressPercent = Math.round(view.progressRatio * 100);
  const isBusy = busyAction !== null;

  const pinTitle = !alwaysOnTopSupported
    ? t('miniTimer.alwaysOnTopUnsupported')
    : alwaysOnTop
      ? t('miniTimer.alwaysOnTopOff')
      : t('miniTimer.alwaysOnTopOn');

  const liveAnnouncement = model.hasOpenSession
    ? t('timer.statusAnnouncement', {
        task: model.title ?? t('timer.execution'),
        status: statusText,
      })
    : t('miniTimer.noActiveSession');

  return (
    <main
      aria-label={t('miniTimer.title')}
      className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--surface-base)] text-[var(--text-primary)] select-none">
      {/* Polite state announcements only (never ticks every second) */}
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true">
        {liveAnnouncement}
      </div>

      {/* Compact top bar: session status + title + always-on-top & main window controls */}
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Badge tone={badgeTone} className="shrink-0">
            <MiniStatusIcon
              status={model.hasOpenSession ? view.status : 'ready'}
              targetReached={view.targetReached}
            />
            {statusText}
          </Badge>
          {model.hasOpenSession && model.title && (
            <h1
              title={model.title}
              className="min-w-0 truncate text-xs font-medium text-[var(--text-primary)]">
              {model.title}
            </h1>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            active={alwaysOnTop}
            aria-pressed={alwaysOnTop}
            aria-label={pinTitle}
            title={pinTitle}
            disabled={!alwaysOnTopSupported || isBusy}
            onClick={onToggleAlwaysOnTop}
            className="size-7">
            {alwaysOnTop ? (
              <Pin size={13} aria-hidden="true" />
            ) : (
              <PinOff size={13} aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>

      {errorMsg && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-1 text-[11px] text-[var(--status-warning-fg)]">
          <span className="truncate">{errorMsg}</span>
          <button
            type="button"
            onClick={onDismissError}
            aria-label={t('common.close')}
            className="shrink-0 rounded p-0.5 hover:bg-[var(--surface-hover)]">
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Main content */}
      {model.hasOpenSession ? (
        <div className="flex min-h-0 flex-1 flex-col justify-between overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col justify-center gap-2 px-3 py-2">
            {/* Elapsed + Remaining / Overtime side by side */}
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="min-w-0">
                <p className="text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  {t('timer.elapsed')}
                </p>
                <p
                  className={clsx(
                    'tabular-nums font-mono font-semibold leading-tight tracking-tight text-[var(--text-primary)]',
                    elapsedClock.length >= 7
                      ? 'text-xl min-[360px]:text-2xl'
                      : 'text-2xl min-[360px]:text-3xl',
                  )}
                  role="timer"
                  aria-live="off"
                  aria-label={`${t('timer.elapsed')} ${elapsedClock}`}>
                  {elapsedClock}
                </p>
              </div>

              <div className="min-w-0 text-right">
                <p
                  className={clsx(
                    'text-[10px] font-medium uppercase tracking-wider',
                    view.targetReached
                      ? 'text-[var(--status-warning-fg)]'
                      : 'text-[var(--text-muted)]',
                  )}>
                  {secondaryLabel}
                </p>
                <p
                  className={clsx(
                    'tabular-nums font-mono font-semibold leading-tight tracking-tight',
                    view.targetReached
                      ? 'text-[var(--status-warning-fg)]'
                      : 'text-[var(--text-secondary)]',
                    secondaryClock.length >= 7
                      ? 'text-base min-[360px]:text-lg'
                      : 'text-lg min-[360px]:text-xl',
                  )}
                  aria-label={`${secondaryLabel} ${secondaryClock}`}>
                  {secondaryClock}
                </p>
              </div>
            </div>

            {/* Distinct planned-goal progress bar */}
            {view.hasPlannedGoal && (
              <div className="space-y-1">
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--accent-track)]"
                  role="progressbar"
                  aria-label={t('timer.progressLabel')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progressPercent}>
                  <div
                    className={clsx(
                      'h-full rounded-full transition-[width] duration-150 motion-reduce:transition-none',
                      view.targetReached
                        ? 'bg-[var(--status-warning-bar)]'
                        : 'bg-[var(--accent-progress)]',
                    )}
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
                <div className="hidden items-center justify-between text-[11px] tabular-nums text-[var(--text-muted)] [@media(min-height:190px)]:flex">
                  <span>
                    {t('timer.goal')} · {plannedSummary}
                  </span>
                  <span>
                    {t('timer.hoursCompleted', {
                      hours: view.dial.completedHours,
                    })}
                  </span>
                </div>
              </div>
            )}

            {model.clockMovedBackwards && (
              <div className="flex items-center gap-1.5 rounded border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2 py-1 text-[11px] text-[var(--status-warning-fg)]">
                <AlertTriangle size={12} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{t('timer.clockWarning')}</span>
              </div>
            )}
          </div>

          {/* Action footer: Pause / Resume, Finish, Return to main window */}
          <footer className="flex shrink-0 items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-2">
            <div className="flex items-center gap-1.5">
              {model.canPause && (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={isBusy}
                  onClick={onPause}>
                  <Pause size={12} aria-hidden="true" />
                  {t('timer.pause')}
                </Button>
              )}
              {model.canResume && (
                <Button
                  variant="primary"
                  size="xs"
                  disabled={isBusy}
                  onClick={onResume}>
                  <Play size={12} fill="currentColor" aria-hidden="true" />
                  {t('timer.resume')}
                </Button>
              )}
              {model.canFinish && (
                <Button
                  variant="danger"
                  size="xs"
                  disabled={isBusy}
                  onClick={onFinish}>
                  <Square size={11} fill="currentColor" aria-hidden="true" />
                  {t('timer.finish')}
                </Button>
              )}
            </div>

            <Button
              variant="ghost"
              size="xs"
              onClick={onReturnToMain}
              aria-label={t('miniTimer.returnToMain')}>
              <Maximize2 size={12} aria-hidden="true" />
              <span className="hidden min-[300px]:inline">
                {t('miniTimer.returnToMainShort')}
              </span>
            </Button>
          </footer>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
          <p className="text-xs font-medium text-[var(--text-primary)]">
            {t('miniTimer.noActiveSession')}
          </p>
          <p className="hidden max-w-[240px] text-[11px] text-[var(--text-muted)] [@media(min-height:175px)]:block">
            {t('miniTimer.idleHint')}
          </p>
          <Button variant="primary" size="xs" onClick={onReturnToMain}>
            <Maximize2 size={12} aria-hidden="true" />
            {t('miniTimer.openMain')}
          </Button>
        </div>
      )}
    </main>
  );
}
