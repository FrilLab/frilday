import { useContext, useMemo, useState } from 'react';
import {
  AlarmClock,
  BookOpen,
  Keyboard,
  NotebookPen,
  PictureInPicture2,
  Plus,
} from 'lucide-react';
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

type SecondarySurface = 'reading' | 'journal' | 'reminder' | null;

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
  activeTimerPlannedMinutes: number | null;
  activeTimerPhase: ActiveTimerPhase;
  getMemoText: (taskId: string, date: string) => string;
  onSaveMemo: (input: { taskId: string; date: string; text: string }) => void;
  onToggleToday: (task: Task) => void;
  onSetPlanDuration: (input: {
    taskId: string;
    date: string;
    planId?: string;
    durationMinutes: number | null;
    clearToNoTarget?: boolean;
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
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [secondarySurface, setSecondarySurface] =
    useState<SecondarySurface>(null);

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

  const defaultTask = useMemo(() => {
    return (
      todayTasks.find((task) => {
        const state = taskDayStates.get(task.id);
        return Boolean(state?.scheduled && !state.completed);
      }) ??
      todayTasks[0] ??
      null
    );
  }, [todayTasks, taskDayStates]);

  const explicitlySelectedTask =
    selectedTaskId != null
      ? todayTasks.find((task) => task.id === selectedTaskId) ?? null
      : null;

  // Authoritative open/active session takes priority unless user explicitly selects another row.
  const effectiveTimerTask =
    explicitlySelectedTask ?? activeTimerTask ?? defaultTask;

  const isViewingAuthoritativeTimer =
    effectiveTimerTask != null &&
    activeTimerTask != null &&
    effectiveTimerTask.id === activeTimerTask.id;

  const effectiveTimerPhase: ActiveTimerPhase = isViewingAuthoritativeTimer
    ? activeTimerPhase
    : 'ready';

  const effectiveTaskDayState = effectiveTimerTask
    ? taskDayStates.get(effectiveTimerTask.id)
    : undefined;

  const effectiveTimerPlannedMinutes: number | null = isViewingAuthoritativeTimer
    ? activeTimerPlannedMinutes
    : effectiveTaskDayState
      ? effectiveTaskDayState.plannedMinutes
      : effectiveTimerTask?.durationMinutes ?? null;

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

  const activeSessionNotice =
    openTimerTaskId != null &&
    activeTimerTask != null &&
    effectiveTimerTask != null &&
    effectiveTimerTask.id !== openTimerTaskId
      ? {
          taskTitle: activeTimerTask.title,
          paused: activeTimerPhase === 'paused',
          onReturnToSession: () => setSelectedTaskId(null),
        }
      : null;

  const toggleSecondary = (surface: Exclude<SecondarySurface, null>) => {
    setSecondarySurface((current) => (current === surface ? null : surface));
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Compact desktop header: date + restrained planned vs actual totals */}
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
            className="flex items-baseline gap-1 tabular-nums text-xs"
            title={t('time.plannedVsActual')}>
            <span className="font-semibold text-[var(--text-primary)]">
              {formatMinutes(spentMinutesToday, t)}
            </span>
            <span className="text-[var(--text-muted)]">
              / {formatMinutes(plannedMinutesToday, t)}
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

      {/* Main workspace: Dominant Visual Timer + Compact Today task list */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto min-[960px]:flex-row min-[960px]:overflow-hidden">
        {/* Dominant Visual Timer column */}
        <div className="flex shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] min-[960px]:min-h-0 min-[960px]:w-[52%] min-[960px]:max-w-[580px] min-[960px]:min-w-[380px] min-[960px]:overflow-y-auto min-[960px]:border-r min-[960px]:border-b-0">
          {effectiveTimerTask ? (
            <ActiveTimer
              task={effectiveTimerTask}
              plannedMinutes={effectiveTimerPlannedMinutes}
              timeEntries={timeEntries}
              dateYmd={todayYmd}
              nowIso={nowIso}
              phase={effectiveTimerPhase}
              activeSessionNotice={activeSessionNotice}
              onStart={() => {
                if (!effectiveTaskDayState?.scheduled && openTimerTaskId !== effectiveTimerTask.id) {
                  onError(t('note.taskNotScheduledToday'));
                  return;
                }
                setSelectedTaskId(null);
                onStartTimer(effectiveTimerTask);
              }}
              onPause={() => onPauseTimer(effectiveTimerTask)}
              onResume={() => onResumeTimer(effectiveTimerTask)}
              onFinish={() => {
                setSelectedTaskId(null);
                onFinishTimer(effectiveTimerTask);
              }}
              onBackToPlan={() => {
                setSelectedTaskId(null);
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
                  clearToNoTarget: minutes === null,
                })
              }
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                {t('task.noTasksScheduledToday')}
              </p>
              <Button variant="secondary" size="sm" onClick={onAddPlan}>
                <Plus size={14} aria-hidden="true" />
                {t('plan.oneOff.add')}
              </Button>
            </div>
          )}
        </div>

        {/* Compact Today tasks + secondary daily life strip */}
        <section
          aria-label={t('task.todayTasks')}
          className="flex min-w-0 flex-1 flex-col min-[960px]:min-h-0 min-[960px]:overflow-hidden">
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-base)] px-3.5">
            <div className="flex items-baseline gap-2">
              <h2 className="text-xs font-semibold text-[var(--text-secondary)]">
                {t('task.todayTasks')}
              </h2>
              <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                {todayTasks.length} {t('task.plansToday')}
              </span>
            </div>
            <Button variant="ghost" size="xs" onClick={onAddPlan}>
              <Plus size={13} aria-hidden="true" />
              {t('plan.oneOff.add')}
            </Button>
          </div>

          <div className="scroll-region flex-1 min-[960px]:min-h-0 min-[960px]:overflow-y-auto">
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
              selectedTaskId={effectiveTimerTask?.id ?? null}
              onSelectTask={(task) => {
                if (activeTimerTask != null && task.id === activeTimerTask.id) {
                  setSelectedTaskId(null);
                } else {
                  setSelectedTaskId(task.id);
                }
              }}
              getMemoText={getMemoText}
              onSaveMemo={onSaveMemo}
              onToggleToday={onToggleToday}
              onSetPlanDuration={onSetPlanDuration}
              onEditOneOff={onEditOneOff}
              onSkipPlan={onSkipPlan}
              onRestorePlan={onRestorePlan}
              onArchive={onArchive}
              onStartTimer={(task) => {
                setSelectedTaskId(null);
                onStartTimer(task);
              }}
              onStopTimer={onStopTimer}
              onFinishTimer={onFinishTimer}
              onError={onError}
              taskDayStates={taskDayStates}
              targetReachedTaskIds={targetReachedTaskIds}
              isExecutionFocused={Boolean(openTimerTaskId)}
              emptyMessage={t('task.noTasksScheduledToday')}
            />
          </div>

          {/* Secondary daily-life controls: accessible yet visually restrained */}
          <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)]">
            <div
              className="flex items-center gap-1 px-3 py-1.5"
              role="group"
              aria-label={t('review.dailyContext')}>
              <button
                type="button"
                aria-expanded={secondarySurface === 'reading'}
                onClick={() => toggleSecondary('reading')}
                className={clsx(
                  'inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs transition-colors motion-reduce:transition-none',
                  secondarySurface === 'reading'
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]',
                )}>
                <BookOpen size={13} aria-hidden="true" />
                {t('reading.title')}
              </button>
              <button
                type="button"
                aria-expanded={secondarySurface === 'journal'}
                onClick={() => toggleSecondary('journal')}
                className={clsx(
                  'inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs transition-colors motion-reduce:transition-none',
                  secondarySurface === 'journal'
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]',
                )}>
                <NotebookPen size={13} aria-hidden="true" />
                {t('journal.title')}
              </button>
              <button
                type="button"
                aria-expanded={secondarySurface === 'reminder'}
                onClick={() => toggleSecondary('reminder')}
                className={clsx(
                  'inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs transition-colors motion-reduce:transition-none',
                  secondarySurface === 'reminder'
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]',
                )}>
                <AlarmClock size={13} aria-hidden="true" />
                {t('reminder.title')}
              </button>
            </div>

            <div
              className={clsx(
                'scroll-region max-h-60 overflow-y-auto bg-[var(--surface-base)]',
                secondarySurface == null && 'hidden',
              )}
              hidden={secondarySurface == null}>
              <div hidden={secondarySurface !== 'reading'}>
                <ReadingSection date={todayYmd} onError={onError} />
              </div>
              <div hidden={secondarySurface !== 'journal'}>
                <JournalSection key={todayYmd} date={todayYmd} onError={onError} />
              </div>
              <div hidden={secondarySurface !== 'reminder'}>
                <ReminderSection date={todayYmd} onError={onError} />
              </div>
            </div>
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
