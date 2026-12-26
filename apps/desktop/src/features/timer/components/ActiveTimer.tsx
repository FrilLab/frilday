import { useContext, useMemo } from 'react';
import {
  AlertTriangle,
  Check,
  Flag,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import { Button } from '../../../shared/ui';
import {
  QUICK_GOAL_PRESETS_MINUTES,
  formatDurationSummary,
  formatTimerClock,
  type ActiveTimerDialModel,
  type TimerDisplayMode,
} from '../activeTimerModel';
import {
  timerStatusLabel,
  useTimerView,
  type TimerViewInput,
} from '../useTimerView';

const DIAL_CENTER = 140;
const DIAL_RADIUS = 100;
const DIAL_STROKE = 9;

const DIAL_TICKS = Array.from({ length: 60 }, (_, index) => {
  const angle = (index / 60) * Math.PI * 2 - Math.PI / 2;
  const isCardinal = index % 15 === 0;
  const isMajor = index % 5 === 0;
  const outerR = 122;
  const innerR = isCardinal ? 111 : isMajor ? 114 : 117;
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

const CARDINAL_NUMERALS = [
  { label: '60', angle: -Math.PI / 2 },
  { label: '15', angle: 0 },
  { label: '30', angle: Math.PI / 2 },
  { label: '45', angle: Math.PI },
].map((item) => ({
  label: item.label,
  x: DIAL_CENTER + Math.cos(item.angle) * 133,
  y: DIAL_CENTER + Math.sin(item.angle) * 133,
}));

function TimerDial(props: {
  dial: ActiveTimerDialModel;
  targetReached: boolean;
  label: string;
  sizeClassName: string;
  children?: React.ReactNode;
}) {
  const { dial, targetReached, label, sizeClassName, children } = props;
  const circumference = 2 * Math.PI * DIAL_RADIUS;

  const plannedZoneLength = circumference * dial.plannedZoneRatio;
  const withinGoalLength = circumference * dial.withinGoalRatio;
  const overtimeLength = circumference * dial.overtimeArcRatio;
  const overtimeStartDeg = -90 + dial.overtimeStartRatio * 360;

  const goalMarkerCoords = useMemo(() => {
    if (dial.goalMarkerRatio == null) return null;
    const angle = dial.goalMarkerRatio * Math.PI * 2 - Math.PI / 2;
    const innerR = DIAL_RADIUS - DIAL_STROKE / 2 - 3;
    const outerR = DIAL_RADIUS + DIAL_STROKE / 2 + 3;
    return {
      x1: DIAL_CENTER + Math.cos(angle) * innerR,
      y1: DIAL_CENTER + Math.sin(angle) * innerR,
      x2: DIAL_CENTER + Math.cos(angle) * outerR,
      y2: DIAL_CENTER + Math.sin(angle) * outerR,
    };
  }, [dial.goalMarkerRatio]);

  return (
    <div
      data-timer-dial="true"
      className={clsx(
        'relative shrink-0 [container-type:inline-size]',
        sizeClassName,
      )}
      role="img"
      aria-label={label}>
      <svg viewBox="0 0 280 280" className="size-full" aria-hidden="true">
        {/* 60-minute tick marks */}
        {DIAL_TICKS.map((tick) => (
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
            strokeWidth={tick.isCardinal ? 2 : tick.isMajor ? 1.5 : 1}
            strokeLinecap="round"
          />
        ))}

        {/* 60-minute cardinal numerals */}
        {CARDINAL_NUMERALS.map((num) => (
          <text
            key={num.label}
            x={num.x}
            y={num.y}
            textAnchor="middle"
            dominantBaseline="central"
            fill="var(--text-muted)"
            fontSize="10"
            fontWeight="500"
            style={{ fontVariantNumeric: 'tabular-nums' }}>
            {num.label}
          </text>
        ))}

        {/* Full 60-minute neutral base track */}
        <circle
          cx={DIAL_CENTER}
          cy={DIAL_CENTER}
          r={DIAL_RADIUS}
          fill="none"
          stroke="var(--accent-track)"
          strokeWidth={DIAL_STROKE}
        />

        {/* Subtle planned-goal zone on current 60-minute cycle */}
        {dial.plannedZoneRatio > 0 && (
          <circle
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={DIAL_RADIUS}
            fill="none"
            stroke="var(--timer-goal-track)"
            strokeWidth={DIAL_STROKE}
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
            r={DIAL_RADIUS - DIAL_STROKE / 2 - 6}
            fill="none"
            stroke={
              targetReached
                ? 'var(--status-warning-bar)'
                : 'var(--accent-progress)'
            }
            strokeWidth={1.75}
            opacity="0.5"
          />
        )}

        {/* Within-goal elapsed arc on the 60-minute dial */}
        {dial.withinGoalRatio > 0 && (
          <circle
            key={`within-${dial.revolutionNumber}`}
            cx={DIAL_CENTER}
            cy={DIAL_CENTER}
            r={DIAL_RADIUS}
            fill="none"
            stroke="var(--accent-progress)"
            strokeWidth={DIAL_STROKE}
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
            r={DIAL_RADIUS}
            fill="none"
            stroke="var(--status-warning-bar)"
            strokeWidth={DIAL_STROKE}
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
            strokeWidth={2.5}
            strokeLinecap="round"
          />
        )}
      </svg>

      {children && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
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
}) {
  const { mode, onChange, elapsedLabel, remainingLabel, groupLabel } = props;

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
              'rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors motion-reduce:transition-none',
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

export interface ActiveTimerProps extends TimerViewInput {
  onDisplayModeChange?: (mode: TimerDisplayMode) => void;
  /** Collapse the dial into the compact bar. */
  onMinimize?: () => void;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onFinish: () => void;
  onBackToPlan?: () => void;
  canAdjustPlannedMinutes?: boolean;
  onSelectPlannedMinutes?: (minutes: number | null) => void;
  /** Optional authoritative open session notice when inspecting another task. */
  activeSessionNotice?: {
    taskTitle: string;
    paused: boolean;
    onReturnToSession: () => void;
  } | null;
}

export function ActiveTimer(props: ActiveTimerProps) {
  const { t } = useContext(LocaleContext);
  const displayMode = props.displayMode ?? 'elapsed';
  const {
    view,
    plannedMinutes: effectivePlannedMinutes,
    clockMovedBackwards,
  } = useTimerView(props);

  const titleId = `active-timer-title-${props.task.id}`;
  const displayValue = formatTimerClock(view.displaySeconds);
  const prefixedDisplayValue = `${view.displayIsOvertime ? '+' : ''}${displayValue}`;
  const isLongClock = prefixedDisplayValue.length >= 7;

  const isFinished = view.status === 'finished';
  const isPaused = view.status === 'paused';
  const isRunning = view.status === 'running' || view.status === 'overtime';
  const isReady = view.status === 'ready';
  // A task tracked past its goal earlier today is not overrunning until resumed.
  const showOvertimeHint = view.targetReached && (isRunning || isPaused);

  const durationLabels = {
    hourShort: t('time.hourShort'),
    minuteShort: t('time.minuteShort'),
  };

  const plannedSummary = view.hasPlannedGoal
    ? formatDurationSummary(
        Math.round(view.plannedSeconds / 60),
        durationLabels,
      )
    : t('task.noTargetShort');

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

  const statusText = timerStatusLabel(view.status, view.targetReached, t);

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
    if (showOvertimeHint) {
      parts.push(t('timer.overtimeHint'));
    }
    if (clockMovedBackwards) {
      parts.push(t('timer.clockWarning'));
    }
    return parts.join(' ');
  }, [
    clockMovedBackwards,
    props.task.title,
    showOvertimeHint,
    statusText,
    t,
  ]);

  const showGoalPresets =
    isReady &&
    Boolean(props.canAdjustPlannedMinutes) &&
    Boolean(props.onSelectPlannedMinutes);

  const goalContextText = !view.hasPlannedGoal
    ? t('task.noTargetShort')
    : view.targetReached
      ? view.overtimeSeconds > 0
        ? `${t('timer.goal')} ${plannedSummary} · ${t('timer.overtimeShort', {
            time: formatTimerClock(view.overtimeSeconds),
          })}`
        : `${t('timer.goal')} ${plannedSummary} · ${t('timer.targetReached')}`
      : `${t('timer.goal')} ${plannedSummary}`;

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-1 shrink-0 flex-col items-center justify-center px-4 py-[clamp(0.75rem,2.5dvh,1.5rem)] sm:px-6">
      {/* Single stable polite status region for discrete timer state transitions */}
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true">
        {liveAnnouncement}
      </div>

      <div className="flex w-full max-w-md flex-col items-center gap-[clamp(0.625rem,2dvh,1rem)]">
        {/* Optional return banner if inspecting another task while a session is open */}
        {props.activeSessionNotice && (
          <div className="flex w-full items-center justify-between gap-2 rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-3 py-1.5 text-xs">
            <span className="min-w-0 truncate text-[var(--text-secondary)]">
              {props.activeSessionNotice.paused
                ? t('timer.paused')
                : t('timer.running')}
              :{' '}
              <strong className="font-medium text-[var(--text-primary)]">
                {props.activeSessionNotice.taskTitle}
              </strong>
            </span>
            <Button
              variant="ghost"
              size="xs"
              onClick={props.activeSessionNotice.onReturnToSession}>
              {t('timer.returnToActive')}
            </Button>
          </div>
        )}

        {/* Active activity name above the timer, centered against the minimize control */}
        <div className="grid w-full grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] items-start">
          <div className="col-start-2 flex min-w-0 flex-col items-center gap-1 text-center">
            <h2
              id={titleId}
              title={props.task.title}
              className="max-w-full truncate text-lg font-semibold tracking-tight text-[var(--text-primary)] sm:text-xl">
              {props.task.title}
            </h2>
            <div className="flex flex-wrap items-center justify-center gap-x-2 text-xs tabular-nums">
              <span
                className={clsx(
                  'inline-flex items-center gap-1.5 font-medium',
                  view.status === 'overtime' || (isPaused && view.targetReached)
                    ? 'text-[var(--status-warning-fg)]'
                    : isRunning
                      ? 'text-[var(--status-info-fg)]'
                      : 'text-[var(--text-secondary)]',
                )}>
                <span
                  className={clsx(
                    'size-1.5 rounded-full',
                    view.status === 'overtime' || (isPaused && view.targetReached)
                      ? 'bg-[var(--status-warning-bar)]'
                      : isRunning
                        ? 'bg-[var(--accent-progress)]'
                        : 'bg-[var(--border-strong)]',
                  )}
                  aria-hidden="true"
                />
                {statusText}
              </span>
              <span className="text-[var(--border-strong)]" aria-hidden="true">
                ·
              </span>
              <span className="text-[var(--text-secondary)]">
                {goalContextText}
              </span>
            </div>
          </div>
          {props.onMinimize && (
            <Button
              variant="ghost"
              size="icon"
              className="justify-self-end"
              data-timer-view-toggle="true"
              aria-label={t('timer.minimize')}
              title={t('timer.minimize')}
              onClick={props.onMinimize}>
              <Minimize2 size={14} aria-hidden="true" />
            </Button>
          )}
        </div>

        {/* Dominant 60-minute analog dial: yields height first so controls stay visible */}
        <TimerDial
          dial={view.dial}
          targetReached={view.targetReached}
          label={dialAriaLabel}
          sizeClassName="size-[clamp(160px,34dvh,268px)] min-[960px]:size-[clamp(180px,min(100dvh_-_340px,27vw),344px)]">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            {primaryLabel}
          </span>
          <span
            className={clsx(
              'mt-1 tabular-nums font-mono font-semibold leading-none tracking-tight text-[var(--text-primary)]',
              isLongClock
                ? 'text-[12cqw]'
                : 'text-[15cqw]',
            )}
            role="timer"
            aria-live="off"
            aria-label={`${primaryLabel} ${prefixedDisplayValue}`}>
            {prefixedDisplayValue}
          </span>
          <span className="mt-2 tabular-nums text-xs text-[var(--text-muted)]">
            {view.dial.completedHours > 0
              ? t('timer.hoursCompleted', { hours: view.dial.completedHours })
              : view.hasPlannedGoal && !view.targetReached
                ? t('timer.remainingShort', {
                    time: formatTimerClock(view.remainingSeconds),
                  })
                : view.targetReached && view.overtimeSeconds > 0
                  ? t('timer.overtimeShort', {
                      time: formatTimerClock(view.overtimeSeconds),
                    })
                  : t(view.targetReached ? 'timer.targetReached' : 'timer.openEnded')}
          </span>
        </TimerDial>

        {/* Controls below the timer */}
        <div className="flex flex-col items-center gap-3">
          <div className="flex flex-wrap items-center justify-center gap-2">
            {isReady && (
              <Button
                variant="primary"
                size="md"
                id="frilday-timer-control"
                data-timer-control="true"
                onClick={props.onStart}>
                <Play size={15} fill="currentColor" aria-hidden="true" />
                {t('timer.start')}
              </Button>
            )}
            {isRunning && (
              <Button
                variant="primary"
                size="md"
                id="frilday-timer-control"
                data-timer-control="true"
                onClick={props.onPause}>
                <Pause size={15} aria-hidden="true" />
                {t('timer.pause')}
              </Button>
            )}
            {isPaused && (
              <Button
                variant="primary"
                size="md"
                id="frilday-timer-control"
                data-timer-control="true"
                onClick={props.onResume}>
                <RotateCcw size={15} aria-hidden="true" />
                {t('timer.resume')}
              </Button>
            )}
            {!isFinished && !isReady && (
              <Button variant="secondary" size="md" onClick={props.onFinish}>
                <Check size={15} aria-hidden="true" />
                {t('timer.finish')}
              </Button>
            )}
            {isFinished && props.onBackToPlan && (
              <Button
                variant="secondary"
                size="md"
                onClick={props.onBackToPlan}>
                {t('timer.backToPlan')}
              </Button>
            )}
          </div>

          {(view.hasPlannedGoal || showGoalPresets) && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              {view.hasPlannedGoal && (
                <DisplayModeToggle
                  mode={displayMode}
                  onChange={(mode) => props.onDisplayModeChange?.(mode)}
                  elapsedLabel={t('timer.elapsed')}
                  remainingLabel={t('timer.remaining')}
                  groupLabel={t('timer.viewMode')}
                />
              )}

              {showGoalPresets && (
                <div
                  role="group"
                  aria-label={t('timer.goalPresets')}
                  className="flex flex-wrap items-center justify-center gap-1">
                  {QUICK_GOAL_PRESETS_MINUTES.map((minutes) => {
                    const selected = effectivePlannedMinutes === minutes;
                    return (
                      <Button
                        key={minutes}
                        variant="ghost"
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
                  <Button
                    variant="ghost"
                    size="xs"
                    active={effectivePlannedMinutes == null}
                    aria-pressed={effectivePlannedMinutes == null}
                    onClick={() => props.onSelectPlannedMinutes?.(null)}>
                    {t('task.noTargetShort')}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Concise overtime / backward-clock notices only when active */}
        {showOvertimeHint && (
          <p className="flex items-center gap-1.5 text-center text-xs text-[var(--status-warning-fg)]">
            <Flag size={13} className="shrink-0" aria-hidden="true" />
            <span>{t('timer.overtimeHint')}</span>
          </p>
        )}

        {clockMovedBackwards && (
          <p className="flex items-center gap-1.5 text-center text-xs text-[var(--status-warning-fg)]">
            <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
            <span>{t('timer.clockWarning')}</span>
          </p>
        )}
      </div>
    </section>
  );
}
