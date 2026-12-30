import { create } from 'zustand';
import type {
  Category,
  Completion,
  DayOfWeek,
  Plan,
  Task,
  TaskDailyMemo,
  TimeEntry,
} from '../../shared/types';
import {
  cancelReminderSchedule,
  loadAppData,
  deletePlan,
  savePlan,
  saveReminderSchedule,
  saveTask,
  saveTaskDailyMemo,
  saveTimeEntries,
  setCompletion,
  setTaskActive,
} from '../../infrastructure/storage';
import { hasBackend } from '../../infrastructure/backend';
import { isValidYmd, toYmd } from '../../shared/utils/date';
import { formatTimeOfDay } from '../../shared/utils/timeOfDay';
import {
  createSerialQueue,
  type AsyncOperation,
} from '../../shared/utils/serialQueue';
import {
  createTaskEntity,
  updateTaskEntity,
} from '../../domain/task/taskFactory';
import { currentLocale } from '../../i18n/current';
import { translate } from '../../i18n/translate';
import { getNotifier } from '../di/notifierDI';
import { upsertDailyMemo } from '../../domain/memo';
import { createRoutinePlan, routinePlanId } from '../../domain/plan/plan';
import {
  createOneOffPlan,
  planReminderId,
  type OneOffPlanInput,
} from '../../domain/plan/oneOffPlan';
import {
  effectivePlanDate,
  standalonePlanToTask,
  isOneOffPlan,
  isStandalonePlan,
  planIsExecutable,
} from '../../domain/plan/standalonePlan';
import {
  getTargetReachedWithCore,
  hasVirtualPlanOnDateWithCore,
  pauseTimerWithCore,
  resumeTimerWithCore,
  startTimerWithCore,
  stopTimerWithCore,
  toggleCompletionWithCore,
} from '../../infrastructure/tauri/core';
import {
  finishDesktopSession,
  shortenDesktopSession,
  pauseDesktopSession,
  resumeDesktopSession,
  startDesktopSession,
} from '../../infrastructure/tauri/desktopShell';
import { message } from '../../i18n/current';

export type Filter = 'all' | Category;

export type TargetReachedTask = {
  sessionId: string;
  taskId: string;
  title: string;
  actualMinutes: number;
  plannedMinutes: number;
};

type TimerAction = { taskId: string; today: Date; sessionId: string };

interface FrilDayState {
  hydrated: boolean;
  tasks: Task[];
  completions: Completion[];
  plans: Plan[];
  timeEntries: TimeEntry[];
  taskDailyMemos: TaskDailyMemo[];
  // A blur can unmount the editor before its write fails. Retain only in RAM.
  failedMemos: TaskDailyMemo[];
  targetReached: TargetReachedTask[];
  filter: Filter;
  errorMsg: string;

  hydrate: () => Promise<void>;
  reloadPlans: () => Promise<void>;
  syncTimeEntriesFromDesktop: () => Promise<void>;
  setFilter: (filter: Filter) => void;
  clearError: () => void;

  createTask: (input: {
    title: string;
    description: string;
    category: Category;
    durationMinutes: number | null;
    scheduledMinute?: number | null;
    startYmd?: string | null;
    completionLimit?: number | null;
    occurrenceLimit?: number | null;
    customDays?: DayOfWeek[];
  }) => Promise<boolean>;

  updateTaskMeta: (input: {
    taskId: string;
    title: string;
    description: string;
    category: Category;
    durationMinutes: number | null;
    scheduledMinute?: number | null;
    startYmd?: string | null;
    completionLimit?: number | null;
    occurrenceLimit?: number | null;
    customDays?: DayOfWeek[];
  }) => Promise<boolean>;

  archiveTask: (taskId: string) => Promise<boolean>;
  restoreTask: (taskId: string) => Promise<boolean>;
  toggleToday: (input: { taskId: string; today: Date }) => Promise<void>;
  setPlanDurationOverride: (input: {
    taskId: string;
    date: string;
    planId?: string;
    durationMinutes: number | null;
    clearToNoTarget?: boolean;
  }) => boolean;
  saveOneOffPlan: (
    input: OneOffPlanInput & {
      planId?: string;
      linkedRoutineId?: string | null;
      remind: boolean;
    },
  ) => Promise<boolean>;
  deleteOneOffPlan: (planId: string) => boolean;
  skipPlan: (input: { taskId: string; date: string }) => boolean;
  restorePlan: (input: { taskId: string; date: string; planId?: string }) => boolean;
  movePlan: (input: {
    taskId: string;
    planId?: string;
    fromDate: string;
    destinationDate: string;
  }) => Promise<boolean>;
  setDailyMemo: (input: { taskId: string; date: string; text: string }) => Promise<boolean>;
  startTimer: (input: { taskId: string; today: Date; sessionId: string | null }) => Promise<TimerMutationResult>;
  pauseTimer: (input: TimerAction) => Promise<TimerMutationResult>;
  resumeTimer: (input: TimerAction) => Promise<TimerMutationResult>;
  finishTimer: (input: TimerAction) => Promise<TimerMutationResult>;
  shortenSession: (input: {
    sessionId: string;
    minutes: number;
  }) => Promise<TimerMutationResult>;
  checkTargetReached: () => Promise<TargetReachedTask[]>;
}

