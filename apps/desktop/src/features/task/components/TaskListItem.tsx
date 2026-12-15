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
  Square,
  StickyNote,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import { isExternalTask } from '../../../domain/plan/externalPlan';
import { PlanSourceBadge } from '../../plan/components/PlanSourceBadge';

interface TaskListItemProps {
  task: Task; // (role: task item, type: Task)
  completions: Completion[]; // (role: completion logs, type: Completion[])
  timeEntries: TimeEntry[]; // (role: time tracking logs, type: TimeEntry[])
  todayYmd: string; // (role: YYYY-MM-DD, type: string)
  todayDow: DayOfWeek; // (role: day-of-week, type: DayOfWeek)

  nowIso: string; // (role: ui clock iso, type: string)
  runningTaskId: string | null; // (role: single running task id, type: string | null)
  openTimerTaskId: string | null; // (role: running or paused task id, type: string | null)

  variant: 'today' | 'manage'; // (role: UI behavior switch, type: union)
  memoText?: string; // (role: today memo text, type: string | undefined)

  onToggleToday: (task: Task) => void; // (role: toggle today's completion, type: (Task)=>void)
  onSetPlanDuration?: (input: {
    taskId: string;
    date: string;
    planId?: string;
    durationMinutes: number | null;
  }) => void;
  onSkipPlan?: (input: { taskId: string; date: string }) => void;
  onRestorePlan?: (input: { taskId: string; date: string; planId?: string }) => void;
  onArchive: (taskId: string) => void; // (role: archive task, type: (string)=>void)
  onRestore?: (taskId: string) => void; // (role: restore handler, type: ((string)=>void) | undefined)
  onStartTimer: (task: Task) => void; // (role: start timer, type: (Task)=>void)
  onStopTimer: (task: Task) => void; // (role: stop timer, type: (Task)=>void)
  onFinishTimer?: (task: Task) => void; // (role: finish timer, type: ((Task)=>void) | undefined)
  onSaveMemo?: (input: { taskId: string; date: string; text: string }) => void; // (role: save daily memo, type: ((input)=>void) | undefined)
  onUpdateTaskMeta?: (input: {
    taskId: string;
    title: string;
    description: string;
    category: Task['category'];
    durationMinutes: number;
    startYmd: string | null;
    completionLimit: number | null;
    occurrenceLimit: number | null;
    customDays: DayOfWeek[];
  }) => boolean; // (role: update routine defaults, type: ((input)=>boolean) | undefined)
  onError: (msg: string) => void; // (role: set error message, type: (string)=>void)
  taskDayState?: TaskDayState;
  targetReached?: boolean; // (role: planned target reached, type: boolean | undefined)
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
    onUpdateTaskMeta,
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

  // (role: safe description string, type: string)
  const description = (task.description ?? '').trim();

  // (role: total completion count for this task, type: number)
  const doneCountTotal = taskDayState?.completionCount ?? 0;

  // (role: auto-archive progress "done/threshold", type: string | null)
  const autoArchiveProgressLabel =
    task.completionLimit == null
      ? null
      : `(${Math.min(doneCountTotal, task.completionLimit)}/${task.completionLimit})`;

  // Store policy: only ONE open entry is active at a time.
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
  const [planDraftState, setPlanDraftState] = useState<{
    basePlannedMinutes: number;
    value: string;
  } | null>(null);
  const planDraft =
    planDraftState?.basePlannedMinutes === plannedMinutes
      ? planDraftState.value
      : String(plannedMinutes);
  const hasTrackedTime = totalMinutesToday > 0;

  // Completion and tracked time are independent. A manual completion must not
  // make the actual-time progress look like the planned time was spent.
  const progress01 =
    plannedMinutes === 0
      ? 0
      : Math.min(totalMinutesToday / plannedMinutes, 1);

