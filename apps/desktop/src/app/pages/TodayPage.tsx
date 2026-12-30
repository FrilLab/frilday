import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  AlarmClock,
  BookOpen,
  CalendarCheck,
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
import { CompactTimerBar } from '../../features/timer/components/CompactTimerBar';
import type {
  ActiveTimerPhase,
  TimerDisplayMode,
} from '../../features/timer/activeTimerModel';
import {
  detectShortcutPlatform,
  formatShortcutLabel,
  getBuiltInShortcuts,
} from '../../features/quickActions/shortcuts';
import { Button, Dialog } from '../../shared/ui';
import { formatDuration } from '../../shared/utils/duration';
import { ReadingSection } from '../../features/reading/components/ReadingSection';
import { JournalSection } from '../../features/journal/components/JournalSection';
import { ReminderSection } from '../../features/reminder/components/ReminderSection';

const TODAY_SECTIONS = [
  { id: 'today', labelKey: 'common.today', icon: CalendarCheck },
  { id: 'reading', labelKey: 'reading.title', icon: BookOpen },
  { id: 'journal', labelKey: 'journal.title', icon: NotebookPen },
  { id: 'reminder', labelKey: 'reminder.title', icon: AlarmClock },
] as const;

type TodaySection = (typeof TODAY_SECTIONS)[number]['id'];

