import { useContext, useEffect, useMemo, useState } from 'react';
import { Check, Flag, Pause, Play, RotateCcw } from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import type { Task, TimeEntry } from '../../../shared/types';
import { Badge, Button } from '../../../shared/ui';
import {
  getActiveTimerViewModel,
  getTrackedElapsedSeconds,
  type ActiveTimerPhase,
} from '../activeTimerModel';

function parseMillis(iso: string): number {
  const millis = new Date(iso).getTime();
  return Number.isFinite(millis) ? millis : Date.now();
}

function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
  }

  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

function useTimerClock(nowIso: string): string {
  const [nowMillis, setNowMillis] = useState(() => parseMillis(nowIso));

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setNowMillis(Date.now());
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, []);

  return new Date(nowMillis).toISOString();
}

function statusLabel(
  status: ReturnType<typeof getActiveTimerViewModel>['status'],
  targetReached: boolean,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (status === 'overtime') return t('timer.overtime');
  if (status === 'paused' && targetReached) {
    return `${t('timer.paused')} · ${t('timer.targetReached')}`;
  }
  return t(`timer.${status}`);
}

const DIAL_TICKS = Array.from({ length: 60 }, (_, index) => {
  const angle = (index / 60) * Math.PI * 2 - Math.PI / 2;
  const isMajor = index % 5 === 0;
  const outerR = 92;
  const innerR = isMajor ? 84 : 88;
  return {
    index,
    isMajor,
    x1: 100 + Math.cos(angle) * innerR,
    y1: 100 + Math.sin(angle) * innerR,
    x2: 100 + Math.cos(angle) * outerR,
    y2: 100 + Math.sin(angle) * outerR,
  };
});

function TimerDial(props: {
  progressPercent: number;
  targetReached: boolean;
  label: string;
  sizeClassName: string;
  children?: React.ReactNode;
}) {
  const { progressPercent, targetReached, label, sizeClassName, children } = props;
  const radius = 76;
  const circumference = 2 * Math.PI * radius;
  const dashOffset =
    circumference * (1 - Math.min(100, Math.max(0, progressPercent)) / 100);

  return (
    <div
      className={clsx('relative shrink-0', sizeClassName)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progressPercent}>
      <svg viewBox="0 0 200 200" className="size-full" aria-hidden="true">
        {DIAL_TICKS.map((tick) => (
          <line
            key={tick.index}
            x1={tick.x1}
            y1={tick.y1}
            x2={tick.x2}
            y2={tick.y2}
            stroke="var(--border-default)"
            strokeWidth={tick.isMajor ? 1.8 : 1}
            strokeLinecap="round"
          />
        ))}
        <circle
          cx="100"
          cy="100"
          r={radius}
          fill="none"
          stroke="var(--accent-track)"
          strokeWidth="8"
        />
        <circle
          cx="100"
          cy="100"
          r={radius}
          fill="none"
          stroke={
            targetReached
              ? 'var(--status-warning-bar)'
              : 'var(--accent-progress)'
          }
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 100 100)"
          className="transition-[stroke-dashoffset] duration-300"
        />
      </svg>
      {children && (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          {children}
        </div>
      )}
    </div>
  );
}

export interface ActiveTimerProps {
  task: Pick<Task, 'id' | 'title' | 'durationMinutes'>;
  plannedMinutes?: number;
  timeEntries: readonly TimeEntry[];
  dateYmd: string;
  nowIso: string;
  phase: ActiveTimerPhase;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onFinish: () => void;
  onBackToPlan?: () => void;
}

