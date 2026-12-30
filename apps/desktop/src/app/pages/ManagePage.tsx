import { useContext, useState } from 'react';
import {
  Package,
  PackageOpen,
  Plus,
  RotateCw,
  Search,
  X,
} from 'lucide-react';
import type { ActivitySuggestion } from '../../domain/activity/activityAutocomplete';
import {
  TaskForm,
  type CreateTaskInput,
} from '../../features/task/components/TaskForm';
import { TaskList } from '../../features/task/components/TaskList';
import type {
  Completion,
  DayOfWeek,
  Task,
  TaskDayState,
  TimeEntry,
} from '../../shared/types';
import { LocaleContext } from '../../i18n/context';
import { Button, Dialog, Input } from '../../shared/ui';

export function ManagePage(props: {
  tasks: Task[];
  completions: Completion[];
  timeEntries: TimeEntry[];
  todayYmd: string;
  todayDow: DayOfWeek;
  nowIso: string;
  runningTaskId: string | null;
  openTimerTaskId: string | null;
  manageQuery: string;
  setManageQuery: (v: string) => void;
  manageCategory: 'all' | Task['category'];
  setManageCategory: (v: 'all' | Task['category']) => void;
  showArchived: boolean;
  setShowArchived: (v: boolean) => void;
  onReset: () => void;
  createOpen: boolean;
  setCreateOpen: (open: boolean) => void;
  onCreate: (input: CreateTaskInput) => void | Promise<boolean>;
  saveError?: string;
  onUpdateTaskMeta: (input: {
    taskId: string;
    title: string;
    description: string;
    category: Task['category'];
    durationMinutes: number | null;
    scheduledMinute: number | null;
    startYmd: string | null;
    completionLimit: number | null;
    occurrenceLimit: number | null;
    customDays: DayOfWeek[];
  }) => boolean | Promise<boolean>;
  activitySuggestions?: readonly ActivitySuggestion[];
  onToggleToday: (task: Task) => void;
  onArchive: (taskId: string) => void;
  onRestore: (taskId: string) => void;
  onStartTimer: (task: Task) => void;
  onStopTimer: (task: Task) => void;
  onFinishTimer?: (task: Task) => void;
  onOpenRoutineAnalytics?: (taskId: string) => void;
  onError: (msg: string) => void;
  taskDayStates: ReadonlyMap<string, TaskDayState>;
}) {
  const { t } = useContext(LocaleContext);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  const {
    tasks,
    completions,
    timeEntries,
    todayYmd,
    todayDow,
    nowIso,
    runningTaskId,
    openTimerTaskId,
    manageQuery,
    setManageQuery,
    manageCategory,
    setManageCategory,
    showArchived,
    setShowArchived,
    onReset,
    createOpen,
    setCreateOpen,
    onCreate,
    onUpdateTaskMeta,
    onToggleToday,
    onArchive,
    onRestore,
    onStartTimer,
    onStopTimer,
    onFinishTimer,
    onOpenRoutineAnalytics,
    onError,
    taskDayStates,
    activitySuggestions = [],
  } = props;

  const hasActiveFilters =
    manageQuery.trim() !== '' || manageCategory !== 'all' || showArchived;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Header Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
            {t('task.manageTasks')}
          </h1>
          <span className="shrink-0 tabular-nums text-xs text-[var(--text-muted)]">
            {t('task.routineCount', { count: tasks.length })}
          </span>
        </div>

        <Button
          variant="primary"
          size="sm"
          data-create-routine="true"
          onClick={() => setCreateOpen(true)}>
          <Plus size={14} aria-hidden="true" />
          {t('task.createTask')}
        </Button>
      </header>

      {/* Search & Filters Toolbar above the list */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-4 py-2">
        <div className="relative min-w-[160px] flex-1 sm:max-w-xs">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[var(--text-muted)]"
          />
          <Input
            value={manageQuery}
            onChange={(e) => setManageQuery(e.target.value)}
            placeholder={t('task.searchPlaceholder')}
            aria-label={t('task.search')}
            className="h-8 pl-8 pr-7 text-xs"
          />
          {manageQuery && (
            <button
              type="button"
              onClick={() => setManageQuery('')}
              aria-label={t('task.clearSearch')}
              className="absolute top-1/2 right-1.5 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]">
              <X size={12} />
            </button>
          )}
        </div>

        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={t('task.recurrence')}>
          {(['all', 'weekday', 'weekend', 'daily', 'custom'] as const).map(
            (c) => {
              const active = manageCategory === c;
              const label =
                c === 'all' ? t('common.all') : t(`common.${c}`);

              return (
                <Button
                  key={c}
                  size="xs"
                  variant="ghost"
                  active={active}
                  aria-pressed={active}
                  onClick={() => setManageCategory(c)}>
                  {label}
                </Button>
              );
            },
          )}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            active={showArchived}
            aria-pressed={showArchived}
            onClick={() => setShowArchived(!showArchived)}>
            {showArchived ? (
              <PackageOpen size={13} aria-hidden="true" />
            ) : (
              <Package size={13} aria-hidden="true" />
            )}
            <span>
              {showArchived
                ? t('task.showingArchived')
                : t('task.showArchived')}
            </span>
          </Button>

          {hasActiveFilters && (
            <Button
              size="xs"
              variant="ghost"
              onClick={onReset}
              title={t('common.reset')}>
              <RotateCw size={12} aria-hidden="true" />
              <span className="hidden sm:inline">{t('common.reset')}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Primary Routine List */}
      <div className="scroll-region min-h-0 flex-1 overflow-y-auto">
        <TaskList
          variant="manage"
          tasks={tasks}
          completions={completions}
          timeEntries={timeEntries}
          todayYmd={todayYmd}
          todayDow={todayDow}
          nowIso={nowIso}
          runningTaskId={runningTaskId}
          openTimerTaskId={openTimerTaskId}
          onEditTask={(task) => setEditingTask(task)}
          onOpenRoutineAnalytics={onOpenRoutineAnalytics}
          onToggleToday={onToggleToday}
          onArchive={onArchive}
          onRestore={onRestore}
          onStartTimer={onStartTimer}
          onStopTimer={onStopTimer}
          onFinishTimer={onFinishTimer}
          onError={onError}
          taskDayStates={taskDayStates}
          emptyMessage={t(
            hasActiveFilters
              ? 'task.noTasksScheduledManage'
              : 'task.noRoutines',
          )}
        />
      </div>

      {/* Create Routine Dialog */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('task.createTask')}
        confirmDiscard={t('common.confirmDiscard')}
        closeLabel={t('common.close')}>
        <TaskForm
          suggestions={activitySuggestions}
          saveError={props.saveError}
          onCreate={onCreate}
          onCancel={() => setCreateOpen(false)}
          onSuccess={() => setCreateOpen(false)}
        />
      </Dialog>

      {/* Edit Routine Dialog */}
      <Dialog
        open={editingTask != null}
        onClose={() => setEditingTask(null)}
        title={t('task.editTask')}
        confirmDiscard={t('common.confirmDiscard')}
        closeLabel={t('common.close')}>
        {editingTask && (
          <TaskForm
            key={editingTask.id}
            initialTask={editingTask}
            suggestions={activitySuggestions}
            saveError={props.saveError}
            onUpdate={onUpdateTaskMeta}
            onCancel={() => setEditingTask(null)}
            onSuccess={() => setEditingTask(null)}
          />
        )}
      </Dialog>
    </div>
  );
}
