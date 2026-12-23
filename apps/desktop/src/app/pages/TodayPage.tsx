import { useContext, useMemo, useState } from 'react';
import { Clock, Keyboard, PictureInPicture2, Plus } from 'lucide-react';
import clsx from 'clsx';
import { TaskList } from '../../features/task/components/TaskList';
import { isExternalTask } from '../../domain/plan/standalonePlan';
import type {
  Task,
  Completion,
  DayOfWeek,
  TaskDayState,
  TimeEntry,
} from '../../shared/types';
import type {
  CoreStatistics,
  CoreTimeTotals,
} from '../../infrastructure/tauri/core';
import { LocaleContext } from '../../i18n/context';
import { ActiveTimer } from '../../features/timer/components/ActiveTimer';
import type { ActiveTimerPhase } from '../../features/timer/activeTimerModel';
import {
  detectShortcutPlatform,
  formatShortcutLabel,
  getBuiltInShortcuts,
} from '../../features/quickActions/shortcuts';
import { Button, Dialog } from '../../shared/ui';
import { ReadingSection } from '../../features/reading/components/ReadingSection';
import { JournalSection } from '../../features/journal/components/JournalSection';
import { ReminderSection } from '../../features/reminder/components/ReminderSection';

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function formatMinutes(
  m: number,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const mm = Math.max(0, Math.floor(m || 0));
  const h = Math.floor(mm / 60);
  const r = mm % 60;
  if (h <= 0) return `${r}${t('time.minuteShort')}`;
  if (r === 0) return `${h}${t('time.hourShort')}`;
  return `${h}${t('time.hourShort')} ${r}${t('time.minuteShort')}`;
}