export function ActiveTimer(props: ActiveTimerProps) {
  const { t } = useContext(LocaleContext);
  const clockIso = useTimerClock(props.nowIso);
  const actualElapsedSeconds = useMemo(
    () =>
      getTrackedElapsedSeconds(
        props.timeEntries,
        props.task.id,
        clockIso,
        props.dateYmd,
      ),
    [props.dateYmd, props.task.id, props.timeEntries, clockIso],
  );
  const titleId = `active-timer-title-${props.task.id}`;
  const view = getActiveTimerViewModel({
    phase: props.phase,
    plannedMinutes: props.plannedMinutes ?? props.task.durationMinutes,
    actualElapsedSeconds,
  });
  const progressPercent = Math.round(view.progressRatio * 100);
  const displayValue = formatClock(view.displaySeconds);
  const isFinished = view.status === 'finished';
  const isPaused = view.status === 'paused';
  const isRunning = view.status === 'running' || view.status === 'overtime';
  const showOvertime =
    view.status === 'overtime' ||
    (view.status === 'paused' && view.targetReached);

  const primaryLabel = showOvertime
    ? t('timer.overBy')
    : view.status === 'finished'
      ? t('timer.actual')
      : view.status === 'ready'
        ? t('timer.planned')
        : t('timer.remaining');

  const badgeTone =
    view.status === 'overtime' || (isPaused && view.targetReached)
      ? 'warning'
      : isRunning
        ? 'info'
        : 'neutral';

  const statusText = statusLabel(view.status, view.targetReached, t);

  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      {view.status === 'ready' && (
        <Button variant="primary" size="md" onClick={props.onStart}>
          <Play size={14} fill="currentColor" aria-hidden="true" />
          {t('timer.start')}
        </Button>
      )}
      {isRunning && (
        <Button variant="primary" size="md" onClick={props.onPause}>
          <Pause size={14} aria-hidden="true" />
          {t('timer.pause')}
        </Button>
      )}
      {isPaused && (
        <Button variant="primary" size="md" onClick={props.onResume}>
          <RotateCcw size={14} aria-hidden="true" />
          {t('timer.resume')}
        </Button>
      )}
      {!isFinished && view.status !== 'ready' && (
        <Button variant="secondary" size="md" onClick={props.onFinish}>
          <Check size={14} aria-hidden="true" />
          {t('timer.finish')}
        </Button>
      )}
      {isFinished && props.onBackToPlan && (
        <Button variant="secondary" size="md" onClick={props.onBackToPlan}>
          {t('timer.backToPlan')}
        </Button>
      )}
    </div>
  );

  return (
    <section
      aria-labelledby={titleId}
      className="flex min-h-0 flex-1 flex-col">
      {/* Compact bar layout for narrow (<960px) or short (<600px) windows */}
      <div className="px-4 py-3 min-[960px]:[@media(min-height:600px)]:hidden">
        <div className="flex items-center gap-3.5">
          <TimerDial
            progressPercent={progressPercent}
            targetReached={view.targetReached}
            label={t('timer.progressLabel')}
            sizeClassName="size-[76px] sm:size-[88px]">
            <span className="tabular-nums text-[11px] font-semibold text-[var(--text-secondary)]">
              {progressPercent}%
            </span>
          </TimerDial>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                id={titleId}
                title={props.task.title}
                className="min-w-0 truncate text-sm font-semibold text-[var(--text-primary)]">
                {props.task.title}
              </h2>
              <Badge tone={badgeTone}>
                {isFinished ? (
                  <Check size={11} aria-hidden="true" />
                ) : (
                  <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                )}
                {statusText}
              </Badge>
            </div>

            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span
                className="tabular-nums font-mono text-2xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-3xl"
                role="timer"
                aria-live="off"
                aria-label={`${showOvertime ? '+' : ''}${displayValue}`}>
                {showOvertime ? '+' : ''}
                {displayValue}
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                {primaryLabel}
              </span>
              <span className="tabular-nums text-xs text-[var(--text-secondary)]">
                {t('timer.actual')} {formatClock(view.actualSeconds)} /{' '}
                {t('timer.planned')} {formatClock(view.plannedSeconds)}
              </span>
            </div>

            <div className="mt-2.5">{controls}</div>
          </div>
        </div>

        {view.targetReached && (
          <div
            className="mt-2.5 flex items-center gap-2 rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-xs text-[var(--status-warning-fg)]"
            role="status"
            aria-live="polite"
            aria-atomic="true">
            <Flag size={13} className="shrink-0" aria-hidden="true" />
            <span className="truncate font-medium">{t('timer.targetReached')}</span>
            <span className="hidden truncate opacity-85 sm:inline">
              — {t('timer.overtimeHint')}
            </span>
          </div>
        )}
      </div>

      {/* Focused desktop pane layout for wide (>=960px) and tall (>=600px) windows */}
      <div className="scroll-region hidden min-h-0 flex-1 flex-col justify-between overflow-y-auto px-6 py-5 min-[960px]:[@media(min-height:600px)]:flex">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              {t('timer.execution')}
            </p>
            <h2
              title={props.task.title}
              className="mt-0.5 truncate text-base font-semibold text-[var(--text-primary)]">
              {props.task.title}
            </h2>
          </div>
          <Badge tone={badgeTone} className="shrink-0">
            {isFinished ? (
              <Check size={11} aria-hidden="true" />
            ) : (
              <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
            )}
            {statusText}
          </Badge>
        </div>

        <div className="my-4 flex flex-col items-center">
          <TimerDial
            progressPercent={progressPercent}
            targetReached={view.targetReached}
            label={t('timer.progressLabel')}
            sizeClassName="size-52 xl:size-60">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              {primaryLabel}
            </span>
            <span
              className="mt-1 tabular-nums font-mono text-4xl font-semibold tracking-tight text-[var(--text-primary)] xl:text-[42px]"
              role="timer"
              aria-live="off"
              aria-label={`${showOvertime ? '+' : ''}${displayValue}`}>
              {showOvertime ? '+' : ''}
              {displayValue}
            </span>
            <span className="mt-1.5 tabular-nums text-xs text-[var(--text-muted)]">
              {t('timer.progressPercent', { percent: progressPercent })}
            </span>
          </TimerDial>

          <div className="mt-5 grid w-full max-w-xs grid-cols-2 divide-x divide-[var(--border-subtle)] rounded-md border border-[var(--border-subtle)] bg-[var(--surface-base)]">
            <div className="px-3.5 py-2.5 text-center">
              <p className="text-[11px] text-[var(--text-muted)]">
                {t('timer.planned')}
              </p>
              <p className="mt-0.5 tabular-nums font-mono text-base font-semibold text-[var(--text-primary)]">
                {formatClock(view.plannedSeconds)}
              </p>
            </div>
            <div className="px-3.5 py-2.5 text-center">
              <p className="text-[11px] text-[var(--text-muted)]">
                {t('timer.actual')}
              </p>
              <p className="mt-0.5 tabular-nums font-mono text-base font-semibold text-[var(--text-primary)]">
                {formatClock(view.actualSeconds)}
              </p>
            </div>
          </div>

          {view.targetReached && (
            <div
              className="mt-3 flex w-full max-w-xs items-start gap-2 rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning-fg)]"
              role="status"
              aria-live="polite"
              aria-atomic="true">
              <Flag size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">{t('timer.targetReached')}</p>
                <p className="mt-0.5 opacity-90">{t('timer.overtimeHint')}</p>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col items-center gap-2.5">
          {controls}
          <p className="text-center text-[11px] text-[var(--text-muted)]">
            {view.status === 'finished'
              ? t('timer.finishedHint')
              : t('timer.actualTrackedHint')}
          </p>
        </div>
      </div>
    </section>
  );
}