  const progressPct = Math.round(progress01 * 100);
  const daysLabel = task.daysOfWeek.map((d) => tr(`time.day.${d}`)).join(', ');
  const categoryLabel = tr(`common.${task.category}`);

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
  };

  const [memoOpen, setMemoOpen] = useState(false);
  const [memoDraft, setMemoDraft] = useState(memoText ?? '');

  // (role: toggle memo editor, type: ()=>void)
  const onToggleMemo = () => {
    setMemoOpen((prev) => {
      const next = !prev;

      // "열리는 순간"에만 초기값 주입 (effect 필요 없음)
      if (next) {
        setMemoDraft(memoText ?? '');
      }

      return next;
    });
  };

  const [editOpen, setEditOpen] = useState(false);
  const [editTitle, setEditTitle] = useState(task.title);
  const [editDescription, setEditDescription] = useState(
    task.description ?? '',
  );
  const [editCategory, setEditCategory] = useState(task.category);
  const [editCustomDays, setEditCustomDays] = useState<DayOfWeek[]>([
    ...task.daysOfWeek,
  ]);
  const [editDuration, setEditDuration] = useState(
    String(task.durationMinutes),
  );
  const [editCompletionLimit, setEditCompletionLimit] = useState(
    task.completionLimit == null ? '' : String(task.completionLimit),
  );
  const [editOccurrenceLimit, setEditOccurrenceLimit] = useState(
    task.occurrenceLimit == null ? '' : String(task.occurrenceLimit),
  );
  const [editStartYmd, setEditStartYmd] = useState(task.startYmd ?? '');
  const [editError, setEditError] = useState<string | null>(null);

  // (role: open edit panel and initialize drafts, type: ()=>void)
  const openEdit = () => {
    setEditTitle(task.title);
    setEditDescription(task.description ?? '');
    setEditCategory(task.category);
    setEditCustomDays([...task.daysOfWeek]);
    setEditDuration(String(task.durationMinutes));
    setEditCompletionLimit(
      task.completionLimit == null ? '' : String(task.completionLimit),
    );
    setEditOccurrenceLimit(
      task.occurrenceLimit == null ? '' : String(task.occurrenceLimit),
    );
    setEditStartYmd(task.startYmd ?? '');
    setEditError(null);
    setEditOpen(true);
  };

  // (role: close edit panel, type: ()=>void)
  const closeEdit = () => setEditOpen(false);

  const saveMemo = () => {
    if (!onSaveMemo) return;
    onSaveMemo({
      taskId: task.id,
      date: todayYmd,
      text: memoDraft,
    });
  };

  const saveTaskMeta = () => {
    if (!onUpdateTaskMeta) return;

    const duration = Number(editDuration.trim());
    if (!Number.isInteger(duration) || duration < 1 || duration > 720) {
      setEditError(tr('task.validation.durationInvalid'));
      return;
    }

    const normalizedCompletionLimit = editCompletionLimit.trim();
    const completionLimit =
      normalizedCompletionLimit === ''
        ? null
        : Number(normalizedCompletionLimit);
    if (
      completionLimit != null &&
      (!Number.isInteger(completionLimit) || completionLimit < 1)
    ) {
      setEditError(tr('task.validation.positiveLimit'));
      return;
    }

    const normalizedOccurrenceLimit = editOccurrenceLimit.trim();
    const occurrenceLimit =
      normalizedOccurrenceLimit === '' ? null : Number(normalizedOccurrenceLimit);
    if (
      occurrenceLimit != null &&
      (!Number.isInteger(occurrenceLimit) || occurrenceLimit < 1)
    ) {
      setEditError(tr('task.validation.positiveLimit'));
      return;
    }

    const normalizedStartYmd =
      editStartYmd.trim() === '' ? null : editStartYmd.trim();
    if (editCategory === 'custom' && editCustomDays.length === 0) {
      setEditError(tr('task.validation.pickOneDay'));
      return;
    }

    const saved = onUpdateTaskMeta({
      taskId: task.id,
      title: editTitle,
      description: editDescription,
      category: editCategory,
      durationMinutes: duration,
      startYmd: normalizedStartYmd,
      completionLimit,
      occurrenceLimit,
      customDays: editCustomDays,
    });
    if (saved) closeEdit();
  };

  const toggleEditDay = (day: DayOfWeek) => {
    setEditCustomDays((days) =>
      days.includes(day) ? days.filter((item) => item !== day) : [...days, day],
    );
  };

  return (
    <div
      className={clsx(
        'rounded-2xl border p-3 transition',
        targetReached
          ? 'border-amber-400/40 bg-amber-400/10'
          : scheduledToday
          ? 'border-zinc-800 bg-zinc-950/40'
          : 'border-zinc-900 bg-zinc-950/20 opacity-80',
        variant == 'today' ? 'xl:px-5 xl:pt-5' : '',
        isExecutionFocused && running && 'border-emerald-300/30',
      )}>
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 w-full md:max-w-[64%]">
          <div className="flex flex-wrap items-center gap-2">
            <div className="truncate text-sm font-semibold text-zinc-100">
              {task.title}
            </div>

            <PlanSourceBadge
              source={task.source}
              unavailable={task.source?.availability === 'unavailable'}
            />

            {variant === 'manage' && (
              <span className="rounded-full border border-zinc-800 bg-zinc-900/40 px-2 py-0.5 text-xs text-zinc-300">
                {tr('task.recurrence')}: {categoryLabel}
              </span>
            )}

            {!task.isActive && (
              <span className="rounded-full border border-zinc-700 bg-zinc-800/40 px-2 py-0.5 text-xs text-zinc-300">
                {tr('common.archived')}
              </span>
            )}

            {variant === 'manage' && task.isActive && (
              <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-xs text-emerald-200">
                {tr('common.active')}
              </span>
            )}
          </div>

          {variant === 'today' && imported && (
            <p className="mt-2 text-xs text-sky-200/70">
              {tr('plan.source.providerOwnedHint')}
            </p>
          )}

          {description && variant === 'manage' && (
            <p className="mt-1 truncate text-xs text-zinc-400">{description}</p>
          )}

          <div className="mt-1 text-xs text-zinc-500">
            {variant === 'manage' && (
              <span>
                {tr('task.days')}: {daysLabel} ·{' '}
              </span>
            )}
            {variant === 'manage' ? (
              <>
                {tr('task.defaultDuration')}: {task.durationMinutes}
                {tr('time.minuteShort')}
              </>
            ) : (
              <>
                {tr('task.planned')}: {plannedMinutes}
                {tr('time.minuteShort')} · {tr('task.actualTracked')}:{' '}
                {totalMinutesToday}
                {tr('time.minuteShort')}
              </>
            )}
            {task.completionLimit != null && (
              <span className="ml-2 text-zinc-400">
                · {tr('task.autoArchiveAfter')}: {autoArchiveProgressLabel}
              </span>
            )}
            {variant === 'manage' && task.occurrenceLimit != null && (
              <span className="ml-2 text-zinc-400">
                · {tr('task.repeatCount')}: {task.occurrenceLimit}
              </span>
            )}
            {open && (
              <span
                className={clsx(
                  'ml-2',
                  paused ? 'text-sky-200' : 'text-emerald-200',
                )}>
                · {paused ? tr('timer.paused') : tr('common.running')}
              </span>
            )}
            {targetReached && (
              <div
                className="mt-2 rounded-lg border border-amber-300/30 bg-amber-300/10 px-2 py-1 text-xs text-amber-100"
                role="status"
                aria-live="polite"
                aria-atomic="true">
                {tr('time.targetReached')}{' '}
                {tr('time.overtimeTracking')}
              </div>
            )}
            {!scheduledToday && (
              <span className="ml-2 text-zinc-600">
                {tr('empty.notScheduledToday')}
              </span>
            )}
            <div
              className={clsx(
                'mt-2 h-2 w-full overflow-hidden rounded-full border border-zinc-800 bg-zinc-900/40',
                variant == 'manage' && 'hidden',
              )}>
              <div
                className="h-full rounded-full bg-zinc-300/30 transition-all"
                style={{ width: `${progressPct}%` }}
                aria-hidden="true"
              />
            </div>
            <div
              className={clsx(
                'mt-1 hidden text-[11px] text-zinc-600 text-end',
                variant == 'today' && 'sm:block',
              )}>
              {progressPct}%
            </div>

            {variant === 'today' &&
              (scheduledToday || skippedToday) &&
              onSetPlanDuration &&
              !imported && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950/50 p-2">
                <span className="text-xs text-zinc-400">{tr('task.todayPlan')}</span>
                <input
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
                  className="w-20 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1 text-right text-xs text-zinc-100 outline-none focus:border-emerald-300/60"
                />
                <span className="text-xs text-zinc-500">{tr('time.minuteShort')}</span>
                <button
                  type="button"
                  onClick={saveTodayPlan}
                  className="rounded-lg border border-emerald-300/30 bg-emerald-300/10 px-2 py-1 text-xs text-emerald-100 hover:bg-emerald-300/20">
                  {tr('common.save')}
                </button>
                {planHasOverride && !skippedToday && onRestorePlan && (
                  <button
                    type="button"
                    onClick={() =>
                      onRestorePlan({
                        taskId: task.id,
                        date: todayYmd,
                        planId: taskDayState?.planId ?? undefined,
                      })
                    }
                    className="rounded-lg border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800">
                    {tr('task.restoreRoutinePlan')}
                  </button>
                )}
                {skippedToday && onRestorePlan && !open && (
                  <button
                    type="button"
                    onClick={() =>
                      onRestorePlan({
                        taskId: task.id,
                        date: todayYmd,
                        planId: taskDayState?.planId ?? undefined,
                      })
                    }
                    className="rounded-lg border border-emerald-300/30 bg-emerald-300/10 px-2 py-1 text-xs text-emerald-100 hover:bg-emerald-300/20">
                    {tr('task.restoreRoutinePlan')}
                  </button>
                )}
                {onSkipPlan && !skippedToday && !movedToday && !open && (
                  <button
                    type="button"
                    onClick={() => onSkipPlan({ taskId: task.id, date: todayYmd })}
                    className="rounded-lg border border-amber-300/30 px-2 py-1 text-xs text-amber-100 hover:bg-amber-300/10">
                    {tr('task.skipToday')}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="shrink-0 flex min-h-10 flex-wrap items-center justify-end gap-2 md:justify-normal md:gap-2">
          {variant == 'today' && (
            <button
              type="button"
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
              id={running ? 'frilday-timer-control' : undefined}
              data-timer-control={variant === 'today' ? 'true' : undefined}
              aria-label={tr(
                running
                  ? 'time.pauseTimerForTask'
                  : totalMinutesToday > 0
                    ? 'time.resumeTimerForTask'
                    : 'time.startTimerForTask',
                { task: task.title },
              )}
              disabled={(!scheduledToday && !open) || (doneToday && !open)}
              className={[
                'rounded-xl border px-3 py-2 text-sm transition min-w-18 shrink-0',
                open
                  ? 'border-rose-400/30 bg-rose-400/10 text-rose-200 hover:bg-rose-400/15'
                  : doneToday
                    ? 'border-zinc-800 bg-zinc-900/40 text-zinc-200 hover:bg-zinc-900/70'
                    : 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/15',
                'disabled:cursor-not-allowed disabled:opacity-60',
              ].join(' ')}>
              {running ? (
                <span className="flex items-center gap-1">
                  <Pause size={14} />
                  {tr('timer.pause')}
                </span>
              ) : (
                <span className="flex items-center gap-1">
                  <Play size={14} />
                  {open || hasTrackedTime ? tr('time.resume') : tr('time.start')}
                </span>
              )}
            </button>
          )}

          {variant === 'today' && running && onFinishTimer && (
            <button
              type="button"
              onClick={() => {
                if (!window.confirm(tr('note.finishConfirm', { title: task.title }))) {
                  return;
                }
                onFinishTimer(task);
              }}
              aria-label={tr('time.finishTimerForTask', { task: task.title })}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-zinc-700 bg-zinc-900/60 px-3 py-2 text-sm text-zinc-200 transition hover:bg-zinc-900">
              <Square size={14} /> {tr('time.finish')}
            </button>
          )}

          {variant === 'today' && (
            <button
              type="button"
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
              disabled={!scheduledToday}
              className={[
                'inline-flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium transition',
                doneToday
                  ? 'border-zinc-700 bg-zinc-800/40 text-zinc-400'
                  : 'border-zinc-800 bg-zinc-900/40 text-zinc-200 hover:bg-zinc-900/70',
                'disabled:cursor-not-allowed disabled:opacity-60',
              ].join(' ')}>
              <span
                className={[
                  'flex items-center justify-center h-4 w-4 rounded border transition',
                  doneToday
                    ? 'border-zinc-500 bg-zinc-600'
                    : 'border-zinc-600 bg-transparent',
                ].join(' ')}
                aria-hidden="true">
                {doneToday && <Check size={12} className="text-white" />}
              </span>
              {tr('stats.done')}
            </button>
          )}

          {variant === 'today' && (
            <button
              type="button"
              onClick={onToggleMemo}
              aria-expanded={memoOpen}
              aria-label={tr('task.toggleMemoForTask', { task: task.title })}
              className="rounded-xl inline-flex items-center gap-1 border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-900/70">
              <StickyNote size={14} /> {tr('task.memo')}
            </button>
          )}

          {variant === 'manage' && (
            <>
              <button
                type="button"
                onClick={() => (editOpen ? closeEdit() : openEdit())}
                className="rounded-xl inline-flex items-center gap-1 border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-900/70">
                <Pencil size={14} /> {tr('common.edit')}
              </button>

              {task.isActive && (
                <button
                  type="button"
                  onClick={() => onArchive(task.id)}
                  className="rounded-xl inline-flex items-center gap-1 border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-900/70">
                  <Archive size={14} /> {tr('task.archive')}
                </button>
              )}

              {!task.isActive && (
                <button
                  type="button"
                  onClick={() => onRestore?.(task.id)}
                  className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-900/70">
                  {tr('task.restore')}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {variant === 'today' && memoOpen && (
        <div className="mt-3 rounded-xl border border-zinc-800 bg-zinc-950/40 p-3">
          <label className="mb-1 block text-xs font-medium text-zinc-400">
            {tr('task.memo')}
          </label>
          <textarea
            value={memoDraft}
            onChange={(e) => setMemoDraft(e.target.value)}
            onBlur={saveMemo}
            rows={3}
            placeholder={tr('task.memoPlaceholder')}
            className="w-full resize-y rounded-xl border border-zinc-800 bg-zinc-950/40 p-3 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-zinc-400"
          />
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              onClick={saveMemo}
              className="rounded-xl border border-zinc-200 bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-900 hover:bg-white">
              {tr('common.save')}
            </button>
          </div>
        </div>
      )}

      {variant === 'manage' && editOpen && (
        <div className="mt-3 space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                {tr('task.title')}
              </label>
              <input
                value={editTitle}
                onChange={(e) => {
                  setEditTitle(e.target.value);
                  setEditError(null);
                }}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-zinc-400"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                {tr('task.defaultDuration')}
              </label>
              <input
                type="number"
                min={1}
                max={720}
                step={1}
                value={editDuration}
                onChange={(e) => {
                  setEditDuration(e.target.value);
                  setEditError(null);
                }}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-zinc-400"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-400">
              {tr('task.description')}
            </label>
            <textarea
              value={editDescription}
              onChange={(e) => {
                setEditDescription(e.target.value);
                setEditError(null);
              }}
              rows={3}
              placeholder={tr('task.descriptionPlaceholder')}
              className="min-h-20 w-full resize-y rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-zinc-400"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-400">
              {tr('task.recurrence')}
            </label>
            <select
              value={editCategory}
              onChange={(e) => {
                setEditCategory(e.target.value as Task['category']);
                setEditError(null);
              }}
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-zinc-400">
              <option value="weekday">{tr('task.addScheduleWeekday')}</option>
              <option value="weekend">{tr('task.addScheduleWeekend')}</option>
              <option value="daily">{tr('task.addScheduleDaily')}</option>
              <option value="custom">{tr('task.addScheduleCustom')}</option>
            </select>
          </div>

          {editCategory === 'custom' && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-3">
              <div className="mb-2 text-xs font-medium text-zinc-400">
                {tr('task.pickDays')}
              </div>
              <div className="flex flex-wrap gap-2">
                {(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const).map(
                  (day) => {
                    const selected = editCustomDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() => {
                          toggleEditDay(day);
                          setEditError(null);
                        }}
                        aria-pressed={selected}
                        className={[
                          'rounded-full border px-3 py-1.5 text-sm transition',
                          selected
                            ? 'border-zinc-200 bg-zinc-100 text-zinc-900'
                            : 'border-zinc-800 bg-zinc-900/40 text-zinc-200 hover:bg-zinc-900/70',
                        ].join(' ')}>
                        {tr(`time.day.${day}`)}
                      </button>
                    );
                  },
                )}
              </div>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                {tr('task.startDate')}
              </label>
              <input
                type="date"
                value={editStartYmd}
                onChange={(e) => {
                  setEditStartYmd(e.target.value);
                  setEditError(null);
                }}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-zinc-400"
              />
              <p className="mt-1 text-xs text-zinc-500">
                {tr('task.startDateHint')}
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                {tr('task.autoArchiveAfter')}
              </label>
              <input
                type="number"
                min={1}
                step={1}
                value={editCompletionLimit}
                onChange={(e) => {
                  setEditCompletionLimit(e.target.value);
                  setEditError(null);
                }}
                placeholder={tr('task.unlimited')}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-zinc-400"
              />
              <p className="mt-1 text-xs text-zinc-500">
                {tr('task.autoArchiveAfterHint')}
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                {tr('task.repeatCount')}
              </label>
              <input
                type="number"
                min={1}
                step={1}
                value={editOccurrenceLimit}
                onChange={(e) => {
                  setEditOccurrenceLimit(e.target.value);
                  setEditError(null);
                }}
                placeholder={tr('task.unlimited')}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-zinc-400"
              />
              <p className="mt-1 text-xs text-zinc-500">
                {tr('task.repeatCountHint')}
              </p>
            </div>
          </div>

          {editError && (
            <p className="text-xs text-amber-200" role="alert">
              {editError}
            </p>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={saveTaskMeta}
              className="rounded-xl border border-zinc-200 bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-900 hover:bg-white">
              {tr('common.save')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