export function TodayPage(props: {
  todayYmd: string;
  todayDow: DayOfWeek;
  todayTasks: Task[];
  todayStats: CoreStatistics['today'];
  todayTimeTotals: CoreTimeTotals;
  taskDayStates: ReadonlyMap<string, TaskDayState>;
  completions: Completion[];
  timeEntries: TimeEntry[];
  nowIso: string;
  runningTaskId: string | null;
  openTimerTaskId: string | null;
  activeTimerTask: Task | null;
  activeTimerPlannedMinutes: number;
  activeTimerPhase: ActiveTimerPhase;
  getMemoText: (taskId: string, date: string) => string;
  onSaveMemo: (input: { taskId: string; date: string; text: string }) => void;
  onToggleToday: (task: Task) => void;
  onSetPlanDuration: (input: {
    taskId: string;
    date: string;
    planId?: string;
    durationMinutes: number | null;
  }) => void;
  onAddPlan: () => void;
  onEditOneOff: (planId: string) => void;
  onSkipPlan: (input: { taskId: string; date: string }) => void;
  onRestorePlan: (input: { taskId: string; date: string }) => void;
  onArchive: (taskId: string) => void;
  onStartTimer: (task: Task) => void;
  onStopTimer: (task: Task) => void;
  onFinishTimer: (task: Task) => void;
  targetReachedTaskIds: ReadonlySet<string>;
  onPauseTimer: (task: Task) => void;
  onResumeTimer: (task: Task) => void;
  onBackToPlan: () => void;
  onOpenMiniTimer?: () => void;
  onError: (msg: string) => void;
}) {
  const { t } = useContext(LocaleContext);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [readyTaskId, setReadyTaskId] = useState<string | null>(null);
  const shortcutReference = useMemo(() => {
    const platform = detectShortcutPlatform();
    return getBuiltInShortcuts(platform).map((shortcut) => ({
      id: shortcut.id,
      labelKey: shortcut.labelKey,
      keys: formatShortcutLabel(shortcut, platform),
    }));
  }, []);

  const {
    todayYmd,
    todayDow,
    todayTasks,
    todayStats,
    todayTimeTotals,
    taskDayStates,
    completions,
    timeEntries,
    nowIso,
    runningTaskId,
    openTimerTaskId,
    activeTimerTask,
    activeTimerPlannedMinutes,
    activeTimerPhase,
    getMemoText,
    onSaveMemo,
    onToggleToday,
    onSetPlanDuration,
    onAddPlan,
    onEditOneOff,
    onSkipPlan,
    onRestorePlan,
    onArchive,
    onStartTimer,
    onStopTimer,
    onFinishTimer,
    targetReachedTaskIds,
    onPauseTimer,
    onResumeTimer,
    onBackToPlan,
    onOpenMiniTimer,
    onError,
  } = props;

  const plannedMinutesToday = todayTimeTotals.plannedMinutes;
  const spentMinutesToday = todayTimeTotals.actualMinutes;
  const timeProgressPct =
    plannedMinutesToday <= 0
      ? 0
      : clamp((spentMinutesToday / plannedMinutesToday) * 100, 0, 100);

  const nextExecutableTask =
    todayTasks.find((task) => {
      const state = taskDayStates.get(task.id);
      return Boolean(state?.scheduled && !state.completed);
    }) ?? null;

  const readyTask =
    activeTimerTask == null && readyTaskId != null
      ? todayTasks.find((task) => task.id === readyTaskId) ?? null
      : null;

  const effectiveTimerTask = activeTimerTask ?? readyTask;
  const effectiveTimerPhase: ActiveTimerPhase =
    activeTimerTask != null ? activeTimerPhase : 'ready';
  const effectiveTaskDayState = effectiveTimerTask
    ? taskDayStates.get(effectiveTimerTask.id)
    : undefined;
  const effectiveTimerPlannedMinutes =
    activeTimerTask != null
      ? activeTimerPlannedMinutes
      : effectiveTaskDayState?.plannedMinutes ??
        effectiveTimerTask?.durationMinutes ??
        0;

  const effectiveTimerHasHistory =
    effectiveTimerTask != null &&
    (timeEntries.some(
      (entry) =>
        entry.taskId === effectiveTimerTask.id &&
        (effectiveTaskDayState?.planId
          ? entry.planId === effectiveTaskDayState.planId
          : entry.date === todayYmd),
    ) ||
      (effectiveTaskDayState?.completed ?? false));

  const canAdjustTimerPlannedMinutes =
    effectiveTimerTask != null &&
    effectiveTimerPhase === 'ready' &&
    !effectiveTimerHasHistory &&
    !isExternalTask(effectiveTimerTask) &&
    Boolean(
      effectiveTaskDayState?.scheduled ||
        effectiveTaskDayState?.planStatus === 'skipped',
    );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Compact native desktop page header with planned-vs-actual summary */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
            {t('common.today')}
          </h1>
          <time
            dateTime={todayYmd}
            className="shrink-0 tabular-nums text-xs text-[var(--text-muted)]">
            {todayYmd} ({t(`time.day.${todayDow}`)})
          </time>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <div
            className="flex items-center gap-2"
            title={t('time.plannedVsActual')}>
            <span className="tabular-nums text-xs font-medium text-[var(--text-primary)]">
              {formatMinutes(spentMinutesToday, t)}
            </span>
            <span className="tabular-nums text-xs text-[var(--text-muted)]">
              / {formatMinutes(plannedMinutesToday, t)}
            </span>
            <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-[var(--accent-track)] sm:block md:w-24">
              <div
                className="h-full rounded-full bg-[var(--accent-progress)] transition-[width]"
                style={{ width: `${timeProgressPct}%` }}
                aria-hidden="true"
              />
            </div>
            <span className="hidden tabular-nums text-xs text-[var(--text-muted)] sm:inline">
              {timeProgressPct.toFixed(0)}%
            </span>
          </div>

          <span
            className="hidden h-3.5 w-px bg-[var(--border-default)] sm:block"
            aria-hidden="true"
          />

          <span className="hidden tabular-nums text-xs text-[var(--text-secondary)] sm:inline">
            {todayStats.completedCount}/{todayStats.scheduledCount}{' '}
            {t('stats.done')}
          </span>

          {onOpenMiniTimer && (
            <Button
              variant="ghost"
              size="icon"
              onClick={onOpenMiniTimer}
              title={t('miniTimer.open')}
              aria-label={t('miniTimer.open')}>
              <PictureInPicture2 size={15} aria-hidden="true" />
            </Button>
          )}

          <Button
            variant="ghost"
            size="icon"
            className="needs-keyboard"
            onClick={() => setShortcutsOpen(true)}
            title={t('keyboard.title')}
            aria-label={t('keyboard.title')}>
            <Keyboard size={15} aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* Main workspace: splits into timer + plans when a session is active or prepared */}
      <div
        className={clsx(
          'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
          effectiveTimerTask &&
            'min-[960px]:[@media(min-height:600px)]:flex-row',
        )}>
        {effectiveTimerTask && (
          <div className="flex shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] min-[960px]:[@media(min-height:600px)]:min-h-0 min-[960px]:[@media(min-height:600px)]:w-[46%] min-[960px]:[@media(min-height:600px)]:max-w-[520px] min-[960px]:[@media(min-height:600px)]:min-w-[340px] min-[960px]:[@media(min-height:600px)]:border-r min-[960px]:[@media(min-height:600px)]:border-b-0">
            <ActiveTimer
              task={effectiveTimerTask}
              plannedMinutes={effectiveTimerPlannedMinutes}
              timeEntries={timeEntries}
              dateYmd={todayYmd}
              nowIso={nowIso}
              phase={effectiveTimerPhase}
              onStart={() => {
                setReadyTaskId(null);
                onStartTimer(effectiveTimerTask);
              }}
              onPause={() => onPauseTimer(effectiveTimerTask)}
              onResume={() => onResumeTimer(effectiveTimerTask)}
              onFinish={() => onFinishTimer(effectiveTimerTask)}
              onBackToPlan={() => {
                setReadyTaskId(null);
                if (activeTimerTask != null) {
                  onBackToPlan();
                }
              }}
              canAdjustPlannedMinutes={canAdjustTimerPlannedMinutes}
              onSelectPlannedMinutes={(minutes) =>
                onSetPlanDuration({
                  taskId: effectiveTimerTask.id,
                  date: todayYmd,
                  planId: effectiveTaskDayState?.planId ?? undefined,
                  durationMinutes: minutes,
                })
              }
            />
          </div>
        )}

        <section
          aria-label={t('task.todayTasks')}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-base)] px-4">
            <h2 className="text-xs font-semibold text-[var(--text-secondary)]">
              {t('task.todayTasks')}
            </h2>
            <div className="flex items-center gap-2">
              {effectiveTimerTask == null && nextExecutableTask != null && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setReadyTaskId(nextExecutableTask.id)}>
                  <Clock size={12} aria-hidden="true" />
                  {t('timer.prepareTimer')}
                </Button>
              )}
              <span className="tabular-nums text-xs text-[var(--text-muted)]">
                {todayTasks.length} {t('task.plansToday')}
              </span>
              <Button variant="ghost" size="xs" onClick={onAddPlan}>
                <Plus size={13} aria-hidden="true" />
                {t('plan.oneOff.add')}
              </Button>
            </div>
          </div>

          <div className="scroll-region min-h-0 flex-1 overflow-y-auto">
            <TaskList
              variant="today"
              tasks={todayTasks}
              completions={completions}
              timeEntries={timeEntries}
              todayYmd={todayYmd}
              todayDow={todayDow}
              nowIso={nowIso}
              runningTaskId={runningTaskId}
              openTimerTaskId={openTimerTaskId}
              getMemoText={getMemoText}
              onSaveMemo={onSaveMemo}
              onToggleToday={onToggleToday}
              onSetPlanDuration={onSetPlanDuration}
              onEditOneOff={onEditOneOff}
              onSkipPlan={onSkipPlan}
              onRestorePlan={onRestorePlan}
              onArchive={onArchive}
              onStartTimer={(task) => {
                setReadyTaskId(null);
                onStartTimer(task);
              }}
              onStopTimer={onStopTimer}
              onFinishTimer={onFinishTimer}
              onError={onError}
              taskDayStates={taskDayStates}
              targetReachedTaskIds={targetReachedTaskIds}
              isExecutionFocused={Boolean(effectiveTimerTask)}
              emptyMessage={t('task.noTasksScheduledToday')}
            />
            <ReadingSection date={todayYmd} onError={onError} />
            <JournalSection key={todayYmd} date={todayYmd} onError={onError} />
            <ReminderSection date={todayYmd} onError={onError} />
          </div>
        </section>
      </div>

      <Dialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title={t('keyboard.title')}
        closeLabel={t('common.close')}
        maxWidthClassName="max-w-md">
        <dl className="divide-y divide-[var(--border-subtle)] text-xs">
          {shortcutReference.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-4 py-2.5">
              <dt className="text-[var(--text-secondary)]">
                {t(item.labelKey)}
              </dt>
              <dd className="shrink-0">
                <kbd className="rounded border border-[var(--border-default)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                  {item.keys}
                </kbd>
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-[11px] text-[var(--text-muted)]">
          {t('keyboard.hint')}
        </p>
      </Dialog>
    </div>
  );
}
