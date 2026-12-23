import { useContext, useState } from 'react';
import type {
  Completion,
  DayOfWeek,
  Task,
  TaskDayState,
  TimeEntry,
} from '../types';
import {
  Archive,
  Check,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
  StickyNote,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import { isExternalTask, isOneOffTask } from '../../../domain/plan/standalonePlan';
import { PlanSourceBadge } from '../../plan/components/PlanSourceBadge';
import { Badge, Button, Input, Textarea } from '../../../shared/ui';
import { formatTimeOfDay } from '../../../shared/utils/timeOfDay';

interface TaskListItemProps {
  task: Task;
  completions: Completion[];
  timeEntries: TimeEntry[];
  todayYmd: string;
  todayDow: DayOfWeek;
  nowIso: string;
  runningTaskId: string | null;
  openTimerTaskId: string | null;
  variant: 'today' | 'manage';
  memoText?: string;
  onToggleToday: (task: Task) => void;
  onSetPlanDuration?: (input: {
    taskId: string;
    date: string;
    planId?: string;
    durationMinutes: number | null;
  }) => void;
  onSkipPlan?: (input: { taskId: string; date: string }) => void;
  onRestorePlan?: (input: {
    taskId: string;
    date: string;
    planId?: string;
  }) => void;
  onArchive: (taskId: string) => void;
  onRestore?: (taskId: string) => void;
  onStartTimer: (task: Task) => void;
  onStopTimer: (task: Task) => void;
  onFinishTimer?: (task: Task) => void;
  onSaveMemo?: (input: { taskId: string; date: string; text: string }) => void;
  onEditTask?: (task: Task) => void;
  onEditOneOff?: (planId: string) => void;
  onError: (msg: string) => void;
  taskDayState?: TaskDayState;
  targetReached?: boolean;
  isExecutionFocused?: boolean;
}

export function TaskListItem(props: TaskListItemProps) {
  const { t: tr } = useContext(LocaleContext);

  const {
    task,
    todayYmd,
    runningTaskId,
    openTimerTaskId,
    variant,
    memoText,
    onToggleToday,
    onSetPlanDuration,
    onSkipPlan,
    onRestorePlan,
    onArchive,
    onRestore,
    onStartTimer,
    onStopTimer,
    onFinishTimer,
    onSaveMemo,
    onEditTask,
    onEditOneOff,
    onError,
    taskDayState,
    targetReached = false,
    isExecutionFocused,
  } = props;

  const scheduledToday = taskDayState?.scheduled ?? false;
  const doneToday = taskDayState?.completed ?? false;
  const skippedToday = taskDayState?.planStatus === 'skipped';
  const movedToday = taskDayState?.planStatus === 'moved';
  const imported = isExternalTask(task);
  const oneOff = isOneOffTask(task);
  const scheduledMinute =
    variant === 'today'
      ? taskDayState?.scheduledMinute ?? null
      : task.scheduledMinute ?? null;
  const description = (task.description ?? '').trim();
  const doneCountTotal = taskDayState?.completionCount ?? 0;
  const autoArchiveProgressLabel =
    task.completionLimit == null
      ? null
      : `${Math.min(doneCountTotal, task.completionLimit)}/${task.completionLimit}`;

  const running = runningTaskId === task.id;
  const open = openTimerTaskId === task.id;
  const paused = open && !running;

  const totalMinutesToday = taskDayState?.actualMinutes ?? 0;
  const plannedMinutes = Math.max(
    0,
    variant === 'today'
      ? taskDayState?.plannedMinutes ?? task.durationMinutes
      : task.durationMinutes,
  );
  const planHasOverride = taskDayState?.planHasOverride ?? false;
  const hasTrackedTime = totalMinutesToday > 0;
  const hasMemo = Boolean((memoText ?? '').trim());

  const progress01 =
    plannedMinutes === 0 ? 0 : Math.min(totalMinutesToday / plannedMinutes, 1);
  const progressPct = Math.round(progress01 * 100);
  const daysLabel = task.daysOfWeek.map((d) => tr(`time.day.${d}`)).join(', ');
  const categoryLabel = tr(`common.${task.category}`);

  const [planOpen, setPlanOpen] = useState(false);
  const [planDraftState, setPlanDraftState] = useState<{
    basePlannedMinutes: number;
    value: string;
  } | null>(null);
  const planDraft =
    planDraftState?.basePlannedMinutes === plannedMinutes
      ? planDraftState.value
      : String(plannedMinutes);

  const [memoOpen, setMemoOpen] = useState(false);
  const [memoDraft, setMemoDraft] = useState(memoText ?? '');

  const saveTodayPlan = () => {
    if (!onSetPlanDuration) return;
    const duration = Number(planDraft.trim());
    if (!Number.isInteger(duration) || duration < 1 || duration > 720) {
      onError(tr('task.validation.durationInvalid'));
      return;
    }
    onSetPlanDuration({
      taskId: task.id,
      date: todayYmd,
      planId: taskDayState?.planId ?? undefined,
      durationMinutes: duration,
    });
    setPlanDraftState(null);
    setPlanOpen(false);
  };

  const onToggleMemo = () => {
    setMemoOpen((prev) => {
      const next = !prev;
      if (next) {
        setMemoDraft(memoText ?? '');
        setPlanOpen(false);
      }
      return next;
    });
  };

  const onTogglePlanAdjust = () => {
    setPlanOpen((prev) => {
      const next = !prev;
      if (next) {
        setPlanDraftState(null);
        setMemoOpen(false);
      }
      return next;
    });
  };

  const saveMemo = () => {
    if (!onSaveMemo) return;
    onSaveMemo({
      taskId: task.id,
      date: todayYmd,
      text: memoDraft,
    });
  };

  const canAdjustTodayPlan =
    variant === 'today' &&
    (scheduledToday || skippedToday) &&
    Boolean(onSetPlanDuration) &&
    !imported &&
    !oneOff;

  return (
    <div
      className={clsx(
        'px-4 py-2.5 transition-colors',
        targetReached
          ? 'bg-[var(--status-warning-bg)]'
          : open
            ? 'bg-[var(--surface-subtle)]'
            : 'hover:bg-[var(--surface-subtle)]',
        variant === 'today' && !scheduledToday && !open && 'opacity-75',
        variant === 'today' && isExecutionFocused && !open && 'opacity-80 hover:opacity-100',
      )}>
      <div
        className={clsx(
          'flex flex-wrap items-center justify-between gap-x-3 gap-y-2',
          isExecutionFocused && running
            ? 'xl:flex-nowrap'
            : 'sm:flex-nowrap',
        )}>
        <div
          className={clsx(
            'min-w-0 flex-1',
            isExecutionFocused && running && 'basis-full xl:basis-auto',
          )}>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {scheduledMinute != null && (
              <span className="shrink-0 tabular-nums text-xs text-[var(--text-secondary)]">
                {formatTimeOfDay(scheduledMinute)}
              </span>
            )}
            <span
              title={task.title}
              className={clsx(
                'min-w-0 truncate text-sm font-medium',
                doneToday && variant === 'today'
                  ? 'text-[var(--text-muted)] line-through'
                  : 'text-[var(--text-primary)]',
              )}>
              {task.title}
            </span>

            <PlanSourceBadge
              source={task.source}
              unavailable={task.source?.availability === 'unavailable'}
            />

            {!task.isActive && (
              <Badge tone="neutral">{tr('common.archived')}</Badge>
            )}

            {variant === 'today' && open && (
              <Badge tone={paused ? 'neutral' : 'info'}>
                {paused ? tr('timer.paused') : tr('common.running')}
              </Badge>
            )}

            {variant === 'today' && targetReached && (
              <Badge tone="warning">{tr('timer.overtime')}</Badge>
            )}

            {variant === 'today' && skippedToday && (
              <Badge tone="warning">{tr('schedule.skipped')}</Badge>
            )}

            {variant === 'today' && movedToday && (
              <Badge tone="info">{tr('schedule.moved')}</Badge>
            )}

            {variant === 'today' && planHasOverride && !skippedToday && (
              <Badge tone="neutral">{tr('schedule.override')}</Badge>
            )}
          </div>

          {variant === 'manage' && description && (
            <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
              {description}
            </p>
          )}

          {variant === 'today' ? (
            <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--text-secondary)]">
              <span className="tabular-nums">
                {tr('task.actualTracked')}{' '}
                <strong className="font-medium text-[var(--text-primary)]">
                  {totalMinutesToday}
                  {tr('time.minuteShort')}
                </strong>{' '}
                / {plannedMinutes}
                {tr('time.minuteShort')}
              </span>

              <div className="flex items-center gap-1.5">
                <div className="h-1 w-16 overflow-hidden rounded-full bg-[var(--accent-track)] sm:w-24">
                  <div
                    className={clsx(
                      'h-full rounded-full transition-[width]',
                      targetReached
                        ? 'bg-[var(--status-warning-bar)]'
                        : 'bg-[var(--accent-progress)]',
                    )}
                    style={{ width: `${progressPct}%` }}
                    aria-hidden="true"
                  />
                </div>
                <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {progressPct}%
                </span>
              </div>

              {autoArchiveProgressLabel && (
                <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  · {autoArchiveProgressLabel}
                </span>
              )}

              {!scheduledToday && !skippedToday && (
                <span className="text-[11px] text-[var(--text-muted)]">
                  {tr('empty.notScheduledToday')}
                </span>
              )}
            </div>
          ) : (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--text-muted)] tabular-nums">
              <span>{categoryLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{daysLabel}</span>
              <span aria-hidden="true">·</span>
              <span>
                {task.durationMinutes}
                {tr('time.minuteShort')}
              </span>
              {autoArchiveProgressLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {tr('task.autoArchiveAfter')}: {autoArchiveProgressLabel}
                  </span>
                </>
              )}
              {task.occurrenceLimit != null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {tr('task.repeatCount')}: {task.occurrenceLimit}
                  </span>
                </>
              )}
            </div>
          )}

          {variant === 'today' && imported && (
            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
              {tr('plan.source.providerOwnedHint')}
            </p>
          )}

          {variant === 'today' && targetReached && (
            <p
              className="mt-1 text-xs text-[var(--status-warning-fg)]"
              role="status"
              aria-live="polite"
              aria-atomic="true">
              {tr('time.targetReached')} {tr('time.overtimeTracking')}
            </p>
          )}
        </div>

        {/* Contextual row actions */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {variant === 'today' && (
            <>
              <Button
                variant={running ? 'secondary' : open || !doneToday ? 'primary' : 'secondary'}
                size="xs"
                id={running ? 'frilday-timer-control' : undefined}
                data-timer-control="true"
                onClick={() => {
                  if (running) {
                    onStopTimer(task);
                    return;
                  }
                  if (!scheduledToday && !open) {
                    onError(tr('note.taskNotScheduledToday'));
                    return;
                  }
                  onStartTimer(task);
                }}
                aria-label={tr(
                  running
                    ? 'time.pauseTimerForTask'
                    : totalMinutesToday > 0
                      ? 'time.resumeTimerForTask'
                      : 'time.startTimerForTask',
                  { task: task.title },
                )}
                disabled={(!scheduledToday && !open) || (doneToday && !open)}>
                {running ? (
                  <>
                    <Pause size={12} aria-hidden="true" />
                    {tr('timer.pause')}
                  </>
                ) : (
                  <>
                    <Play size={12} aria-hidden="true" />
                    {open || hasTrackedTime ? tr('time.resume') : tr('time.start')}
                  </>
                )}
              </Button>

              {running && onFinishTimer && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    if (
                      !window.confirm(
                        tr('note.finishConfirm', { title: task.title }),
                      )
                    ) {
                      return;
                    }
                    onFinishTimer(task);
                  }}
                  aria-label={tr('time.finishTimerForTask', {
                    task: task.title,
                  })}>
                  <Square size={11} aria-hidden="true" />
                  {tr('time.finish')}
                </Button>
              )}

              <Button
                variant="secondary"
                size="xs"
                active={doneToday}
                onClick={() => {
                  if (!scheduledToday) {
                    onError(tr('note.taskNotScheduledToday'));
                    return;
                  }
                  onToggleToday(task);
                }}
                aria-label={tr(
                  doneToday ? 'task.markIncomplete' : 'task.markComplete',
                  { task: task.title },
                )}
                aria-pressed={doneToday}
                disabled={!scheduledToday}>
                <span
                  className={clsx(
                    'flex size-3.5 items-center justify-center rounded-sm border',
                    doneToday
                      ? 'border-[var(--action-primary-bg)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                      : 'border-[var(--border-strong)]',
                  )}
                  aria-hidden="true">
                  {doneToday && <Check size={10} strokeWidth={3} />}
                </span>
                <span className="hidden sm:inline">{tr('stats.done')}</span>
              </Button>

              <Button
                variant="ghost"
                size="xs"
                active={memoOpen}
                onClick={onToggleMemo}
                aria-expanded={memoOpen}
                aria-label={tr('task.toggleMemoForTask', { task: task.title })}
                title={tr('task.memo')}
                className="relative px-2">
                <StickyNote size={13} aria-hidden="true" />
                {hasMemo && (
                  <span
                    className="size-1.5 rounded-full bg-[var(--accent-progress)]"
                    aria-hidden="true"
                  />
                )}
              </Button>

              {canAdjustTodayPlan && (
                <Button
                  variant="ghost"
                  size="xs"
                  active={planOpen}
                  onClick={onTogglePlanAdjust}
                  aria-expanded={planOpen}
                  aria-label={`${tr('task.todayPlan')} — ${task.title}`}
                  title={tr('task.todayPlan')}
                  className="px-2">
                  <SlidersHorizontal size={13} aria-hidden="true" />
                </Button>
              )}

              {oneOff && onEditOneOff && !open && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => onEditOneOff(task.id)}
                  aria-label={`${tr('plan.oneOff.edit')} — ${task.title}`}
                  title={tr('plan.oneOff.edit')}
                  className="px-2">
                  <Pencil size={13} aria-hidden="true" />
                </Button>
              )}
            </>
          )}

          {variant === 'manage' && (
            <>
              {onEditTask && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => onEditTask(task)}>
                  <Pencil size={12} aria-hidden="true" />
                  {tr('common.edit')}
                </Button>
              )}

              {task.isActive ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => onArchive(task.id)}>
                  <Archive size={12} aria-hidden="true" />
                  {tr('task.archive')}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => onRestore?.(task.id)}>
                  <RotateCcw size={12} aria-hidden="true" />
                  {tr('task.restore')}
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Expandable Today Plan Adjustment Strip */}
      {canAdjustTodayPlan && planOpen && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-3 py-2">
          <span className="text-xs font-medium text-[var(--text-secondary)]">
            {tr('task.todayPlan')}
          </span>
          <div className="flex items-center gap-1.5">
            <Input
              type="number"
              min={1}
              max={720}
              value={planDraft}
              onChange={(event) =>
                setPlanDraftState({
                  basePlannedMinutes: plannedMinutes,
                  value: event.target.value,
                })
              }
              aria-label={tr('task.todayPlan')}
              className="h-7 w-20 text-right text-xs tabular-nums"
            />
            <span className="text-xs text-[var(--text-muted)]">
              {tr('time.minuteShort')}
            </span>
          </div>
          <Button variant="primary" size="xs" onClick={saveTodayPlan}>
            {tr('common.save')}
          </Button>
          {planHasOverride && !skippedToday && onRestorePlan && (
            <Button
              variant="secondary"
              size="xs"
              onClick={() => {
                onRestorePlan({
                  taskId: task.id,
                  date: todayYmd,
                  planId: taskDayState?.planId ?? undefined,
                });
                setPlanOpen(false);
              }}>
              {tr('task.restoreRoutinePlan')}
            </Button>
          )}
          {skippedToday && onRestorePlan && !open && (
            <Button
              variant="secondary"
              size="xs"
              onClick={() => {
                onRestorePlan({
                  taskId: task.id,
                  date: todayYmd,
                  planId: taskDayState?.planId ?? undefined,
                });
                setPlanOpen(false);
              }}>
              {tr('task.restoreRoutinePlan')}
            </Button>
          )}
          {onSkipPlan && !skippedToday && !movedToday && !open && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                onSkipPlan({ taskId: task.id, date: todayYmd });
                setPlanOpen(false);
              }}>
              {tr('task.skipToday')}
            </Button>
          )}
        </div>
      )}

      {/* Expandable Daily Memo Editor */}
      {variant === 'today' && memoOpen && (
        <div className="mt-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-2.5">
          <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
            {tr('task.memo')}
          </label>
          <Textarea
            value={memoDraft}
            onChange={(e) => setMemoDraft(e.target.value)}
            onBlur={saveMemo}
            rows={2}
            placeholder={tr('task.memoPlaceholder')}
            className="text-xs"
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setMemoOpen(false)}>
              {tr('common.close')}
            </Button>
            <Button variant="primary" size="xs" onClick={saveMemo}>
              {tr('common.save')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