const tabId = (section: TodaySection) => `today-tab-${section}`;
const panelId = (section: TodaySection) => `today-panel-${section}`;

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
  activeTimerDate: string;
  activeTimerPlannedMinutes: number | null;
  activeTimerPhase: ActiveTimerPhase;
  getMemoText: (taskId: string, date: string) => string;
  onSaveMemo: (input: { taskId: string; date: string; text: string }) => void | Promise<boolean>;
  onToggleToday: (task: Task) => void | Promise<boolean>;
  onSetPlanDuration: (input: {
    taskId: string;
    date: string;
    planId?: string;
    durationMinutes: number | null;
    clearToNoTarget?: boolean;
  }) => void | Promise<boolean>;
  onAddPlan: () => void;
  onCreateRoutine: () => void;
  onEditOneOff: (planId: string) => void;
  onSkipPlan: (input: { taskId: string; date: string }) => void | Promise<boolean>;
  onRestorePlan: (input: { taskId: string; date: string }) => void | Promise<boolean>;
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
  const [section, setSection] = useState<TodaySection>('today');
  const [displayMode, setDisplayMode] = useState<TimerDisplayMode>('elapsed');
  const pageRef = useRef<HTMLDivElement>(null);
  const planPanelRef = useRef<HTMLDivElement>(null);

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
    activeTimerDate,
    activeTimerPlannedMinutes,
    activeTimerPhase,
    getMemoText,
    onSaveMemo,
    onToggleToday,
    onSetPlanDuration,
    onAddPlan,
    onCreateRoutine,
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

  // View preference only. The Session itself stays in the props above.
  const [timerMinimized, setTimerMinimized] = useState(
    activeTimerPhase === 'finished',
  );
  const [completionRequestedId, setCompletionRequestedId] = useState<
    string | null
  >(null);
  const [seenPhase, setSeenPhase] = useState(activeTimerPhase);
  if (seenPhase !== activeTimerPhase) {
    setSeenPhase(activeTimerPhase);
    setCompletionRequestedId(null);
    // The phase becomes finished only after the Session is saved, whichever
    // surface finished it: this page, a shortcut, Quick Actions or Mini Timer.
    if (activeTimerPhase === 'finished') {
      setTimerMinimized(true);
      setSelectedTaskId(null);
    }
  }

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

  const nothingToday = todayTasks.length === 0 && effectiveTimerTask == null;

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

  const startTimer = (task: Task) => {
    if (!taskDayStates.get(task.id)?.scheduled && openTimerTaskId !== task.id) {
      onError(t('note.taskNotScheduledToday'));
      return;
    }
    setSelectedTaskId(null);
    onStartTimer(task);
  };

  const finishTimer = (task: Task) => {
    setSelectedTaskId(null);
    onFinishTimer(task);
  };

  const backToPlan = () => {
    setSelectedTaskId(null);
    setSection('today');
    if (activeTimerTask != null) onBackToPlan();
  };

  // Other tabs follow the Session itself, never a merely selected row.
  const isTodaySection = section === 'today';
  const showDial = isTodaySection && !timerMinimized;
  const compactTimer =
    isTodaySection && timerMinimized && effectiveTimerTask
      ? {
          task: effectiveTimerTask,
          plannedMinutes: effectiveTimerPlannedMinutes,
          phase: effectiveTimerPhase,
        }
      : !isTodaySection && activeTimerTask && activeTimerPhase !== 'ready'
        ? {
            task: activeTimerTask,
            plannedMinutes: activeTimerPlannedMinutes,
            phase: activeTimerPhase,
          }
        : null;
  const compactTaskState = compactTimer
    ? taskDayStates.get(compactTimer.task.id)
    : undefined;
  const canMarkComplete =
    compactTimer?.phase === 'finished' &&
    activeTimerDate === todayYmd &&
    compactTaskState?.scheduled === true &&
    !compactTaskState.completed &&
    completionRequestedId !== compactTimer.task.id;

  // Swapping the dial and the bar removes the pressed button; keep the
  // keyboard position on its counterpart.
  const dialWasShown = useRef(showDial);
  useLayoutEffect(() => {
    if (dialWasShown.current === showDial) return;
    dialWasShown.current = showDial;
    if (showDial) planPanelRef.current?.scrollTo(0, 0);
    if (document.activeElement !== document.body) return;
    pageRef.current
      ?.querySelector<HTMLElement>('[data-timer-view-toggle="true"]')
      ?.focus({ preventScroll: true });
  }, [showDial]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = TODAY_SECTIONS.findIndex((item) => item.id === section);
    const count = TODAY_SECTIONS.length;
    const nextIndex =
      event.key === 'ArrowRight'
        ? (index + 1) % count
        : event.key === 'ArrowLeft'
          ? (index - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : null;
    if (nextIndex == null) return;
    event.preventDefault();
    const next = TODAY_SECTIONS[nextIndex].id;
    setSection(next);
    document.getElementById(tabId(next))?.focus();
  };

  return (
    <div
      ref={pageRef}
      className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Compact desktop header: date + restrained planned vs actual totals */}
      <header className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2 py-1 @min-[23rem]:px-4">
        <div className="flex min-w-0 flex-col items-baseline @min-[23rem]:flex-row @min-[23rem]:gap-2">
          <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
            {t('common.today')}
          </h1>
          <time
            dateTime={todayYmd}
            className="tabular-nums text-xs text-[var(--text-muted)]">
            {todayYmd}<span className="hidden @min-[23rem]:inline"> ({t(`time.day.${todayDow}`)})</span>
          </time>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <div className="flex items-baseline gap-3 tabular-nums text-xs">
            <span className="flex flex-col items-end text-[var(--text-secondary)] sm:flex-row sm:items-baseline sm:gap-1">
              {t('review.actual')}
              <strong className="font-semibold text-[var(--text-primary)]">
                {formatDuration(spentMinutesToday, t)}
              </strong>
            </span>
            <span className="flex flex-col items-end text-[var(--text-secondary)] sm:flex-row sm:items-baseline sm:gap-1">
              {t('review.planned')}
              <span>{formatDuration(plannedMinutesToday, t)}</span>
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

      <div className="flex min-w-0 shrink-0 border-b border-[var(--border-subtle)] px-1 py-1 @min-[23rem]:px-4 @min-[23rem]:py-1.5">
        <div
          role="tablist"
          aria-label={t('common.todaySections')}
          className="flex min-w-0 w-full items-stretch rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-0.5 @min-[23rem]:w-auto">
          {TODAY_SECTIONS.map(({ id, labelKey, icon: Icon }) => {
            const active = section === id;
            return (
              <button
                key={id}
                id={tabId(id)}
                type="button"
                role="tab"
                data-today-tab={id}
                aria-selected={active}
                aria-controls={panelId(id)}
                tabIndex={active ? 0 : -1}
                onClick={() => setSection(id)}
                onKeyDown={onTabKeyDown}
                className={clsx(
                  'inline-flex min-w-0 flex-auto items-center justify-center gap-1.5 rounded px-1 py-1 text-xs font-medium leading-tight wrap-anywhere transition-colors @min-[23rem]:px-2.5 focus-visible:-outline-offset-2 motion-reduce:transition-none',
                  active
                    ? 'bg-[var(--surface-base)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}>
                <Icon
                  size={13}
                  className="hidden shrink-0 sm:block"
                  aria-hidden="true"
                />
                {t(labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      {compactTimer && (
        <CompactTimerBar
          task={compactTimer.task}
          plannedMinutes={compactTimer.plannedMinutes}
          phase={compactTimer.phase}
          timeEntries={timeEntries}
          dateYmd={compactTimer.task.id === activeTimerTask?.id ? activeTimerDate : todayYmd}
          nowIso={nowIso}
          completed={activeTimerDate === todayYmd && (compactTaskState?.completed ?? false)}
          onStart={() => startTimer(compactTimer.task)}
          onPause={() => onPauseTimer(compactTimer.task)}
          onResume={() => onResumeTimer(compactTimer.task)}
          onFinish={() => finishTimer(compactTimer.task)}
          onBackToPlan={backToPlan}
          onExpand={() => {
            if (!isTodaySection) setSelectedTaskId(null);
            setTimerMinimized(false);
            setSection('today');
          }}
          onMarkComplete={
            canMarkComplete
              ? async () => {
                  setCompletionRequestedId(compactTimer.task.id);
                  if (await onToggleToday(compactTimer.task) === false) {
                    setCompletionRequestedId(null);
                  }
                }
              : undefined
          }
          onReturnToSession={
            isTodaySection ? activeSessionNotice?.onReturnToSession : undefined
          }
        />
      )}

      {/* Main workspace: Dominant Visual Timer + Compact Today task list. Every
          section stays mounted so drafts survive tab changes. */}
      <div
        ref={planPanelRef}
        id={panelId('today')}
        role="tabpanel"
        aria-labelledby={tabId('today')}
        hidden={!isTodaySection}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto @min-[740px]:flex-row @min-[740px]:overflow-hidden">
        {nothingToday && (
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 py-12 text-center">
            <p className="text-sm font-medium text-[var(--text-primary)]">
              {t('task.noTasksScheduledToday')}
            </p>
            <p className="max-w-sm text-xs text-[var(--text-secondary)]">
              {t('task.emptyTodayHint')}
            </p>
            <div className="mt-2.5 flex flex-wrap justify-center gap-2">
              <Button variant="primary" size="sm" onClick={onAddPlan}>
                <Plus size={14} aria-hidden="true" />
                {t('plan.oneOff.add')}
              </Button>
              <Button variant="secondary" size="sm" onClick={onCreateRoutine}>
                {t('task.createTask')}
              </Button>
            </div>
          </div>
        )}

        {/* Dominant Visual Timer column */}
        {showDial && effectiveTimerTask && (
          <div className="scroll-region flex shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] @min-[740px]:min-h-0 @min-[740px]:w-[46%] @min-[740px]:max-w-[560px] @min-[740px]:min-w-[340px] @min-[740px]:overflow-y-auto @min-[740px]:border-r @min-[740px]:border-b-0">
            <ActiveTimer
              task={effectiveTimerTask}
              plannedMinutes={effectiveTimerPlannedMinutes}
              timeEntries={timeEntries}
              dateYmd={isViewingAuthoritativeTimer ? activeTimerDate : todayYmd}
              nowIso={nowIso}
              phase={effectiveTimerPhase}
              activeSessionNotice={activeSessionNotice}
              displayMode={displayMode}
              onDisplayModeChange={setDisplayMode}
              onMinimize={() => setTimerMinimized(true)}
              onStart={() => startTimer(effectiveTimerTask)}
              onPause={() => onPauseTimer(effectiveTimerTask)}
              onResume={() => onResumeTimer(effectiveTimerTask)}
              onFinish={() => finishTimer(effectiveTimerTask)}
              onBackToPlan={backToPlan}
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
          </div>
        )}

        {/* Compact Today tasks: the whole workspace while the timer is minimized */}
        {!nothingToday && (
          <section
            aria-label={t('task.todayTasks')}
            className="flex min-w-0 flex-1 flex-col @min-[740px]:min-h-0 @min-[740px]:overflow-hidden">
            <div className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-base)] px-3.5">
              <div className="flex items-baseline gap-2">
                <h2 className="text-xs font-semibold text-[var(--text-secondary)]">
                  {t('task.todayTasks')}
                </h2>
                <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {t('task.plansToday', { count: todayTasks.length })}
                </span>
              </div>
              <Button variant="ghost" size="xs" onClick={onAddPlan}>
                <Plus size={13} aria-hidden="true" />
                {t('plan.oneOff.add')}
              </Button>
            </div>

            <div className="scroll-region flex-1 @min-[740px]:min-h-0 @min-[740px]:overflow-y-auto">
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
                  // Stacked layouts scroll the dial and list together. Desktop
                  // scrolls the list independently, so its position is kept.
                  const panel = planPanelRef.current;
                  if (showDial && panel && panel.scrollTop > 0) {
                    panel.scrollTo(0, 0);
                    if (document.activeElement?.matches(':focus-visible')) {
                      requestAnimationFrame(() => {
                        panel.querySelector<HTMLElement>('[data-timer-control]')?.focus();
                      });
                    }
                  }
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
          </section>
        )}
      </div>

      <div
        id={panelId('reading')}
        role="tabpanel"
        aria-labelledby={tabId('reading')}
        hidden={section !== 'reading'}
        className="scroll-region min-h-0 min-w-0 flex-1 overflow-y-auto">
        <ReadingSection date={todayYmd} onError={onError} />
      </div>
      <div
        id={panelId('journal')}
        role="tabpanel"
        aria-labelledby={tabId('journal')}
        hidden={section !== 'journal'}
        className="scroll-region min-h-0 min-w-0 flex-1 overflow-y-auto">
        <JournalSection key={todayYmd} date={todayYmd} onError={onError} />
      </div>
      <div
        id={panelId('reminder')}
        role="tabpanel"
        aria-labelledby={tabId('reminder')}
        hidden={section !== 'reminder'}
        className="scroll-region min-h-0 min-w-0 flex-1 overflow-y-auto">
        <ReminderSection date={todayYmd} onError={onError} />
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
