import { useContext, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Flag,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import type { Task, TimeEntry } from '../../../shared/types';
import { Badge, Button } from '../../../shared/ui';
import {
  QUICK_GOAL_PRESETS_MINUTES,
  formatCompactDialElapsed,
  formatDurationSummary,
  formatTimerClock,
  getActiveTimerViewModel,
  getTrackedElapsedSeconds,
  hasClockMovedBackwards,
  type ActiveTimerDialModel,
  type ActiveTimerPhase,
  type ActiveTimerStatus,
  type TimerDisplayMode,
} from '../activeTimerModel';

const WIDE_TIMER_LAYOUT_QUERY = '(min-width: 960px) and (min-height: 600px)';

function parseMillis(iso: string): number {
  const millis = new Date(iso).getTime();
  return Number.isFinite(millis) ? millis : Date.now();
}

function useIsWideTimerLayout(): boolean {
  const [isWide, setIsWide] = useState<boolean>(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return true;
    }
    return window.matchMedia(WIDE_TIMER_LAYOUT_QUERY).matches;
  });

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }
    const mediaQuery = window.matchMedia(WIDE_TIMER_LAYOUT_QUERY);
    const update = () => setIsWide(mediaQuery.matches);
    update();
    mediaQuery.addEventListener('change', update);
    return () => mediaQuery.removeEventListener('change', update);
  }, []);

  return isWide;
}

function useTimerClock(nowIso: string, isRunning: boolean): string {
  const [tick, setTick] = useState<{ baseIso: string; millis: number }>(() => ({
    baseIso: nowIso,
    millis: parseMillis(nowIso),
  }));

  useEffect(() => {
    if (!isRunning || typeof window === 'undefined') return;

    const syncNow = () => {
      setTick({ baseIso: nowIso, millis: Date.now() });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncNow();
      }
    };

    const intervalId = window.setInterval(syncNow, 1000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', syncNow);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', syncNow);
    };
  }, [isRunning, nowIso]);

  const effectiveMillis =
    tick.baseIso === nowIso ? tick.millis : parseMillis(nowIso);
  return new Date(effectiveMillis).toISOString();
}

function statusLabel(
  status: ActiveTimerStatus,
  targetReached: boolean,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (status === 'overtime') return t('timer.overtime');
  if (status === 'paused' && targetReached) {
    return `${t('timer.paused')} · ${t('timer.targetReached')}`;
  }
  return t(`timer.${status}`);
}

