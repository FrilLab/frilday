import { useContext } from 'react';
import type {
  Completion,
  DayOfWeek,
  Task,
  TaskDayState,
  TimeEntry,
} from '../types';
import { LocaleContext } from '../../../i18n/context';
import { TaskListItem } from './TaskListItem';

interface TaskListProps {
  tasks: Task[];
  completions: Completion[];
  timeEntries: TimeEntry[];
  todayYmd: string;
  todayDow: DayOfWeek;
  nowIso: string;
  runningTaskId: string | null;
  openTimerTaskId: string | null;
  selectedTaskId?: string | null;
  getMemoText?: (taskId: string, date: string) => string;
  variant: 'today' | 'manage';
  onSelectTask?: (task: Task) => void;
  onToggleToday: (task: Task) => void;
  onSetPlanDuration?: (input: {
    taskId: string;
    date: string;
    planId?: string;
    durationMinutes: number | null;
    clearToNoTarget?: boolean;
  }) => void;
  onSkipPlan?: (input: { taskId: string; date: string }) => void;
  onRestorePlan?: (input: {
    taskId: string;
    date: string;
    planId?: string;
  }) => void;
  onArchive: (taskId: string) => void;
  onRestore?: (taskId: string) => void;
  onSaveMemo?: (input: { taskId: string; date: string; text: string }) => void;
  onEditTask?: (task: Task) => void;
  onEditOneOff?: (planId: string) => void;
  onOpenRoutineAnalytics?: (taskId: string) => void;
  onUpdateTaskMeta?: (input: {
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
  }) => boolean;
  onStartTimer: (task: Task) => void;
  onStopTimer: (task: Task) => void;
  onFinishTimer?: (task: Task) => void;
  onError: (msg: string) => void;
  taskDayStates: ReadonlyMap<string, TaskDayState>;
  targetReachedTaskIds?: ReadonlySet<string>;
  isExecutionFocused?: boolean;
  emptyMessage?: string;
}

export function TaskList(props: TaskListProps) {
  const { t } = useContext(LocaleContext);
  const { tasks } = props;

  if (tasks.length === 0) {
    return (
      <div className="flex items-center justify-center px-4 py-10 text-center text-xs text-[var(--text-muted)]">
        {props.emptyMessage ?? t('task.noTasks')}
      </div>
    );
  }

  return (
    <div className="divide-y divide-[var(--border-subtle)]">
      {tasks.map((task) => (
        <TaskListItem
          key={task.id}
          task={task}
          memoText={props.getMemoText?.(task.id, props.todayYmd) ?? ''}
          completions={props.completions}
          timeEntries={props.timeEntries}
          todayYmd={props.todayYmd}
          todayDow={props.todayDow}
          nowIso={props.nowIso}
          runningTaskId={props.runningTaskId}
          openTimerTaskId={props.openTimerTaskId}
          selectedTaskId={props.selectedTaskId}
          variant={props.variant}
          onSelectTask={props.onSelectTask}
          onToggleToday={props.onToggleToday}
          onSetPlanDuration={props.onSetPlanDuration}
          onSkipPlan={props.onSkipPlan}
          onRestorePlan={props.onRestorePlan}
          onArchive={props.onArchive}
          onRestore={props.onRestore}
          onSaveMemo={props.onSaveMemo}
          onEditTask={props.onEditTask}
          onEditOneOff={props.onEditOneOff}
          onOpenRoutineAnalytics={props.onOpenRoutineAnalytics}
          onStartTimer={props.onStartTimer}
          onStopTimer={props.onStopTimer}
          onFinishTimer={props.onFinishTimer}
          onError={props.onError}
          taskDayState={props.taskDayStates.get(task.id)}
          targetReached={props.targetReachedTaskIds?.has(task.id) ?? false}
          isExecutionFocused={props.isExecutionFocused}
        />
      ))}
    </div>
  );
}
