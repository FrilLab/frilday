import { useContext, useRef, useState } from 'react';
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
  LineChart,
  Pencil,
  RotateCcw,
  SlidersHorizontal,
  StickyNote,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import { isExternalTask, isOneOffTask } from '../../../domain/plan/standalonePlan';
import { PlanSourceBadge } from '../../plan/components/PlanSourceBadge';
import { Badge, Button, Input, Textarea } from '../../../shared/ui';
import { formatDuration } from '../../../shared/utils/duration';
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
  selectedTaskId?: string | null;
  variant: 'today' | 'manage';
  memoText?: string;
  onSelectTask?: (task: Task) => void;
  onToggleToday: (task: Task) => void | Promise<boolean>;
  onSetPlanDuration?: (input: {
    taskId: string;
    date: string;
    planId?: string;
    durationMinutes: number | null;
    clearToNoTarget?: boolean;
  }) => void | Promise<boolean>;
  onSkipPlan?: (input: { taskId: string; date: string }) => void | Promise<boolean>;
  onRestorePlan?: (input: {
    taskId: string;
    date: string;
    planId?: string;
  }) => void | Promise<boolean>;
  onArchive: (taskId: string) => void;
  onRestore?: (taskId: string) => void;
  onStartTimer: (task: Task) => void;
  onStopTimer: (task: Task) => void;
  onFinishTimer?: (task: Task) => void;
  onSaveMemo?: (input: { taskId: string; date: string; text: string }) => void | Promise<boolean>;
  onEditTask?: (task: Task) => void;
  onEditOneOff?: (planId: string) => void;
  onOpenRoutineAnalytics?: (taskId: string) => void;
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
    selectedTaskId,
    variant,
    memoText,
    onSelectTask,
    onToggleToday,
    onSetPlanDuration,
    onSkipPlan,
    onRestorePlan,
    onArchive,
    onRestore,
    onSaveMemo,
    onEditTask,
    onEditOneOff,
    onOpenRoutineAnalytics,
    onError,
    taskDayState,
    targetReached = false,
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
  const isSelected = variant === 'today' && selectedTaskId === task.id;

  const totalMinutesToday = taskDayState?.actualMinutes ?? 0;
  const plannedMinutes: number | null =
    variant === 'today'
      ? taskDayState
        ? taskDayState.plannedMinutes
        : task.durationMinutes
      : task.durationMinutes;
  const planHasOverride = taskDayState?.planHasOverride ?? false;
  const hasMemo = Boolean((memoText ?? '').trim());

  const daysLabel = task.daysOfWeek.map((d) => tr(`time.day.${d}`)).join(', ');
  const categoryLabel = tr(`common.${task.category}`);

  const [planOpen, setPlanOpen] = useState(false);
  const [planDraftState, setPlanDraftState] = useState<{
    basePlannedMinutes: number | null;
    value: string;
    noTarget: boolean;
  } | null>(null);
  const planDraft =
    planDraftState?.basePlannedMinutes === plannedMinutes
      ? planDraftState.value
      : String(plannedMinutes ?? 30);
  const planNoTarget =
    planDraftState?.basePlannedMinutes === plannedMinutes
      ? planDraftState.noTarget
      : plannedMinutes == null;

  const [memoOpen, setMemoOpen] = useState(false);
  const [memoDraft, setMemoDraft] = useState(memoText ?? '');
  const memoEditor = useRef({ date: todayYmd, saved: memoText ?? '', writing: null as string | null });

  const [savingPlan, setSavingPlan] = useState(false);
  const [savingCompletion, setSavingCompletion] = useState(false);
  const applyPlan = async (change: () => void | Promise<boolean>) => {
    if (savingPlan) return;
    setSavingPlan(true);
    try {
      if (await change() === false) return;
      setPlanDraftState(null);
      setPlanOpen(false);
    } finally {
      setSavingPlan(false);
    }
  };

  const saveTodayPlan = () => {
    if (!onSetPlanDuration) return;
    const duration = planNoTarget ? null : Number(planDraft.trim());
    if (duration !== null && (!Number.isInteger(duration) || duration < 1 || duration > 720)) {
      onError(tr('task.validation.durationInvalid'));
      return;
    }
    void applyPlan(() => onSetPlanDuration({
      taskId: task.id,
      date: todayYmd,
      planId: taskDayState?.planId ?? undefined,
      durationMinutes: duration,
      clearToNoTarget: planNoTarget,
    }));
  };

  const onToggleMemo = () => {
    if (!memoOpen) {
      memoEditor.current = { date: todayYmd, saved: memoText ?? '', writing: null };
      setMemoDraft(memoText ?? '');
      setPlanOpen(false);
    }
    setMemoOpen(!memoOpen);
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

  const saveMemo = async () => {
    const editor = memoEditor.current;
    const text = memoDraft.trim();
    // Blur and the Save click can be delivered before the same write settles.
    if (!onSaveMemo || text === (editor.writing ?? editor.saved.trim())) return;
    editor.writing = text;
    try {
      const saved = await onSaveMemo({ taskId: task.id, date: editor.date, text });
      if (saved !== false) editor.saved = text;
    } finally {
      if (editor.writing === text) editor.writing = null;
    }
  };

  const canAdjustTodayPlan =
    variant === 'today' &&
    (scheduledToday || skippedToday) &&
    Boolean(onSetPlanDuration) &&
    !imported &&
    !oneOff;

  if (variant === 'today') {
    const rowStatus = targetReached
      ? { label: tr('timer.overtime'), tone: 'warning' as const }
      : running
        ? { label: tr('common.running'), tone: 'info' as const }
        : paused
          ? { label: tr('timer.paused'), tone: 'neutral' as const }
          : skippedToday
            ? { label: tr('schedule.skipped'), tone: 'warning' as const }
            : movedToday
              ? { label: tr('schedule.moved'), tone: 'info' as const }
              : doneToday
                ? { label: tr('stats.done'), tone: 'neutral' as const }
                : null;

    return (
      <div
        data-task-row={task.id}
        data-selected={isSelected ? 'true' : 'false'}
        className={clsx(
          'border-l-2 px-3.5 py-2 transition-colors motion-reduce:transition-none',
          isSelected
            ? 'border-l-[var(--text-primary)] bg-[var(--surface-active)]/60'
            : open
              ? 'border-l-[var(--accent-progress)] bg-[var(--surface-subtle)]'
              : 'border-l-transparent hover:bg-[var(--surface-subtle)]',
          !scheduledToday && !open && 'opacity-70',
        )}>
        <div className="flex items-center gap-2">
          {/* Independent completion toggle (never equated with finishing a timer) */}
          <button
            type="button"
            onClick={async () => {
              if (!scheduledToday) {
                onError(tr('note.taskNotScheduledToday'));
                return;
              }
              setSavingCompletion(true);
              try {
                await onToggleToday(task);
              } finally {
                setSavingCompletion(false);
              }
            }}
            aria-label={tr(
              doneToday ? 'task.markIncomplete' : 'task.markComplete',
              { task: task.title },
            )}
            aria-pressed={doneToday}
            disabled={!scheduledToday || savingCompletion}
            className={clsx(
              'completion-toggle group flex size-5 shrink-0 items-center justify-center rounded',
              !scheduledToday && 'opacity-40',
            )}>
            <span
              className={clsx(
                'flex size-5 items-center justify-center rounded border transition-colors motion-reduce:transition-none',
                doneToday
                  ? 'border-[var(--action-primary-bg)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                  : 'border-[var(--border-strong)] bg-transparent group-hover:border-[var(--text-primary)]',
              )}>
              {doneToday && <Check size={12} strokeWidth={2.75} aria-hidden="true" />}
            </span>
          </button>

          {/* Selectable row body: exposes execution actions through the main timer */}
          <button
            type="button"
            onClick={() => onSelectTask?.(task)}
            aria-current={isSelected ? 'true' : undefined}
            className="flex min-w-0 flex-1 flex-col items-stretch justify-center gap-0.5 rounded py-0.5 text-left sm:flex-row sm:items-center sm:justify-between sm:gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {scheduledMinute != null && (
                <span className="shrink-0 tabular-nums text-xs text-[var(--text-muted)]">
                  {formatTimeOfDay(scheduledMinute)}
                </span>
              )}
              <span
                title={task.title}
                className={clsx(
                  'min-w-0 truncate text-sm font-medium',
                  doneToday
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
                <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                  {tr('common.archived')}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums sm:shrink-0">
              {rowStatus && (
                <span
                  className={clsx(
                    'text-[11px] font-medium',
                    rowStatus.tone === 'warning'
                      ? 'text-[var(--status-warning-fg)]'
                      : rowStatus.tone === 'info'
                        ? 'text-[var(--status-info-fg)]'
                        : 'text-[var(--text-muted)]',
                  )}>
                  {rowStatus.label}
                </span>
              )}
              <span className="text-[var(--text-secondary)]">
                <strong className="font-medium text-[var(--text-primary)]">
                  {formatDuration(totalMinutesToday, tr)}
                </strong>
                {plannedMinutes != null ? (
                  <>
                    {' / '}
                    {formatDuration(plannedMinutes, tr)}
                  </>
                ) : (
                  <>
                    {' · '}
                    <span className="text-[var(--text-muted)]">
                      {tr('task.noTargetShort')}
                    </span>
                  </>
                )}
              </span>
            </div>
          </button>

          {/* Contextual secondary actions only (memo, adjust, edit one-off) */}
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon"
              active={memoOpen}
              onClick={onToggleMemo}
              aria-expanded={memoOpen}
              aria-label={tr('task.toggleMemoForTask', { task: task.title })}
              title={tr('task.memo')}
              className="relative size-7">
              <StickyNote size={13} aria-hidden="true" />
              {hasMemo && (
                <span
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-[var(--accent-progress)]"
                  aria-hidden="true"
                />
              )}
            </Button>

            {canAdjustTodayPlan && (
              <Button
                variant="ghost"
                size="icon"
                active={planOpen}
                onClick={onTogglePlanAdjust}
                aria-expanded={planOpen}
                aria-label={`${tr('task.todayPlan')} — ${task.title}`}
                title={tr('task.todayPlan')}
                className="size-7">
                <SlidersHorizontal size={13} aria-hidden="true" />
              </Button>
            )}

            {oneOff && onEditOneOff && !open && (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => onEditOneOff(task.id)}
                aria-label={`${tr('plan.oneOff.edit')} — ${task.title}`}
                title={tr('plan.oneOff.edit')}
                className="size-7">
                <Pencil size={13} aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>

        {/* Expandable Today Plan Adjustment Strip */}
        {canAdjustTodayPlan && planOpen && (
          <div inert={savingPlan} aria-busy={savingPlan} className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-3 py-2">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              {tr('task.todayPlan')}
            </span>
            <div className="flex items-center gap-1.5">
              <Input
                type="number"
                min={1}
                max={720}
                disabled={planNoTarget}
                value={planDraft}
                onChange={(event) =>
                  setPlanDraftState({
                    basePlannedMinutes: plannedMinutes,
                    value: event.target.value,
                    noTarget: false,
                  })
                }
                aria-label={tr('task.todayPlan')}
                className="h-7 w-20 text-right text-xs tabular-nums"
              />
              <span className="text-xs text-[var(--text-muted)]">
                {tr('time.minuteShort')}
              </span>
            </div>
            <label className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={planNoTarget}
                onChange={(event) =>
                  setPlanDraftState({
                    basePlannedMinutes: plannedMinutes,
                    value: planDraft,
                    noTarget: event.target.checked,
                  })
                }
              />
              <span>{tr('task.noTargetDuration')}</span>
            </label>
            <Button variant="primary" size="xs" onClick={saveTodayPlan}>
              {tr('common.save')}
            </Button>
            {(planHasOverride || skippedToday) && onRestorePlan && !open && (
              <Button
                variant="secondary"
                size="xs"
                onClick={() => applyPlan(() => onRestorePlan({
                  taskId: task.id,
                  date: todayYmd,
                  planId: taskDayState?.planId ?? undefined,
                }))}>
                {tr('task.restoreRoutinePlan')}
              </Button>
            )}
            {onSkipPlan && !skippedToday && !movedToday && !open && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => applyPlan(() => onSkipPlan({ taskId: task.id, date: todayYmd }))}>
                {tr('task.skipToday')}
              </Button>
            )}
          </div>
        )}

        {/* Expandable Daily Memo Editor */}
        {memoOpen && (
          <div className="mt-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-2.5">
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
              <Button variant="primary" size="xs" onMouseDown={(event) => event.preventDefault()} onClick={saveMemo}>
                {tr('common.save')}
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Manage variant
  return (
    <div className="px-4 py-2.5 transition-colors hover:bg-[var(--surface-subtle)]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 sm:flex-nowrap">
        <div className="min-w-0 flex-1 basis-full sm:basis-0">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {scheduledMinute != null && (
              <span className="shrink-0 tabular-nums text-xs text-[var(--text-secondary)]">
                {formatTimeOfDay(scheduledMinute)}
              </span>
            )}
            <span
              title={task.title}
              className="min-w-0 truncate text-sm font-medium text-[var(--text-primary)]">
              {task.title}
            </span>
            {!task.isActive && (
              <Badge tone="neutral">{tr('common.archived')}</Badge>
            )}
          </div>

          {description && (
            <p className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
              {description}
            </p>
          )}

          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--text-muted)] tabular-nums">
            <span>{categoryLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{daysLabel}</span>
            <span aria-hidden="true">·</span>
            <span>
              {task.durationMinutes != null
                ? formatDuration(task.durationMinutes, tr)
                : tr('task.noTargetShort')}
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
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {onOpenRoutineAnalytics && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onOpenRoutineAnalytics(task.id)}
              aria-label={tr('review.openRoutineAnalytics', {
                routine: task.title,
              })}>
              <LineChart size={12} aria-hidden="true" />
              {tr('review.analyticsAction')}
            </Button>
          )}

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
        </div>
      </div>
    </div>
  );
}