function StatusIcon({
  status,
  targetReached,
}: {
  status: ActiveTimerStatus;
  targetReached: boolean;
}) {
  if (status === 'finished') {
    return <Check size={11} aria-hidden="true" />;
  }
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

const DIAL_CENTER = 120;

function createDialTicks(compact: boolean) {
  const outerR = compact ? 114 : 103;
  return Array.from({ length: 60 }, (_, index) => {
    const angle = (index / 60) * Math.PI * 2 - Math.PI / 2;
    const isCardinal = index % 15 === 0;
    const isMajor = index % 5 === 0;
    const innerR = compact
      ? isCardinal
        ? 100
        : isMajor
          ? 104
          : 108
      : isCardinal
        ? 93
        : isMajor
          ? 96
          : 99;
    return {
      index,
      isCardinal,
      isMajor,
      x1: DIAL_CENTER + Math.cos(angle) * innerR,
      y1: DIAL_CENTER + Math.sin(angle) * innerR,
      x2: DIAL_CENTER + Math.cos(angle) * outerR,
      y2: DIAL_CENTER + Math.sin(angle) * outerR,
    };
  });
}

const WIDE_DIAL_TICKS = createDialTicks(false);
const COMPACT_DIAL_TICKS = createDialTicks(true);

const CARDINAL_NUMERALS = [
  { label: '60', angle: -Math.PI / 2 },
  { label: '15', angle: 0 },
  { label: '30', angle: Math.PI / 2 },
  { label: '45', angle: Math.PI },
].map((item) => ({
  label: item.label,
  x: DIAL_CENTER + Math.cos(item.angle) * 113,
  y: DIAL_CENTER + Math.sin(item.angle) * 113,
}));

function TimerDial(props: {
  dial: ActiveTimerDialModel;
  targetReached: boolean;
  label: string;
  sizeClassName: string;
  compact?: boolean;
  children?: React.ReactNode;
}) {
  const {
    dial,
    targetReached,
    label,
    sizeClassName,
    compact = false,
    children,
  } = props;
  const ticks = compact ? COMPACT_DIAL_TICKS : WIDE_DIAL_TICKS;
  const radius = compact ? 84 : 81;
  const strokeWidth = compact ? 12 : 9;
  const circumference = 2 * Math.PI * radius;

  const plannedZoneLength = circumference * dial.plannedZoneRatio;
  const withinGoalLength = circumference * dial.withinGoalRatio;
  const overtimeLength = circumference * dial.overtimeArcRatio;
  const overtimeStartDeg = -90 + dial.overtimeStartRatio * 360;

  const goalMarkerCoords = useMemo(() => {
    if (dial.goalMarkerRatio == null) return null;
    const angle = dial.goalMarkerRatio * Math.PI * 2 - Math.PI / 2;
    const innerR = radius - strokeWidth / 2 - (compact ? 2.5 : 2.5);
    const outerR = radius + strokeWidth / 2 + (compact ? 2.5 : 2.5);
    return {
      x1: DIAL_CENTER + Math.cos(angle) * innerR,
      y1: DIAL_CENTER + Math.sin(angle) * innerR,
      x2: DIAL_CENTER + Math.cos(angle) * outerR,
      y2: DIAL_CENTER + Math.sin(angle) * outerR,
    };
  }, [compact, dial.goalMarkerRatio, radius, strokeWidth]);

  return (
    <div
      className={clsx('relative shrink-0', sizeClassName)}
      role="img"
      aria-label={label}>
      <svg viewBox="0 0 240 240" className="size-full" aria-hidden="true">
        {/* 60-minute tick marks */}
        {ticks.map((tick) => (
          <line
            key={tick.index}
            x1={tick.x1}
            y1={tick.y1}
            x2={tick.x2}
            y2={tick.y2}
            stroke={
              tick.isCardinal
                ? 'var(--text-muted)'
                : tick.isMajor
                  ? 'var(--timer-tick-major)'
                  : 'var(--timer-tick-minor)'
            }
            strokeWidth={
              tick.isCardinal
                ? compact
                  ? 2.4
                  : 2
                : tick.isMajor
                  ? compact
                    ? 1.8
                    : 1.5
                  : compact
                    ? 1.2
                    : 1
            }
            strokeLinecap="round"
          />
        ))}

        {/* Subtle 60-minute cardinal numerals on wide dial */}
        {!compact &&
          CARDINAL_NUMERALS.map((num) => (
            <text
              key={num.label}
              x={num.x}
              y={num.y}
              textAnchor="middle"
              dominantBaseline="central"
              fill="var(--text-muted)"
              fontSize="9.5"
              fontWeight="500"
              style={{ fontVariantNumeric: 'tabular-nums' }}>
              {num.label}
            </text>
          ))}

        {/* Full 60-minute neutral base track */}
        <circle
          cx={DIAL_CENTER}
          cy={DIAL_CENTER}
          r={radius}
          fill="none"
          stroke="var(--accent-track)"
          strokeWidth={strokeWidth}
        />

        {/* Subtle planned-goal zone on current 60-minute cycle */}
        {dial.plannedZoneRatio > 0 && (
          <circle
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={radius}
            fill="none"
            stroke="var(--timer-goal-track)"
            strokeWidth={strokeWidth}
            strokeDasharray={`${plannedZoneLength} ${circumference}`}
            strokeLinecap="butt"
            transform={`rotate(-90 ${DIAL_CENTER} ${DIAL_CENTER})`}
          />
        )}

        {/* Inner hairline ring indicating prior completed 60-minute revolutions */}
        {dial.hasCompletedPriorHours && (
          <circle
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={radius - strokeWidth / 2 - (compact ? 6 : 5.5)}
            fill="none"
            stroke={
              targetReached
                ? 'var(--status-warning-bar)'
                : 'var(--accent-progress)'
            }
            strokeWidth={compact ? 2.2 : 1.75}
            opacity="0.45"
          />
        )}

        {/* Within-goal elapsed arc on the 60-minute dial */}
        {dial.withinGoalRatio > 0 && (
          <circle
            key={`within-${dial.revolutionNumber}`}
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={radius}
            fill="none"
            stroke="var(--accent-progress)"
            strokeWidth={strokeWidth}
            strokeDasharray={`${withinGoalLength} ${circumference}`}
            strokeLinecap="butt"
            transform={`rotate(-90 ${DIAL_CENTER} ${DIAL_CENTER})`}
            className="transition-[stroke-dasharray] duration-150 motion-reduce:transition-none"
          />
        )}

        {/* Overtime elapsed arc on the 60-minute dial */}
        {dial.overtimeArcRatio > 0 && (
          <circle
            key={`overtime-${dial.revolutionNumber}`}
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={radius}
            fill="none"
            stroke="var(--status-warning-bar)"
            strokeWidth={strokeWidth}
            strokeDasharray={`${overtimeLength} ${circumference}`}
            strokeLinecap="butt"
            transform={`rotate(${overtimeStartDeg} ${DIAL_CENTER} ${DIAL_CENTER})`}
            className="transition-[stroke-dasharray] duration-150 motion-reduce:transition-none"
          />
        )}

        {/* Planned goal marker tick when the goal lands inside this 60-minute revolution */}
        {goalMarkerCoords && (
          <line
            x1={goalMarkerCoords.x1}
            y1={goalMarkerCoords.y1}
            x2={goalMarkerCoords.x2}
            y2={goalMarkerCoords.y2}
            stroke={
              targetReached
                ? 'var(--status-warning-fg)'
                : 'var(--text-primary)'
            }
            strokeWidth={compact ? 3 : 2.5}
            strokeLinecap="round"
          />
        )}
      </svg>

      {children && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          {children}
        </div>
      )}
    </div>
  );
}

