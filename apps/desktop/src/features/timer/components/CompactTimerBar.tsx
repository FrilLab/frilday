import { useContext } from 'react';
import {
  AlertTriangle,
  Check,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import { Button } from '../../../shared/ui';
import { formatDurationSummary, formatTimerClock } from '../activeTimerModel';
import {
  timerStatusLabel,
  useTimerView,
  type TimerViewInput,
} from '../useTimerView';

export interface CompactTimerBarProps extends Omit<
  TimerViewInput,
  'displayMode'
> {
  /** Whether today's Plan is already marked complete, independent of the Session. */
  completed: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onFinish: () => void;
  onBackToPlan: () => void;
  onExpand: () => void;
  /** Present only when a finished Session's Plan can still be marked complete. */
  onMarkComplete?: () => void;
  /** Present only when another task is selected while a Session is open. */
  onReturnToSession?: () => void;
}

/** Minimized form of the Visual Timer, controlling the same Session. */
export function CompactTimerBar(props: CompactTimerBarProps) {
  const { t } = useContext(LocaleContext);
  const { view, clockMovedBackwards } = useTimerView(props);

  const isFinished = view.status === 'finished';
  const isPaused = view.status === 'paused';
  const isRunning = view.status === 'running' || view.status === 'overtime';
  const isOver = view.targetReached && (isRunning || isPaused);
  const statusText = timerStatusLabel(view.status, view.targetReached, t);
  const elapsed = formatTimerClock(view.actualSeconds);
  const goal = view.hasPlannedGoal
    ? formatDurationSummary(Math.round(view.plannedSeconds / 60), {
        hourShort: t('time.hourShort'),
        minuteShort: t('time.minuteShort'),
      })
    : t('task.noTargetShort');

  return (
    <section
      aria-label={t('timer.compactLabel')}
      data-compact-timer="true"
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-4 py-2">
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true">
        {t('timer.statusAnnouncement', {
          task: props.task.title,
          status: statusText,
        })}
      </div>

      <div className="flex min-w-0 flex-1 basis-60 items-center gap-3">
        <div className="min-w-0 flex-1">
          <p
            title={props.task.title}
            className="truncate text-sm font-medium text-[var(--text-primary)]">
            {props.task.title}
          </p>
          <p
            className={clsx(
              'flex min-w-0 items-center gap-1.5 text-xs',
              isOver
                ? 'text-[var(--status-warning-fg)]'
                : isRunning
                  ? 'text-[var(--status-info-fg)]'
                  : 'text-[var(--text-secondary)]',
            )}>
            <span
              className={clsx(
                'size-1.5 shrink-0 rounded-full',
                isOver
                  ? 'bg-[var(--status-warning-bar)]'
                  : isRunning
                    ? 'bg-[var(--accent-progress)]'
                    : 'bg-[var(--border-strong)]',
              )}
              aria-hidden="true"
            />
            <span className="truncate">
              {statusText}
              {isFinished && props.completed && ` · ${t('stats.done')}`}
            </span>
            {clockMovedBackwards && (
              <span
                role="img"
                aria-label={t('timer.clockWarning')}
                title={t('timer.clockWarning')}
                className="shrink-0 text-[var(--status-warning-fg)]">
                <AlertTriangle size={12} aria-hidden="true" />
              </span>
            )}
          </p>
        </div>

        <p className="shrink-0 whitespace-nowrap tabular-nums text-xs text-[var(--text-secondary)]">
          <span
            role="timer"
            aria-live="off"
            aria-label={`${t('timer.elapsed')} ${elapsed}`}
            className="font-mono text-base font-semibold text-[var(--text-primary)]">
            {elapsed}
          </span>
          {' / '}
          {goal}
        </p>
      </div>

      <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
        {props.onReturnToSession && (
          <Button variant="ghost" onClick={props.onReturnToSession}>
            {t('timer.returnToActive')}
          </Button>
        )}
        {view.status === 'ready' && (
          <Button
            variant="primary"
            data-timer-control="true"
            onClick={props.onStart}>
            <Play size={13} fill="currentColor" aria-hidden="true" />
            {t('timer.start')}
          </Button>
        )}
        {isRunning && (
          <Button
            variant="primary"
            data-timer-control="true"
            onClick={props.onPause}>
            <Pause size={13} aria-hidden="true" />
            {t('timer.pause')}
          </Button>
        )}
        {isPaused && (
          <Button
            variant="primary"
            data-timer-control="true"
            onClick={props.onResume}>
            <RotateCcw size={13} aria-hidden="true" />
            {t('timer.resume')}
          </Button>
        )}
        {(isRunning || isPaused) && (
          <Button onClick={props.onFinish}>
            <Check size={13} aria-hidden="true" />
            {t('timer.finish')}
          </Button>
        )}
        {props.onMarkComplete && (
          <Button onClick={props.onMarkComplete}>
            <Check size={13} aria-hidden="true" />
            {t('timer.markComplete')}
          </Button>
        )}
        {isFinished && (
          <Button variant="ghost" onClick={props.onBackToPlan}>
            {t('timer.backToPlan')}
          </Button>
        )}
        <Button
          variant="ghost"
          data-timer-view-toggle="true"
          aria-label={t('timer.expand')}
          title={t('timer.expand')}
          onClick={props.onExpand}>
          <Maximize2 size={13} aria-hidden="true" />
          <span className="hidden sm:inline">{t('timer.expand')}</span>
        </Button>
      </div>
    </section>
  );
}