function uid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${Date.now()}_${suffix}`;
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    // Safari's stack omits the message, and frames do not help anyone act.
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return message('error.unknown');
  }
}

function sameTargetReached(
  left: TargetReachedTask[],
  right: TargetReachedTask[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((target, index) => {
    const other = right[index];
    return (
      target.sessionId === other?.sessionId &&
      target.taskId === other.taskId &&
      target.actualMinutes === other.actualMinutes &&
      target.plannedMinutes === other.plannedMinutes
    );
  });
}

function hasOpenTimeEntry(timeEntries: TimeEntry[], taskId: string): boolean {
  return timeEntries.some(
    (timeEntry) => timeEntry.taskId === taskId && timeEntry.endedAt == null,
  );
}

function hasPlanHistory(
  state: Pick<FrilDayState, 'timeEntries' | 'completions'>,
  planId: string,
  taskId: string,
  ...dates: string[]
): boolean {
  return (
    state.timeEntries.some((entry) => entry.planId === planId) ||
    state.completions.some(
      (completion) =>
        completion.taskId === taskId &&
        (completion.planId === planId ||
          (completion.planId == null &&
            dates.some(
              (date) =>
                completion.date === date && routinePlanId(taskId, date) === planId,
            ))),
    )
  );
}

type TimerMutationResult = {
  ok: boolean;
  changed: boolean;
};

async function persist(
  operation: AsyncOperation,
  failureMessage: string,
): Promise<boolean> {
  try {
    await enqueuePersistence(operation);
    return true;
  } catch (error) {
    useFrilDayStore.setState({
      errorMsg: `${failureMessage} ${formatError(error)}`,
    });
    return false;
  }
}

/** Keep at most one reminder per Plan, and never schedule one in the past. */
async function syncPlanReminder(plan: Plan, remind: boolean): Promise<void> {
  const id = planReminderId(plan.id);
  const minute = plan.scheduledMinute ?? null;
  const now = Date.now();
  const startsAt =
    minute == null
      ? null
      : new Date(`${plan.date}T${formatTimeOfDay(minute)}:00`).getTime();
  if (!remind || minute == null || startsAt == null || startsAt <= now) {
    await cancelReminderSchedule(id, plan.date);
    return;
  }
  await saveReminderSchedule({
    id,
    targetKind: 'plan',
    targetId: plan.id,
    label: plan.title ?? null,
    startDate: plan.date,
    minuteOfDay: minute,
    ruleKind: 'once',
    daysOfWeek: [],
    isEnabled: true,
    createdAtMillis: now,
    updatedAtMillis: now,
  });
}

function persistTimerEntries(entries: TimeEntry[], failureMessage: string) {
  return persist(() => saveTimeEntries(entries), failureMessage);
}

const enqueuePersistence = createSerialQueue();
const enqueueCompletionToggle = createSerialQueue();
// Serialize starts and stops so two quick actions cannot observe the same
// stale session list and create competing active sessions.
const enqueueTimerMutation = createSerialQueue<TimerMutationResult>();

export async function flushPendingWrites() {
  await Promise.all([
    enqueueCompletionToggle(async () => {}),
    enqueueTimerMutation(async () => ({ ok: true, changed: false })),
  ]);
  await enqueuePersistence(async () => {});
}

// Monotonic sequence preventing stale async snapshot reads from overwriting a
// newer authoritative session mutation.
let latestTimeEntriesSeq = 0;
// The last error the per-second target check reported, so that the check never
// clears or replaces an error the person has not read yet.
let targetCheckError = '';

export const useFrilDayStore = create<FrilDayState>((set, get) => ({
  hydrated: false,
  tasks: [],
  completions: [],
  plans: [],
  timeEntries: [],
  taskDailyMemos: [],
  failedMemos: [],
  targetReached: [],
  filter: 'all',
  errorMsg: '',

  hydrate: async () => {
    // Leave the editor unmounted on read or schema failure. Bootstrap offers
    // recovery without allowing writes against a fabricated empty day.
    const data = await loadAppData();
    set({ ...data, hydrated: true, errorMsg: '' });
  },

  reloadPlans: async () => {
    try {
      let applied = false;
      while (!applied) {
        await enqueuePersistence(async () => {
          const currentPlans = get().plans;
          const { plans } = await loadAppData();
          // Retry after queued writes if a local edit arrived during the read.
          if (get().plans === currentPlans) {
            set({ plans });
            applied = true;
          }
        });
      }
    } catch (error) {
      console.error('Failed to reload plans', error);
      set({ errorMsg: `${message('error.reloadPlans')} ${formatError(error)}` });
    }
  },

  syncTimeEntriesFromDesktop: async () => {
    const seq = ++latestTimeEntriesSeq;
    try {
      const { timeEntries } = await loadAppData();
      if (seq === latestTimeEntriesSeq) {
        // Reading Sessions says nothing about an error reported elsewhere.
        set({ timeEntries, targetReached: [] });
      }
    } catch (error) {
      console.error('Failed to sync sessions from desktop authority', error);
    }
  },

  setFilter: (filter) => set({ filter }),
  clearError: () => set({ errorMsg: '' }),

  saveOneOffPlan: async ({ planId, linkedRoutineId, remind, ...input }) => {
    if (!planId && linkedRoutineId) {
      const routine = get().tasks.find((task) => task.id === linkedRoutineId);
      if (!routine) {
        set({ errorMsg: message('error.routineNotFound') });
        return false;
      }
      if (!routine.isActive) {
        set({ errorMsg: message('error.archivedRoutine') });
        return false;
      }
      if (!isValidYmd(input.date)) {
        set({ errorMsg: message('task.validation.invalidDate') });
        return false;
      }
      if (
        input.durationMinutes !== null &&
        (!Number.isInteger(input.durationMinutes) ||
          input.durationMinutes < 1 ||
          input.durationMinutes > 720)
      ) {
        set({
          errorMsg:
            message('task.validation.durationInvalid'),
        });
        return false;
      }

      const id = routinePlanId(linkedRoutineId, input.date);
      if (hasPlanHistory(get(), id, linkedRoutineId, input.date)) {
        set({ errorMsg: message('error.pastPlan') });
        return false;
      }

      const conflictingPersisted = get().plans.find(
        (plan) =>
          plan.routineId === linkedRoutineId &&
          (plan.date === input.date || plan.movedToYmd === input.date),
      );
      if (conflictingPersisted) {
        set({
          errorMsg:
            message('error.planExists'),
        });
        return false;
      }

      let hasVirtualOccurrence = false;
      try {
        hasVirtualOccurrence = await hasVirtualPlanOnDateWithCore({
          tasks: get().tasks,
          completions: get().completions,
          taskId: linkedRoutineId,
          dateYmd: input.date,
        });
      } catch (error) {
        set({
          errorMsg: `${message('error.checkDate')} ${formatError(error)}`,
        });
        return false;
      }

      if (hasVirtualOccurrence) {
        set({
          errorMsg:
            message('error.planExists'),
        });
        return false;
      }

      // Re-check persisted conflicts after the async core call so concurrent edits
      // cannot introduce duplicate effective-date plans.
      if (
        get().plans.some(
          (plan) =>
            plan.routineId === linkedRoutineId &&
            (plan.date === input.date || plan.movedToYmd === input.date),
        )
      ) {
        set({
          errorMsg:
            message('error.planExists'),
        });
        return false;
      }

      const baselineDurationMinutes =
        input.durationMinutes === null ? null : routine.durationMinutes;
      const durationOverrideMinutes =
        input.durationMinutes === null
          ? null
          : input.durationMinutes === routine.durationMinutes
            ? null
            : input.durationMinutes;

      const plan = createRoutinePlan({
        routineId: linkedRoutineId,
        date: input.date,
        baselineDurationMinutes,
        durationOverrideMinutes,
        scheduledMinute: input.scheduledMinute,
        status: 'planned',
        movedToYmd: null,
      });

      set({
        plans: [plan, ...get().plans.filter((item) => item.id !== plan.id)],
        errorMsg: '',
      });
      persist(async () => {
        await savePlan(plan);
        await syncPlanReminder({ ...plan, title: routine.title }, remind);
      }, message('error.savePlan'));
      return true;
    }

    const current = planId
      ? get().plans.find((plan) => plan.id === planId && isOneOffPlan(plan))
      : undefined;
    if (planId && !current) {
      set({ errorMsg: message('error.planNotFound') });
      return false;
    }
    if (current && hasPlanHistory(get(), current.id, current.id)) {
      set({ errorMsg: message('error.pastPlan') });
      return false;
    }

    let plan: Plan;
    try {
      plan = createOneOffPlan(current?.id ?? `one-off:${uid()}`, input);
    } catch (error) {
      set({
        errorMsg: error instanceof Error ? error.message : message('error.savePlan'),
      });
      return false;
    }

    set({
      plans: [plan, ...get().plans.filter((item) => item.id !== plan.id)],
      errorMsg: '',
    });
    persist(async () => {
      await savePlan(plan);
      await syncPlanReminder(plan, remind);
    }, message('error.savePlan'));
    return true;
  },

  deleteOneOffPlan: (planId) => {
    const current = get().plans.find(
      (plan) => plan.id === planId && isOneOffPlan(plan),
    );
    if (!current) return true;
    if (hasPlanHistory(get(), planId, planId)) {
      set({ errorMsg: message('error.pastPlan') });
      return false;
    }
    set({ plans: get().plans.filter((plan) => plan.id !== planId), errorMsg: '' });
    persist(async () => {
      await cancelReminderSchedule(planReminderId(planId), current.date);
      await deletePlan(planId);
    }, message('error.removePlan'));
    return true;
  },

  setPlanDurationOverride: ({
    taskId,
    date,
    planId,
    durationMinutes,
    clearToNoTarget = false,
  }) => {
    const oneOff = get().plans.find(
      (plan) => plan.id === taskId && isOneOffPlan(plan),
    );
    if (oneOff) {
      if (hasPlanHistory(get(), oneOff.id, oneOff.id)) {
        set({ errorMsg: message('error.pastPlan') });
        return false;
      }
      try {
        // A one-off has no Routine default to override, so its own planned
        // duration changes directly (including explicit null for no target).
        const nextPlan = createOneOffPlan(oneOff.id, {
          title: oneOff.title ?? '',
          date: oneOff.date,
          durationMinutes:
            durationMinutes === null && !clearToNoTarget
              ? oneOff.baselineDurationMinutes
              : durationMinutes,
          scheduledMinute: oneOff.scheduledMinute ?? null,
        });
        set({
          plans: [nextPlan, ...get().plans.filter((plan) => plan.id !== oneOff.id)],
          errorMsg: '',
        });
        persist(() => savePlan(nextPlan), message('error.updatePlan'));
        return true;
      } catch (error) {
        set({
          errorMsg: error instanceof Error ? error.message : message('error.updatePlan'),
        });
        return false;
      }
    }
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      set({ errorMsg: message('error.taskNotFound') });
      return false;
    }
    if (
      durationMinutes != null &&
      (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 720)
    ) {
      set({ errorMsg: message('task.validation.durationInvalid') });
      return false;
    }

    const id = planId ?? routinePlanId(taskId, date);
    const current = get().plans.find((plan) => plan.id === id);
    const sourceDate = current?.date ?? date;
    const hasHistory = hasPlanHistory(
      get(),
      id,
      taskId,
      sourceDate,
      ...(current?.movedToYmd ? [current.movedToYmd] : []),
    );
    if (hasHistory) {
      set({ errorMsg: message('error.pastPlan') });
      return false;
    }
    if (durationMinutes == null && clearToNoTarget) {
      const nextPlan = current
        ? {
            ...current,
            baselineDurationMinutes: null,
            durationOverrideMinutes: null,
            ...(current.status === 'skipped'
              ? { status: 'planned' as const, movedToYmd: null }
              : {}),
          }
        : createRoutinePlan({
            routineId: taskId,
            date,
            baselineDurationMinutes: null,
            durationOverrideMinutes: null,
          });
      set({
        plans: [nextPlan, ...get().plans.filter((plan) => plan.id !== nextPlan.id)],
        errorMsg: '',
      });
      persist(() => savePlan(nextPlan), message('error.updatePlan'));
      return true;
    }
    if (durationMinutes == null && current?.status === 'moved') {
      const nextPlan = { ...current, durationOverrideMinutes: null };
      set({
        plans: [nextPlan, ...get().plans.filter((plan) => plan.id !== id)],
        errorMsg: '',
      });
      persist(() => savePlan(nextPlan), message('error.restorePlan'));
      return true;
    }
    if (durationMinutes == null && current) {
      set({ plans: get().plans.filter((plan) => plan.id !== id), errorMsg: '' });
      persist(() => deletePlan(id), message('error.restorePlan'));
      return true;
    }
    if (durationMinutes == null) return true;
    const nextPlan = current
      ? {
          ...current,
          durationOverrideMinutes: durationMinutes,
          ...(current.status === 'skipped'
            ? { status: 'planned' as const, movedToYmd: null }
            : {}),
        }
      : createRoutinePlan({
          routineId: taskId,
          date,
          baselineDurationMinutes: task.durationMinutes,
          durationOverrideMinutes: durationMinutes,
        });
    const nextPlans = [
      nextPlan,
      ...get().plans.filter((plan) => plan.id !== nextPlan.id),
    ];
    set({ plans: nextPlans, errorMsg: '' });
    persist(() => savePlan(nextPlan), message('error.updatePlan'));
    return true;
  },

  skipPlan: ({ taskId, date }) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      set({ errorMsg: message('error.taskNotFound') });
      return false;
    }
    const id = routinePlanId(taskId, date);
    const current = get().plans.find((plan) => plan.id === id);
    if (hasPlanHistory(get(), id, taskId, date)) {
      set({ errorMsg: message('error.pastPlan') });
      return false;
    }
    const nextPlan = createRoutinePlan({
      routineId: taskId,
      date,
      baselineDurationMinutes: current?.baselineDurationMinutes ?? task.durationMinutes,
      durationOverrideMinutes: current?.durationOverrideMinutes,
      status: 'skipped',
      movedToYmd: null,
    });
    set({
      plans: [nextPlan, ...get().plans.filter((plan) => plan.id !== nextPlan.id)],
      errorMsg: '',
    });
    persist(() => savePlan(nextPlan), message('error.skipPlan'));
    return true;
  },

  restorePlan: ({ taskId, date, planId }) => {
    const id = planId ?? routinePlanId(taskId, date);
    const current = get().plans.find((plan) => plan.id === id);
    if (!current) return true;

    const hasHistory = hasPlanHistory(
      get(),
      id,
      taskId,
      current.date,
      ...(current.movedToYmd ? [current.movedToYmd] : []),
    );
    if (hasHistory) {
      set({ errorMsg: message('error.pastPlan') });
      return false;
    }

    if (current.status === 'moved') {
      const nextPlan = { ...current, durationOverrideMinutes: null };
      set({
        plans: [nextPlan, ...get().plans.filter((plan) => plan.id !== id)],
        errorMsg: '',
      });
      persist(() => savePlan(nextPlan), message('error.restorePlan'));
      return true;
    }

    set({ plans: get().plans.filter((plan) => plan.id !== id), errorMsg: '' });
    persist(() => deletePlan(id), message('error.restorePlan'));
    return true;
  },

  movePlan: async ({ taskId, planId, fromDate, destinationDate }) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      set({ errorMsg: message('error.taskNotFound') });
      return false;
    }
    if (!isValidYmd(fromDate) || !isValidYmd(destinationDate)) {
      set({ errorMsg: message('task.validation.invalidDate') });
      return false;
    }
    const sourceId = routinePlanId(taskId, fromDate);
    const current =
      (planId != null ? get().plans.find((plan) => plan.id === planId) : undefined) ??
      get().plans.find((plan) => plan.id === sourceId);
    const sourcePlan =
      current ??
      createRoutinePlan({
        routineId: taskId,
        date: fromDate,
        baselineDurationMinutes: task.durationMinutes,
      });

    if (sourcePlan.routineId !== taskId || sourcePlan.date !== fromDate) {
      set({ errorMsg: message('error.otherRoutinePlan') });
      return false;
    }

    if (sourcePlan.status === 'skipped') {
      set({ errorMsg: message('error.moveSkippedPlan') });
      return false;
    }
    if (
      hasPlanHistory(
        get(),
        sourcePlan.id,
        taskId,
        sourcePlan.date,
        ...(sourcePlan.movedToYmd ? [sourcePlan.movedToYmd] : []),
      )
    ) {
      set({ errorMsg: message('error.pastPlan') });
      return false;
    }

    if (fromDate === destinationDate) {
      if (sourcePlan.status !== 'moved') {
        set({ errorMsg: message('error.sameDate') });
        return false;
      }

      const restoredPlan = {
        ...sourcePlan,
        status: 'planned' as const,
        movedToYmd: null,
      };
      if (restoredPlan.durationOverrideMinutes == null) {
        set({
          plans: get().plans.filter((plan) => plan.id !== sourcePlan.id),
          errorMsg: '',
        });
        persist(() => deletePlan(sourcePlan.id), message('error.restorePlan'));
      } else {
        set({
          plans: [
            restoredPlan,
            ...get().plans.filter((plan) => plan.id !== sourcePlan.id),
          ],
          errorMsg: '',
        });
        persist(() => savePlan(restoredPlan), message('error.restorePlan'));
      }
      return true;
    }

    const conflicts = get().plans.some(
      (plan) =>
        plan.id !== sourcePlan.id &&
        plan.routineId === taskId &&
        (plan.date === destinationDate || plan.movedToYmd === destinationDate),
    );
    if (conflicts) {
      set({
        errorMsg: message('error.dateTaken'),
      });
      return false;
    }

    let hasVirtualDestination = false;
    try {
      hasVirtualDestination = await hasVirtualPlanOnDateWithCore({
        tasks: get().tasks,
        completions: get().completions,
        taskId,
        dateYmd: destinationDate,
      });
    } catch (error) {
      set({
        errorMsg: `${message('error.checkDestination')} ${formatError(error)}`,
      });
      return false;
    }

    if (hasVirtualDestination) {
      set({
        errorMsg: message('error.dateTaken'),
      });
      return false;
    }

    const nextPlan = {
      ...sourcePlan,
      status: 'moved' as const,
      movedToYmd: destinationDate,
    };
    set({
      plans: [nextPlan, ...get().plans.filter((plan) => plan.id !== sourcePlan.id)],
      errorMsg: '',
    });
    persist(() => savePlan(nextPlan), message('error.movePlan'));
    return true;
  },

  createTask: async ({
    title,
    description,
    category,
    durationMinutes,
    scheduledMinute,
    startYmd,
    completionLimit,
    occurrenceLimit,
    customDays,
  }) => {
    try {
      const task = createTaskEntity({
        id: uid(),
        title,
        description,
        category,
        customDays,
        durationMinutes,
        scheduledMinute,
        startYmd,
        completionLimit,
        occurrenceLimit,
        nowIso: new Date().toISOString(),
      });

      if (!(await persist(() => saveTask(task), message('error.saveRoutine')))) return false;
      set((state) => ({ tasks: [task, ...state.tasks], errorMsg: '' }));
      return true;
    } catch (e) {
      set({
        errorMsg: e instanceof Error ? e.message : message('error.createRoutine'),
      });
      return false;
    }
  },

  updateTaskMeta: async ({
    taskId,
    title,
    description,
    category,
    durationMinutes,
    scheduledMinute,
    startYmd,
    completionLimit,
    occurrenceLimit,
    customDays,
  }) => {
    const targetTask = get().tasks.find((task) => task.id === taskId);
    if (!targetTask) {
      set({ errorMsg: message('error.taskNotFound') });
      return false;
    }

    try {
      const nextTask = updateTaskEntity(targetTask, {
        title,
        description,
        category,
        customDays,
        durationMinutes,
        scheduledMinute,
        startYmd,
        completionLimit,
        occurrenceLimit,
      });
      if (!(await persist(() => saveTask(nextTask), message('error.updateRoutine')))) return false;
      set((state) => ({
        tasks: state.tasks.map((task) => task.id === taskId ? nextTask : task),
        errorMsg: '',
      }));
      return true;
    } catch (error) {
      set({
        errorMsg: error instanceof Error ? error.message : message('error.updateRoutine'),
      });
      return false;
    }
  },

  archiveTask: async (taskId) => {
    if (hasOpenTimeEntry(get().timeEntries, taskId)) {
      set({ errorMsg: message('error.archiveRunning') });
      return false;
    }
    if (!(await persist(() => setTaskActive(taskId, false), message('error.archiveRoutine')))) return false;
    set((state) => ({
      tasks: state.tasks.map((task) => task.id === taskId ? { ...task, isActive: false } : task),
      errorMsg: '',
    }));
    return true;
  },

  restoreTask: async (taskId) => {
    if (!(await persist(() => setTaskActive(taskId, true), message('error.restoreRoutine')))) return false;
    set((state) => ({
      tasks: state.tasks.map((task) => task.id === taskId ? { ...task, isActive: true } : task),
      errorMsg: '',
    }));
    return true;
  },

  toggleToday: ({ taskId, today }) =>
    enqueueCompletionToggle(async () => {
      const date = toYmd(today);

      const standalonePlan = get().plans.find(
        (plan) => plan.id === taskId && isStandalonePlan(plan),
      );
      if (standalonePlan) {
        if (
          effectivePlanDate(standalonePlan) !== date ||
          !planIsExecutable(standalonePlan)
        ) {
          set({ errorMsg: message('error.planUnavailableToday') });
          return;
        }

        const completed = !get().completions.some(
          (completion) =>
            completion.taskId === taskId &&
            completion.planId === standalonePlan.id &&
            completion.date === date,
        );
        const nextCompletions = completed
          ? [
              ...get().completions,
              { taskId, planId: standalonePlan.id, date },
            ]
          : get().completions.filter(
              (completion) =>
                !(
                  completion.taskId === taskId &&
                  completion.planId === standalonePlan.id &&
                  completion.date === date
                ),
            );
        set({ completions: nextCompletions, errorMsg: '' });
        persist(
          () => setCompletion(taskId, date, completed, completed ? standalonePlan.id : null),
          message('error.updateCompletion'),
        );
        return;
      }

      try {
        const result = await toggleCompletionWithCore({
          tasks: get().tasks,
          completions: get().completions,
          plans: get().plans,
          taskId,
          date,
        });
        const completed = result.completions.some(
          (completion) => completion.taskId === taskId && completion.date === date,
        );
        const completion = result.completions.find(
          (candidate) => candidate.taskId === taskId && candidate.date === date,
        );
        const planId = completion?.planId ?? routinePlanId(taskId, date);
        const currentPlan = get().plans.find((plan) => plan.id === planId);
        const materializedPlan =
          completed && !currentPlan
            ? createRoutinePlan({
                routineId: taskId,
                date,
                baselineDurationMinutes:
                  get().tasks.find((task) => task.id === taskId)
                    ?.durationMinutes ?? null,
                durationOverrideMinutes: null,
                status: 'planned',
                movedToYmd: null,
              })
            : null;
        const nextPlans = materializedPlan
          ? [materializedPlan, ...get().plans]
          : get().plans;
        const toggledTask = get().tasks.find((task) => task.id === taskId);
        const taskHasOpenSession = hasOpenTimeEntry(get().timeEntries, taskId);
        const autoArchived = result.autoArchived && !taskHasOpenSession;
        const nextTasks =
          autoArchived && toggledTask
            ? get().tasks.map((task) =>
                task.id === taskId ? { ...task, isActive: false } : task,
              )
            : get().tasks;

        if (autoArchived && toggledTask) {
          getNotifier().notify({
            level: 'info',
            message: message('toast.autoArchived', { title: toggledTask.title }),
          });
        }

        const next = {
          tasks: nextTasks,
          completions: result.completions,
          plans: nextPlans,
          timeEntries: get().timeEntries,
          taskDailyMemos: get().taskDailyMemos,
        };

        set({ ...next, errorMsg: '' });
        persist(
          () =>
            Promise.all([
              setCompletion(
                taskId,
                date,
                completed,
                completed ? planId : null,
              ),
              ...(materializedPlan ? [savePlan(materializedPlan)] : []),
              ...(autoArchived
                ? [setTaskActive(taskId, false)]
                : []),
            ]).then(() => undefined),
          message('error.updateCompletion'),
        );
      } catch (error) {
        set({ errorMsg: `${message('error.updateCompletion')} ${formatError(error)}` });
      }
    }),

  setDailyMemo: async ({ taskId, date, text }) => {
    const sameMemo = (item: TaskDailyMemo) => item.taskId === taskId && item.date === date;
    const memo = {
      id: get().taskDailyMemos.find(sameMemo)?.id ?? `${taskId}_${date}`,
      taskId,
      date,
      text: text.trim(),
      updatedAt: new Date().toISOString(),
    };
    if (!(await persist(() => saveTaskDailyMemo(memo), message('error.saveMemo')))) {
      set((state) => ({ failedMemos: [...state.failedMemos.filter((item) => !sameMemo(item)), memo] }));
      return false;
    }
    set((state) => ({
      taskDailyMemos: upsertDailyMemo(state.taskDailyMemos, memo),
      failedMemos: state.failedMemos.filter((item) => !sameMemo(item)),
      errorMsg: '',
    }));
    return true;
  },

  startTimer: ({ taskId, today, sessionId }) =>
    enqueueTimerMutation(async () => {
      const date = toYmd(today);
      const nowIso = new Date().toISOString();

      const entries = get().timeEntries;
      const openEntry = entries.find((entry) => entry.endedAt == null);
      if (openEntry?.taskId === taskId && openEntry.activeStartedAt != null) {
        return { ok: true, changed: false };
      }
      const resuming = openEntry?.taskId === taskId && openEntry.pausedAt != null;

      try {
        const storedTask = get().tasks.find((candidate) => candidate.id === taskId);
        const standalonePlan = get().plans.find(
          (plan) => plan.id === taskId && isStandalonePlan(plan),
        );
        const task =
          storedTask ??
          (standalonePlan
            ? standalonePlanToTask(standalonePlan)
            : null);
        if (!task) throw new Error(message('error.taskNotFound'));
        const sourcePlanId = standalonePlan
          ? standalonePlan.id
          : routinePlanId(taskId, date);
        const sourcePlan = get().plans.find((plan) => plan.id === sourcePlanId);
        if (
          sourcePlan?.status === 'moved' &&
          sourcePlan.movedToYmd !== date
        ) {
          throw new Error(message('error.startMovedPlan'));
        }
        const movedPlan = standalonePlan
          ? undefined
          : get().plans.find(
              (plan) =>
                plan.routineId === taskId &&
                plan.status === 'moved' &&
                plan.movedToYmd === date,
            );
        const existingPlan = movedPlan ?? sourcePlan;
        const executionPlan =
          existingPlan ??
          createRoutinePlan({
            routineId: taskId,
            date,
            baselineDurationMinutes: task.durationMinutes,
          });
        if (
          standalonePlan &&
          !planIsExecutable(standalonePlan)
        ) {
          throw new Error(message('error.planGone'));
        }
        if (standalonePlan && effectivePlanDate(standalonePlan) !== date) {
          throw new Error(message('error.planNotToday'));
        }
        if (executionPlan.status === 'skipped') {
          throw new Error(message('error.startSkippedPlan'));
        }
        if (!existingPlan) {
          await enqueuePersistence(() => savePlan(executionPlan));
          set({ plans: [executionPlan, ...get().plans] });
        }
        if (hasBackend()) {
          const output = await startDesktopSession({
            expectedSessionId: sessionId,
            sessionId: uid(),
            taskId,
            planId: executionPlan.id,
            dateYmd: date,
            startedAt: nowIso,
          });
          latestTimeEntriesSeq += 1;
          set({
            timeEntries: output.timeEntries,
            targetReached: [],
            errorMsg: '',
          });
          return { ok: true, changed: output.changed };
        }
        const nextTimeEntries = resuming
          ? await resumeTimerWithCore({
              timeEntries: entries,
              taskId,
              dateYmd: date,
              resumedAt: nowIso,
            })
          : await startTimerWithCore({
              timeEntries: entries,
              sessionId: uid(),
              taskId,
              planId: executionPlan.id,
              dateYmd: date,
              startedAt: nowIso,
            });
        if (
          !(await persistTimerEntries(nextTimeEntries, message('error.startTimer')))
        ) {
          return { ok: false, changed: false };
        }
        set({ timeEntries: nextTimeEntries, targetReached: [], errorMsg: '' });
        return { ok: true, changed: true };
      } catch (error) {
        set({ errorMsg: `${message('error.startTimer')} ${formatError(error)}` });
        return { ok: false, changed: false };
      }
    }),

  pauseTimer: ({ taskId, today, sessionId }) =>
    enqueueTimerMutation(async () => {
      const date = toYmd(today);
      const nowIso = new Date().toISOString();
      if (hasBackend()) {
        try {
          const output = await pauseDesktopSession({
            sessionId,
            taskId,
            dateYmd: date,
            timestampIso: nowIso,
          });
          latestTimeEntriesSeq += 1;
          set({
            timeEntries: output.timeEntries,
            targetReached: [],
            errorMsg: '',
          });
          return { ok: true, changed: output.changed };
        } catch (error) {
          set({ errorMsg: `${message('error.pauseTimer')} ${formatError(error)}` });
          return { ok: false, changed: false };
        }
      }
      const hasRunningEntry = get().timeEntries.some(
        (entry) =>
          entry.taskId === taskId &&
          entry.endedAt == null &&
          (entry.activeStartedAt != null || entry.pausedAt == null),
      );
      if (!hasRunningEntry) {
        return { ok: false, changed: false };
      }

      try {
        const nextTimeEntries = await pauseTimerWithCore({
          timeEntries: get().timeEntries,
          taskId,
          dateYmd: date,
          pausedAt: nowIso,
        });
        if (
          !(await persistTimerEntries(nextTimeEntries, message('error.pauseTimer')))
        ) {
          return { ok: false, changed: false };
        }
        set({ timeEntries: nextTimeEntries, targetReached: [], errorMsg: '' });
        return { ok: true, changed: true };
      } catch (error) {
        set({ errorMsg: `${message('error.pauseTimer')} ${formatError(error)}` });
        return { ok: false, changed: false };
      }
    }),

  resumeTimer: ({ taskId, today, sessionId }) =>
    enqueueTimerMutation(async () => {
      const date = toYmd(today);
      const nowIso = new Date().toISOString();
      if (hasBackend()) {
        try {
          const output = await resumeDesktopSession({
            sessionId,
            taskId,
            dateYmd: date,
            timestampIso: nowIso,
          });
          latestTimeEntriesSeq += 1;
          set({
            timeEntries: output.timeEntries,
            targetReached: [],
            errorMsg: '',
          });
          return { ok: true, changed: output.changed };
        } catch (error) {
          set({ errorMsg: `${message('error.resumeTimer')} ${formatError(error)}` });
          return { ok: false, changed: false };
        }
      }
      const hasPausedEntry = get().timeEntries.some(
        (entry) =>
          entry.taskId === taskId &&
          entry.endedAt == null &&
          entry.pausedAt != null,
      );
      if (!hasPausedEntry) {
        return { ok: false, changed: false };
      }

      try {
        const nextTimeEntries = await resumeTimerWithCore({
          timeEntries: get().timeEntries,
          taskId,
          dateYmd: date,
          resumedAt: nowIso,
        });
        if (
          !(await persistTimerEntries(nextTimeEntries, message('error.resumeTimer')))
        ) {
          return { ok: false, changed: false };
        }
        set({ timeEntries: nextTimeEntries, targetReached: [], errorMsg: '' });
        return { ok: true, changed: true };
      } catch (error) {
        set({ errorMsg: `${message('error.resumeTimer')} ${formatError(error)}` });
        return { ok: false, changed: false };
      }
    }),

  finishTimer: ({ taskId, today, sessionId }) =>
    enqueueTimerMutation(async () => {
      const date = toYmd(today);
      const nowIso = new Date().toISOString();
      if (hasBackend()) {
        try {
          const output = await finishDesktopSession({
            sessionId,
            taskId,
            dateYmd: date,
            timestampIso: nowIso,
          });
          latestTimeEntriesSeq += 1;
          set({
            timeEntries: output.timeEntries,
            targetReached: [],
            errorMsg: '',
          });
          return { ok: true, changed: output.changed };
        } catch (error) {
          set({ errorMsg: `${message('error.finishTimer')} ${formatError(error)}` });
          return { ok: false, changed: false };
        }
      }
      const hasOpenEntry = get().timeEntries.some(
        (entry) => entry.taskId === taskId && entry.endedAt == null,
      );
      if (!hasOpenEntry) {
        return { ok: false, changed: false };
      }

      try {
        const nextTimeEntries = await stopTimerWithCore({
          timeEntries: get().timeEntries,
          taskId,
          dateYmd: date,
          endedAt: nowIso,
        });
        if (
          !(await persistTimerEntries(nextTimeEntries, message('error.finishTimer')))
        ) {
          return { ok: false, changed: false };
        }
        set({ timeEntries: nextTimeEntries, targetReached: [], errorMsg: '' });
        return { ok: true, changed: true };
      } catch (error) {
        set({ errorMsg: `${message('error.finishTimer')} ${formatError(error)}` });
        return { ok: false, changed: false };
      }
    }),

  shortenSession: (input) =>
    enqueueTimerMutation(async () => {
      try {
        const output = await shortenDesktopSession({
          ...input,
          timestampIso: new Date().toISOString(),
        });
        latestTimeEntriesSeq += 1;
        set({ timeEntries: output.timeEntries, errorMsg: '' });
        return { ok: true, changed: output.changed };
      } catch (error) {
        set({
          errorMsg: `${translate(currentLocale(), 'review.correction.failed')} ${formatError(error)}`,
        });
        return { ok: false, changed: false };
      }
    }),

  checkTargetReached: async () => {
    if (!get().hydrated) return [];

    const nowIso = new Date().toISOString();
    let result: Awaited<ReturnType<typeof getTargetReachedWithCore>>;
    try {
      result = await getTargetReachedWithCore({
        timeEntries: get().timeEntries,
        tasks: get().tasks,
        plans: get().plans,
        nowIso,
      });
    } catch (error) {
      const previous = targetCheckError;
      targetCheckError = `${translate(currentLocale(), 'timer.targetCheckFailed')} ${formatError(error)}`;
      const { errorMsg } = get();
      if (errorMsg === '' || errorMsg === previous) {
        set({ errorMsg: targetCheckError });
      }
      return [];
    }

    set((state) => {
      const errorMsg = state.errorMsg === targetCheckError ? '' : state.errorMsg;
      if (
        state.errorMsg === errorMsg &&
        sameTargetReached(state.targetReached, result.tasks)
      ) {
        return state;
      }
      return { targetReached: result.tasks, errorMsg };
    });
    return result.tasks;
  },
}));