function DisplayModeToggle(props: {
  mode: TimerDisplayMode;
  onChange: (mode: TimerDisplayMode) => void;
  elapsedLabel: string;
  remainingLabel: string;
  groupLabel: string;
  compact?: boolean;
}) {
  const {
    mode,
    onChange,
    elapsedLabel,
    remainingLabel,
    groupLabel,
    compact = false,
  } = props;

  return (
    <div
      role="group"
      aria-label={groupLabel}
      className="inline-flex shrink-0 items-center rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-0.5">
      {(['elapsed', 'remaining'] as const).map((option) => {
        const active = mode === option;
        return (
          <button
            key={option}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option)}
            className={clsx(
              'rounded font-medium whitespace-nowrap transition-colors motion-reduce:transition-none',
              compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs',
              active
                ? 'border border-[var(--border-default)] bg-[var(--surface-base)] text-[var(--text-primary)]'
                : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}>
            {option === 'elapsed' ? elapsedLabel : remainingLabel}
          </button>
        );
      })}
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
  canAdjustPlannedMinutes?: boolean;
  onSelectPlannedMinutes?: (minutes: number) => void;
}

export function ActiveTimer(props: ActiveTimerProps) {
  const { t } = useContext(LocaleContext);
  const isWideLayout = useIsWideTimerLayout();
  const [displayMode, setDisplayMode] = useState<TimerDisplayMode>('elapsed');
  const isRunningPhase = props.phase === 'running';
  const clockIso = useTimerClock(props.nowIso, isRunningPhase);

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

  const clockMovedBackwards = useMemo(
    () =>
      isRunningPhase &&
      hasClockMovedBackwards(props.timeEntries, props.task.id, clockIso),
    [clockIso, isRunningPhase, props.task.id, props.timeEntries],
  );

  const effectivePlannedMinutes =
    props.plannedMinutes ?? props.task.durationMinutes;

  const view = getActiveTimerViewModel({
    phase: props.phase,
    plannedMinutes: effectivePlannedMinutes,
    actualElapsedSeconds,
    displayMode,
  });

  const titleId = `active-timer-title-${props.task.id}`;
  const progressPercent = Math.round(view.progressRatio * 100);
  const displayValue = formatTimerClock(view.displaySeconds);
  const prefixedDisplayValue = `${view.displayIsOvertime ? '+' : ''}${displayValue}`;
  const isLongClock = prefixedDisplayValue.length >= 7;

  const isFinished = view.status === 'finished';
  const isPaused = view.status === 'paused';
  const isRunning = view.status === 'running' || view.status === 'overtime';
  const isReady = view.status === 'ready';

  const durationLabels = {
    hourShort: t('time.hourShort'),
    minuteShort: t('time.minuteShort'),
  };

  const plannedSummary = view.hasPlannedGoal
    ? formatDurationSummary(
        Math.round(view.plannedSeconds / 60),
        durationLabels,
      )
    : t('timer.unplanned');

  const compactDialText = formatCompactDialElapsed(
    view.actualSeconds,
    durationLabels,
  );

  const primaryLabel =
    view.displayMode === 'elapsed'
      ? isFinished
        ? t('timer.actual')
        : t('timer.elapsed')
      : !view.hasPlannedGoal
        ? t('timer.elapsed')
        : isFinished
          ? t('timer.actual')
          : view.displayIsOvertime
            ? t('timer.overBy')
            : t('timer.remaining');

  const badgeTone =
    view.status === 'overtime' || (isPaused && view.targetReached)
      ? 'warning'
      : isRunning
        ? 'info'
        : 'neutral';

  const statusText = statusLabel(view.status, view.targetReached, t);

  const dialAriaLabel = t('timer.dialAriaLabel', {
    elapsed: formatTimerClock(view.actualSeconds),
    hours: view.dial.completedHours,
  });

  // Discrete screen reader announcements only (never per-second ticks).
  const liveAnnouncement = useMemo(() => {
    const parts = [
      t('timer.statusAnnouncement', {
        task: props.task.title,
        status: statusText,
      }),
    ];
    if (view.targetReached && !isFinished) {
      parts.push(t('timer.overtimeHint'));
    }
    if (clockMovedBackwards) {
      parts.push(t('timer.clockWarning'));
    }
    return parts.join(' ');
  }, [
    clockMovedBackwards,
    isFinished,
    props.task.title,
    statusText,
    t,
    view.targetReached,
  ]);

  const showGoalPresets =
    isReady &&
    Boolean(props.canAdjustPlannedMinutes) &&
    Boolean(props.onSelectPlannedMinutes);

  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      {isReady && (
        <Button
          variant="primary"
          size={isWideLayout ? 'md' : 'sm'}
          data-timer-control="true"
          onClick={props.onStart}>
          <Play size={14} fill="currentColor" aria-hidden="true" />
          {t('timer.start')}
        </Button>
      )}
      {isRunning && (
        <Button
          variant="primary"
          size={isWideLayout ? 'md' : 'sm'}
          data-timer-control="true"
          onClick={props.onPause}>
          <Pause size={14} aria-hidden="true" />
          {t('timer.pause')}
        </Button>
      )}
      {isPaused && (
        <Button
          variant="primary"
          size={isWideLayout ? 'md' : 'sm'}
          data-timer-control="true"
          onClick={props.onResume}>
          <RotateCcw size={14} aria-hidden="true" />
          {t('timer.resume')}
        </Button>
      )}
      {!isFinished && !isReady && (
        <Button
          variant="secondary"
          size={isWideLayout ? 'md' : 'sm'}
          onClick={props.onFinish}>
          <Check size={14} aria-hidden="true" />
          {t('timer.finish')}
        </Button>
      )}
      {(isFinished || isReady) && props.onBackToPlan && (
        <Button
          variant={isReady ? 'ghost' : 'secondary'}
          size={isWideLayout ? 'md' : 'sm'}
          onClick={props.onBackToPlan}>
          {t('timer.backToPlan')}
        </Button>
      )}
    </div>
  );

  const goalPresetButtons = showGoalPresets && (
    <div
      role="group"
      aria-label={t('timer.goalPresets')}
      className="flex flex-wrap items-center gap-1.5">
      {QUICK_GOAL_PRESETS_MINUTES.map((minutes) => {
        const selected = effectivePlannedMinutes === minutes;
        return (
          <Button
            key={minutes}
            variant="secondary"
            size="xs"
            active={selected}
            aria-pressed={selected}
            onClick={() => props.onSelectPlannedMinutes?.(minutes)}
            className="tabular-nums">
            {minutes}
            {t('time.minuteShort')}
          </Button>
        );
      })}
    </div>
  );

  const goalStatusSummary = !view.hasPlannedGoal
    ? t('timer.unplanned')
    : view.targetReached
      ? view.overtimeSeconds > 0
        ? t('timer.overtimeShort', {
            time: formatTimerClock(view.overtimeSeconds),
          })
        : t('timer.targetReached')
      : `${progressPercent}% · ${t('timer.remainingShort', {
          time: formatTimerClock(view.remainingSeconds),
        })}`;

  return (
    <section aria-labelledby={titleId} className="flex min-h-0 flex-1 flex-col">
      {/* Single stable polite status region for discrete timer state transitions */}
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true">
        {liveAnnouncement}
      </div>

      {!isWideLayout ? (
        /* Compact bar layout for narrow (<960px) or short (<600px) windows */
        <div className="px-4 py-2.5 [@media(max-height:520px)]:py-2">
          <div className="flex items-center gap-3">
            <TimerDial
              dial={view.dial}
              targetReached={view.targetReached}
              label={dialAriaLabel}
              compact
              sizeClassName="size-[76px] sm:size-[84px] [@media(max-height:520px)]:size-[68px]">
              <span
                className={clsx(
                  'tabular-nums font-semibold leading-none text-[var(--text-primary)]',
                  compactDialText.length >= 5 ? 'text-[10px]' : 'text-[11px]',
                )}>
                {compactDialText}
              </span>
            </TimerDial>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <h2
                    id={titleId}
                    title={props.task.title}
                    className="min-w-0 truncate text-sm font-semibold text-[var(--text-primary)]">
                    {props.task.title}
                  </h2>
                  <Badge tone={badgeTone} className="shrink-0">
                    <StatusIcon
                      status={view.status}
                      targetReached={view.targetReached}
                    />
                    {statusText}
                  </Badge>
                </div>

                <DisplayModeToggle
                  mode={displayMode}
                  onChange={setDisplayMode}
                  elapsedLabel={t('timer.elapsed')}
                  remainingLabel={t('timer.remaining')}
                  groupLabel={t('timer.viewMode')}
                  compact
                />
              </div>

              <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span
                  className={clsx(
                    'tabular-nums font-mono font-semibold tracking-tight text-[var(--text-primary)]',
                    isLongClock
                      ? 'text-xl sm:text-2xl'
                      : 'text-2xl sm:text-[28px]',
                  )}
                  role="timer"
                  aria-live="off"
                  aria-label={`${primaryLabel} ${prefixedDisplayValue}`}>
                  {prefixedDisplayValue}
                </span>
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  {primaryLabel}
                </span>
                <span className="rounded border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-1.5 py-0.5 tabular-nums text-[10px] font-medium text-[var(--text-secondary)]">
                  {t('timer.hoursCompleted', {
                    hours: view.dial.completedHours,
                  })}{' '}
                  · {t('timer.dialScale')}
                </span>
              </div>

              {/* Distinct actual-goal progress row separate from the 60m dial */}
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                <span className="tabular-nums font-medium text-[var(--text-secondary)]">
                  {t('timer.goal')} {plannedSummary}
                </span>
                {view.hasPlannedGoal && (
                  <div
                    className="h-1.5 w-20 overflow-hidden rounded-full bg-[var(--accent-track)] sm:w-28"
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
                )}
                <span
                  className={clsx(
                    'tabular-nums text-[11px]',
                    view.targetReached
                      ? 'font-medium text-[var(--status-warning-fg)]'
                      : 'text-[var(--text-muted)]',
                  )}>
                  {goalStatusSummary}
                </span>
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                {controls}
                {goalPresetButtons}
              </div>
            </div>
          </div>

          {view.targetReached && (
            <div className="mt-2 flex items-center gap-2 rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-1 text-xs text-[var(--status-warning-fg)]">
              <Flag size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate font-medium">
                {t('timer.targetReached')}
              </span>
              <span className="hidden truncate opacity-85 sm:inline">
                — {t('timer.overtimeHint')}
              </span>
            </div>
          )}

          {clockMovedBackwards && (
            <div className="mt-2 flex items-center gap-2 rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-1 text-xs text-[var(--status-warning-fg)]">
              <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{t('timer.clockWarning')}</span>
            </div>
          )}
        </div>
      ) : (
        /* Focused desktop pane layout for wide (>=960px) and tall (>=600px) windows */
        <div className="scroll-region flex min-h-0 flex-1 flex-col justify-between gap-3 overflow-y-auto px-5 py-3.5 [@media(min-height:740px)]:gap-4 [@media(min-height:740px)]:px-6 [@media(min-height:740px)]:py-5">
          {/* Header: task title + explicit state badge */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                {t('timer.execution')}
              </p>
              <h2
                id={titleId}
                title={props.task.title}
                className="mt-0.5 truncate text-base font-semibold text-[var(--text-primary)]">
                {props.task.title}
              </h2>
            </div>
            <Badge tone={badgeTone} className="shrink-0">
              <StatusIcon
                status={view.status}
                targetReached={view.targetReached}
              />
              {statusText}
            </Badge>
          </div>

          {/* Center: mode toggle + 60-minute dial + distinct goal comparison */}
          <div className="flex flex-col items-center gap-3 [@media(min-height:740px)]:gap-4">
            <DisplayModeToggle
              mode={displayMode}
              onChange={setDisplayMode}
              elapsedLabel={t('timer.elapsed')}
              remainingLabel={t('timer.remaining')}
              groupLabel={t('timer.viewMode')}
            />

            <TimerDial
              dial={view.dial}
              targetReached={view.targetReached}
              label={dialAriaLabel}
              sizeClassName="size-[180px] [@media(min-height:720px)]:size-[216px] [@media(min-height:840px)]:size-[248px]">
              <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)] [@media(min-height:720px)]:text-[11px]">
                {primaryLabel}
              </span>
              <span
                className={clsx(
                  'mt-0.5 tabular-nums font-mono font-semibold tracking-tight text-[var(--text-primary)]',
                  isLongClock
                    ? 'text-[22px] [@media(min-height:720px)]:text-[26px] [@media(min-height:840px)]:text-[30px]'
                    : 'text-[28px] [@media(min-height:720px)]:text-[34px] [@media(min-height:840px)]:text-[40px]',
                )}
                role="timer"
                aria-live="off"
                aria-label={`${primaryLabel} ${prefixedDisplayValue}`}>
                {prefixedDisplayValue}
              </span>
              <span
                className={clsx(
                  'mt-1.5 inline-flex items-center rounded px-1.5 py-0.5 tabular-nums text-[10px] font-medium [@media(min-height:720px)]:text-[11px]',
                  view.dial.completedHours > 0
                    ? 'border border-[var(--border-default)] bg-[var(--surface-base)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)]',
                )}>
                {t('timer.hoursCompleted', {
                  hours: view.dial.completedHours,
                })}
              </span>
            </TimerDial>

            <p className="-mt-1.5 text-[11px] tabular-nums text-[var(--text-muted)] [@media(min-height:740px)]:-mt-2">
              {t('timer.dialScale')}
            </p>

            {/* Distinct Goal Progress & Planned-vs-Actual panel (never conflated with 60m dial) */}
            <div className="w-full max-w-xs rounded-md border border-[var(--border-subtle)] bg-[var(--surface-base)]">
              <div className="px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-[var(--text-primary)]">
                    {t('timer.goal')} · {plannedSummary}
                  </span>
                  <span
                    className={clsx(
                      'inline-flex items-center gap-1 tabular-nums text-[11px] font-medium',
                      view.targetReached
                        ? 'text-[var(--status-warning-fg)]'
                        : 'text-[var(--text-secondary)]',
                    )}>
                    {view.targetReached && (
                      <Flag size={11} aria-hidden="true" />
                    )}
                    {goalStatusSummary}
                  </span>
                </div>

                {view.hasPlannedGoal ? (
                  <div
                    className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--accent-track)]"
                    role="progressbar"
                    aria-label={t('timer.progressLabel')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progressPercent}
                    aria-valuetext={goalStatusSummary}>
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
                ) : (
                  <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                    {t('timer.unplannedHint')}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 divide-x divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                <div className="px-3.5 py-2 text-center">
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {t('timer.actual')}
                  </p>
                  <p className="mt-0.5 tabular-nums font-mono text-sm font-semibold text-[var(--text-primary)] [@media(min-height:740px)]:text-base">
                    {formatTimerClock(view.actualSeconds)}
                  </p>
                </div>
                <div className="px-3.5 py-2 text-center">
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {t('timer.planned')}
                  </p>
                  <p className="mt-0.5 tabular-nums font-mono text-sm font-semibold text-[var(--text-primary)] [@media(min-height:740px)]:text-base">
                    {view.hasPlannedGoal
                      ? formatTimerClock(view.plannedSeconds)
                      : '—'}
                  </p>
                </div>
              </div>
            </div>

            {showGoalPresets && (
              <div className="flex flex-col items-center gap-1.5">
                <span className="text-[11px] text-[var(--text-muted)]">
                  {t('timer.goalPresets')}
                </span>
                {goalPresetButtons}
              </div>
            )}

            {view.targetReached && (
              <div className="flex w-full max-w-xs items-start gap-2 rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning-fg)]">
                <Flag
                  size={14}
                  className="mt-0.5 shrink-0"
                  aria-hidden="true"
                />
                <div>
                  <p className="font-semibold">{t('timer.targetReached')}</p>
                  <p className="mt-0.5 opacity-90">{t('timer.overtimeHint')}</p>
                </div>
              </div>
            )}

            {clockMovedBackwards && (
              <div className="flex w-full max-w-xs items-start gap-2 rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning-fg)]">
                <AlertTriangle
                  size={14}
                  className="mt-0.5 shrink-0"
                  aria-hidden="true"
                />
                <p>{t('timer.clockWarning')}</p>
              </div>
            )}
          </div>

          {/* Footer: durable session lifecycle controls */}
          <div className="flex flex-col items-center gap-2">
            {controls}
            <p className="text-center text-[11px] text-[var(--text-muted)]">
              {isFinished
                ? t('timer.finishedHint')
                : t('timer.actualTrackedHint')}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
