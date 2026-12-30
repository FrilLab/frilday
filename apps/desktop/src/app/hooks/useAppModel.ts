import { isModalOpen } from '../../shared/ui/dialogFocus';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFrilDayStore } from '../store/useFrilDayStore';
import { dayOfWeek, startOfWeekMonday, toYmd } from '../../shared/utils/date';
import { compareTimeOfDay } from '../../shared/utils/timeOfDay';
import type { Task, TaskDayState } from '../../shared/types';
import type { Tab } from '../layout/HeaderTabs';
import type { CreateTaskInput } from '../../features/task/components/TaskForm';
import type { ActiveTimerPhase } from '../../features/timer/activeTimerModel';
import { useLocale } from '../../i18n/useLocale';
import { getNotifier } from '../di/notifierDI';
import { getDailyMemoText } from '../../domain/memo';
import { buildActivitySuggestions } from '../../domain/activity/activityAutocomplete';
import {
  standalonePlanToTask,
  isStandaloneTask,
} from '../../domain/plan/standalonePlan';
import {
  DEFAULT_DAILY_CAPACITY_MINUTES,
  MAX_DAILY_CAPACITY_MINUTES,
  MIN_DAILY_CAPACITY_MINUTES,
} from '../../domain/schedule/weeklyTimeBudget';
import { platformSettings } from '../../infrastructure/platform';
import {
  listenNavigateTab,
  listenSessionStateChanged,
  openMiniTimer,
} from '../../infrastructure/tauri/desktopShell';
import {
  getCoreStatistics,
  getCoreTimeTotals,
  getRunningTaskIdWithCore,
  getVisibleScheduleSlots,
  type CorePlan,
  type CoreStatistics,
  type CoreTimeTotals,
} from '../../infrastructure/tauri/core';
import { message } from '../../i18n/current';

const EMPTY_STATS: CoreStatistics = {
  week: {
    weekStart: '',
    totalRate: 0,
    weekdayRate: 0,
    weekendRate: 0,
    dailyRate: 0,
    customRate: 0,
  },
  weekRange: { scheduledCount: 0, completedCount: 0, rate: 0 },
  today: { scheduledCount: 0, completedCount: 0, rate: 0 },
  month: { scheduledCount: 0, completedCount: 0, rate: 0 },
  allTime: { scheduledCount: 0, completedCount: 0, rate: 0 },
  todayYmd: '',
  monthStartYmd: '',
  allStartYmd: '',
  weekEndYmd: '',
};

const EMPTY_TIME_TOTALS: CoreTimeTotals = {
  plannedMinutes: 0,
  actualMinutes: 0,
  byTask: [],
};

const DAILY_CAPACITY_SETTING_KEY = 'settings.planning.dailyCapacityMinutes';

function parseDailyCapacity(value: unknown): number {
  return Number.isInteger(value) &&
    (value as number) >= MIN_DAILY_CAPACITY_MINUTES &&
    (value as number) <= MAX_DAILY_CAPACITY_MINUTES
    ? (value as number)
    : DEFAULT_DAILY_CAPACITY_MINUTES;
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) || message('error.unknown');
  } catch {
    return message('error.unknown');
  }
}

function monthStartYmd(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

export function useAppModel() {
  const { t } = useLocale();
  const {
    hydrated,
    tasks,
    completions,
    plans,
    timeEntries,
    taskDailyMemos,
    targetReached,
    errorMsg,
    clearError,
    createTask,
    updateTaskMeta,
    archiveTask,
    restoreTask,
    toggleToday,
    setPlanDurationOverride,
    saveOneOffPlan,
    deleteOneOffPlan,
    skipPlan,
    restorePlan,
    movePlan,
    setDailyMemo,
    startTimer,
    pauseTimer,
    resumeTimer,
    finishTimer,
    shortenSession,
    syncTimeEntriesFromDesktop,
  } = useFrilDayStore();

  const [tab, setTab] = useState<Tab>('today');

  // Toast
  const notifier = getNotifier();

  // Manage controls
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [manageQuery, setManageQuery] = useState<string>('');
  const [manageCategory, setManageCategory] = useState<
    'all' | Task['category']
  >('all');

  // UI clock tick (30s). Used to keep "Today: Xm" increasing without per-item intervals.
  // (role: ui clock iso, type: string)
  const [nowIso, setNowIso] = useState<string>(() => new Date().toISOString());

  useEffect(() => {
    const syncClock = () => {
      setNowIso(new Date().toISOString());
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncClock();
      }
    };
    const id = window.setInterval(syncClock, 30000);
    window.addEventListener('focus', syncClock);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', syncClock);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // Derive "today" from ui clock so day changes (midnight) are reflected.
  const today = useMemo(() => new Date(nowIso), [nowIso]);
  const todayYmd = toYmd(today);
  const todayDow = dayOfWeek(today);
  const weekStartYmd = toYmd(startOfWeekMonday(today));

  const standaloneTasks = useMemo(
    () =>
      plans
        .map((plan) => standalonePlanToTask(plan, t('plan.source.importedEvent')))
        .filter((task): task is Task => task != null),
    [plans, t],
  );
  const displayTasks = useMemo(
    () => [...tasks, ...standaloneTasks],
    [standaloneTasks, tasks],
  );

  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [activeTimerTaskId, setActiveTimerTaskId] = useState<string | null>(
    null,
  );
  const [activeTimerPhase, setActiveTimerPhase] =
    useState<ActiveTimerPhase>('ready');
  const pendingTimerStarts = useRef(new Set<string>());
  const [scheduleSlots, setScheduleSlots] = useState<
    Awaited<ReturnType<typeof getVisibleScheduleSlots>>
  >([]);
  const [statistics, setStatistics] = useState<CoreStatistics>(EMPTY_STATS);
  const [timeTotals, setTimeTotals] =
    useState<CoreTimeTotals>(EMPTY_TIME_TOTALS);
  const [dailyPlanningCapacityMinutes, setDailyPlanningCapacityMinutes] =
    useState(DEFAULT_DAILY_CAPACITY_MINUTES);

  useEffect(() => {
    let current = true;
    void platformSettings
      .get<number>(DAILY_CAPACITY_SETTING_KEY, DEFAULT_DAILY_CAPACITY_MINUTES)
      .then((value) => {
        if (current) setDailyPlanningCapacityMinutes(parseDailyCapacity(value));
      })
      .catch(() => {
        // Keep the transparent default when settings are unavailable.
      });

    return () => {
      current = false;
    };
  }, []);

  const openTimerEntry = useMemo(
    () => timeEntries.find((entry) => entry.endedAt == null) ?? null,
    [timeEntries],
  );
  const openTimerTaskId = openTimerEntry?.taskId ?? null;

  useEffect(() => {
    if (!hydrated) return;
    let current = true;
    void getVisibleScheduleSlots({
      tasks,
      completions,
      plans,
      weekStartYmd,
      includeArchived: true,
    })
      .then((slots) => {
        if (current) setScheduleSlots(slots);
      })
      .catch((error: unknown) => {
        console.error('Failed to calculate schedule with frilday-core', error);
        if (current) setScheduleSlots([]);
      });

    return () => {
      current = false;
    };
  }, [hydrated, tasks, completions, plans, weekStartYmd]);

  useEffect(() => {
    if (!hydrated) return;
    let current = true;
    void getRunningTaskIdWithCore(timeEntries)
      .then((taskId) => {
        if (current) setRunningTaskId(taskId);
      })
      .catch((error: unknown) => {
        console.error('Failed to read running session from frilday-core', error);
        if (current) setRunningTaskId(null);
      });

    return () => {
      current = false;
    };
  }, [hydrated, timeEntries]);

  useEffect(() => {
    if (!hydrated) return;
    let current = true;
    void getCoreStatistics({
      tasks,
      completions,
      plans,
      weekStartYmd,
      todayYmd,
      monthStartYmd: monthStartYmd(todayYmd),
    })
      .then((result) => {
        if (current) setStatistics(result);
      })
      .catch((error: unknown) => {
        console.error('Failed to calculate statistics with frilday-core', error);
        if (current) setStatistics(EMPTY_STATS);
      });

    return () => {
      current = false;
    };
  }, [hydrated, tasks, completions, plans, weekStartYmd, todayYmd]);

  const visibleToday = useMemo(() => {
    const state = new Map<
      string,
      {
        visible: boolean;
        scheduled: boolean;
        completed: boolean;
        completionCount: number;
        plan: CorePlan | null;
      }
    >();
    for (const slot of scheduleSlots) {
      const plan =
        slot.plans.find((candidate) => candidate.effectiveDate === todayYmd) ??
        null;
      state.set(slot.taskId, {
        visible: slot.dates.includes(todayYmd),
        scheduled: slot.dates.includes(todayYmd),
        completed: slot.completedDates.includes(todayYmd),
        completionCount: slot.completionCount,
        plan,
      });
    }
    return state;
  }, [scheduleSlots, todayYmd]);

  const todayTasks = useMemo(() => {
    const filtered = displayTasks.filter((t) => {
      const isOpenTimer = openTimerTaskId === t.id;
      // Keep a recovered running or paused timer visible even if its task was
      // archived, so the open session remains controllable.
      if (isOpenTimer) return true;
      if (!t.isActive) return false;
      const todayPlan = visibleToday.get(t.id)?.plan;
      if (isStandaloneTask(t) && !todayPlan?.executable) return false;
      return (
        visibleToday.get(t.id)?.visible ?? false
      ) || todayPlan?.status === 'skipped';
    });
    return [...filtered].sort((a, b) => {
      const aDone = visibleToday.get(a.id)?.completed ?? false;
      const bDone = visibleToday.get(b.id)?.completed ?? false;
      if (aDone !== bDone) return aDone ? 1 : -1;
      return compareTimeOfDay(
        visibleToday.get(a.id)?.plan?.scheduledMinute ?? a.scheduledMinute,
        visibleToday.get(b.id)?.plan?.scheduledMinute ?? b.scheduledMinute,
      );
    });
  }, [displayTasks, openTimerTaskId, visibleToday]);

  useEffect(() => {
    if (!hydrated) return;
    let current = true;
    void getCoreTimeTotals({
      tasks,
      plans,
      timeEntries,
      dateYmd: todayYmd,
      nowIso,
      taskIds: todayTasks.map((task) => task.id),
    })
      .then((result) => {
        if (current) setTimeTotals(result);
      })
      .catch((error: unknown) => {
        console.error('Failed to calculate time totals with frilday-core', error);
        if (current) setTimeTotals(EMPTY_TIME_TOTALS);
      });

    return () => {
      current = false;
    };
  }, [hydrated, tasks, plans, timeEntries, todayYmd, nowIso, todayTasks]);

  const taskDayStates = useMemo(() => {
    const actualMinutes = new Map(
      timeTotals.byTask.map((entry) => [entry.taskId, entry.actualMinutes]),
    );
    const states = new Map<string, TaskDayState>();
    for (const task of displayTasks) {
      const visible = visibleToday.get(task.id);
      states.set(task.id, {
        scheduled: visible?.scheduled ?? false,
        completed: visible?.completed ?? false,
        completionCount: visible?.completionCount ?? 0,
        actualMinutes: actualMinutes.get(task.id) ?? 0,
        plannedMinutes: visible?.plan
          ? visible.plan.plannedDurationMinutes
          : task.durationMinutes,
        scheduledMinute:
          visible?.plan?.scheduledMinute ?? task.scheduledMinute ?? null,
        planId: visible?.plan?.id ?? null,
        planStatus: visible?.plan?.status ?? null,
        planHasOverride: visible?.plan?.durationOverrideMinutes != null,
      });
    }
    return states;
  }, [displayTasks, timeTotals, visibleToday]);

  const targetReachedTaskIds = useMemo(
    () => new Set(targetReached.map((target) => target.taskId)),
    [targetReached],
  );

  const manageTasks = useMemo(() => {
    const base = showArchived
      ? tasks.filter((t) => !t.isActive)
      : tasks.filter((t) => t.isActive);

    const byCategory =
      manageCategory === 'all'
        ? base
        : base.filter((t) => t.category === manageCategory);

    const q = manageQuery.trim().toLowerCase();
    if (!q) return byCategory;

    return byCategory.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q),
    );
  }, [tasks, showArchived, manageCategory, manageQuery]);

  const activeTimerTask = useMemo(() => {
    if (openTimerTaskId != null) {
      const open = displayTasks.find((task) => task.id === openTimerTaskId);
      if (open) return open;
    }

    if (activeTimerTaskId != null) {
      const selected = displayTasks.find((task) => task.id === activeTimerTaskId);
      if (selected) return selected;
    }

    return null;
  }, [activeTimerTaskId, openTimerTaskId, displayTasks]);

  // A session keeps the tracking day and target it started with, including
  // the finished summary shown after midnight or a time-zone change.
  const timerEntry = useMemo(() => {
    if (openTimerEntry) return openTimerEntry;
    if (activeTimerPhase !== 'finished' || !activeTimerTaskId) return null;
    return timeEntries.reduce<(typeof timeEntries)[number] | null>((last, entry) =>
      entry.taskId === activeTimerTaskId && entry.endedAt &&
        (!last?.endedAt || Date.parse(entry.endedAt) > Date.parse(last.endedAt))
        ? entry : last, null);
  }, [activeTimerPhase, activeTimerTaskId, openTimerEntry, timeEntries]);
  const activeTimerDate = timerEntry?.date ?? todayYmd;
  const activeTimerPlan =
    timerEntry?.planId != null
      ? plans.find((plan) => plan.id === timerEntry.planId) ?? null
      : activeTimerTask
        ? visibleToday.get(activeTimerTask.id)?.plan ?? null
        : null;
  const activeTimerPlannedMinutes: number | null =
    activeTimerPlan != null
      ? activeTimerPlan.durationOverrideMinutes ??
        activeTimerPlan.baselineDurationMinutes
      : activeTimerTask?.durationMinutes ?? null;

  const activitySuggestions = useMemo(
    () => buildActivitySuggestions({ tasks, plans, timeEntries }),
    [tasks, plans, timeEntries],
  );

  // A running or paused session restored from storage is derived directly from
  // openTimerEntry so it remains visible and controllable after app restart.
  const activeTimerPhaseForView: ActiveTimerPhase =
    activeTimerTask == null ? 'ready'
      : openTimerEntry ? (openTimerEntry.pausedAt != null ? 'paused' : 'running')
        : activeTimerPhase === 'finished' ? 'finished' : 'ready';

  const setError = useCallback((msg: string) =>
    useFrilDayStore.setState({ errorMsg: msg }), []);

  const setDailyPlanningCapacity = (minutes: number): boolean => {
    if (
      !Number.isInteger(minutes) ||
      minutes < MIN_DAILY_CAPACITY_MINUTES ||
      minutes > MAX_DAILY_CAPACITY_MINUTES
    ) {
      setError(message('error.capacityRange'));
      return false;
    }

    const previous = dailyPlanningCapacityMinutes;
    setDailyPlanningCapacityMinutes(minutes);
    void platformSettings.set(DAILY_CAPACITY_SETTING_KEY, minutes).catch((error) => {
      setDailyPlanningCapacityMinutes(previous);
      setError(`${message('error.saveCapacity')} ${formatError(error)}`);
    });
    return true;
  };

  // Handlers
  const handleCreate = (input: CreateTaskInput) => {
    const created = createTask(input);
    if (!created) return;
    notifier.notify({
      level: 'success',
      message: t('toast.routineCreated', { title: input.title }),
    });
  };

  const handleUpdateTaskMeta = (input: {
    taskId: string;
    title: string;
    description: string;
    category: Task['category'];
    durationMinutes: number | null;
    scheduledMinute: number | null;
    startYmd: string | null;
    completionLimit: number | null;
    occurrenceLimit: number | null;
    customDays: Task['daysOfWeek'][number][];
  }): boolean => {
    const updated = updateTaskMeta(input);
    if (!updated) return false;
    notifier.notify({
      level: 'success',
      message: t('toast.routineUpdated'),
    });
    return true;
  };

  const handleSaveDailyMemo = (input: {
    taskId: string;
    date: string;
    text: string;
  }) => {
    setDailyMemo(input);
    notifier.notify({
      level: 'info',
      message: t('toast.memoSaved'),
    });
  };

  const getMemoText = (taskId: string, date: string): string =>
    getDailyMemoText(taskDailyMemos, taskId, date);

  const handleArchive = (taskId: string) => {
    archiveTask(taskId);
    // Refused while its timer is open; the store then explains why.
    const archived = useFrilDayStore
      .getState()
      .tasks.some((task) => task.id === taskId && !task.isActive);
    if (archived) {
      notifier.notify({ level: 'info', message: t('toast.routineArchived') });
    }
  };

  const handleRestore = (taskId: string) => {
    restoreTask(taskId);
    setShowArchived(false);
    notifier.notify({
      level: 'success',
      message: t('toast.routineRestored'),
    });
  };

  const handleResetManage = () => {
    setManageQuery('');
    setManageCategory('all');
    setShowArchived(false);
  };

  // 실시간을 위해 today(useMemo) 대신 현재 날짜 받기
  const startTimerForTask = async (
    task: Task,
    message: string,
    options?: { skipSwitchConfirm?: boolean },
  ) => {
    if (pendingTimerStarts.current.has(task.id)) return;

    const currentTask =
      openTimerTaskId != null
        ? displayTasks.find((candidate) => candidate.id === openTimerTaskId) ??
          null
        : activeTimerPhase === 'running'
          ? activeTimerTask
          : null;

    if (currentTask && currentTask.id !== task.id) {
      if (openTimerEntry?.pausedAt != null) {
        setError(
          t('timer.pausedSwitchBlocked', { current: currentTask.title }),
        );
        return;
      }
      if (!options?.skipSwitchConfirm) {
        const shouldSwitch = window.confirm(
          t('timer.switchConfirm', {
            current: currentTask.title,
            next: task.title,
          }),
        );
        if (!shouldSwitch) return;
      }
    }

    const previousTaskId = activeTimerTask?.id ?? openTimerTaskId ?? runningTaskId;
    const previousPhase = activeTimerPhaseForView;
    pendingTimerStarts.current.add(task.id);
    setActiveTimerTaskId(task.id);
    setActiveTimerPhase('running');
    try {
      const result = await startTimer({
        taskId: task.id, today: new Date(), sessionId: openTimerEntry?.id ?? null,
      });
      if (!result.ok) {
        setActiveTimerTaskId(previousTaskId ?? null);
        setActiveTimerPhase(previousTaskId == null ? 'ready' : previousPhase);
        return;
      }

      if (result.changed) {
        notifier.notify({
          level: 'info',
          message,
        });
      }
    } finally {
      pendingTimerStarts.current.delete(task.id);
    }
  };

  const handleStartTimer = (
    task: Task,
    options?: { skipSwitchConfirm?: boolean },
  ) => {
    void startTimerForTask(task, t('toast.timerStarted'), options);
  };

  const handleStopTimer = async (task: Task) => {
    if (openTimerEntry?.taskId !== task.id) return;
    const result = await pauseTimer({
      taskId: task.id, today: new Date(), sessionId: openTimerEntry.id,
    });
    if (result.changed) {
      notifier.notify({
        level: 'info',
        message: t('toast.timerPaused'),
      });
    }
  };

  const handleResumeTimer = async (task: Task) => {
    if (openTimerEntry?.taskId !== task.id) return;
    const result = await resumeTimer({
      taskId: task.id, today: new Date(), sessionId: openTimerEntry.id,
    });
    if (result.changed) {
      notifier.notify({
        level: 'info',
        message: t('toast.timerResumed'),
      });
    }
  };

  const handleShortenSession = async (sessionId: string, minutes: number) => {
    const result = await shortenSession({ sessionId, minutes });
    if (result.ok) {
      notifier.notify({ level: 'info', message: t('toast.sessionCorrected') });
    }
    return result.ok;
  };

  const handleFinishTimer = async (task: Task) => {
    if (openTimerEntry?.taskId !== task.id) return;
    const result = await finishTimer({
      taskId: task.id, today: new Date(), sessionId: openTimerEntry.id,
    });
    if (!result.changed) return;
    setActiveTimerTaskId(task.id);
    setActiveTimerPhase('finished');
    notifier.notify({
      level: 'info',
      message: t('toast.timerFinished'),
    });
  };

  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    let unlistenSession: (() => void) | null = null;
    let unlistenTab: (() => void) | null = null;

    void listenSessionStateChanged((event) => {
      if (!active) return;
      setNowIso(new Date().toISOString());
      void syncTimeEntriesFromDesktop();
      if (event.snapshot.hasOpenSession && event.snapshot.taskId) {
        setActiveTimerTaskId(event.snapshot.taskId);
        setActiveTimerPhase(
          event.snapshot.phase === 'paused' ? 'paused' : 'running',
        );
      } else if (event.lastFinishedTaskId) {
        setActiveTimerTaskId(event.lastFinishedTaskId);
        setActiveTimerPhase('finished');
      } else {
        setActiveTimerPhase((prev) =>
          prev === 'running' || prev === 'paused' ? 'ready' : prev,
        );
      }
    }).then((fn) => {
      if (active) unlistenSession = fn;
      else fn();
    });

    void listenNavigateTab((nextTab) => {
      if (!active || isModalOpen()) return;
      if (
        nextTab === 'today' ||
        nextTab === 'manage' ||
        nextTab === 'schedule' ||
        nextTab === 'review' ||
        nextTab === 'settings'
      ) {
        setTab(nextTab);
      }
    }).then((fn) => {
      if (active) unlistenTab = fn;
      else fn();
    });

    return () => {
      active = false;
      unlistenSession?.();
      unlistenTab?.();
    };
  }, [hydrated, syncTimeEntriesFromDesktop]);

  const handleOpenMiniTimer = () => {
    void openMiniTimer().catch((error: unknown) => {
      setError(`${message('error.openMiniTimer')} ${formatError(error)}`);
    });
  };

  const handleBackToPlan = () => {
    setActiveTimerTaskId(null);
    setActiveTimerPhase('ready');
  };

  return {
    hydrated,
    // raw
    tasks,
    displayTasks,
    completions,
    plans,
    timeEntries,
    taskDailyMemos,
    targetReached,
    errorMsg,

    // time
    today,
    todayYmd,
    todayDow,
    nowIso,
    runningTaskId,
    openTimerTaskId,
    activeTimerTask,
    activeTimerDate,
    activeTimerPlannedMinutes,
    activeTimerPhase: activeTimerPhaseForView,

    // view state
    tab,
    setTab,

    // manage state
    showArchived,
    setShowArchived,
    manageQuery,
    setManageQuery,
    manageCategory,
    setManageCategory,

    // derived
    weekStats: statistics.week,
    todayStats: statistics.today,
    periodStats: statistics,
    todayTimeTotals: timeTotals,
    dailyPlanningCapacityMinutes,
    taskDayStates,
    todayTasks,
    manageTasks,
    activitySuggestions,
    targetReachedTaskIds,
    setPlanDurationOverride,
    saveOneOffPlan,
    deleteOneOffPlan,
    skipPlan,
    restorePlan,
    movePlan,
    setDailyPlanningCapacity,

    // actions
    clearError,
    setError,
    handleCreate,
    handleUpdateTaskMeta,
    toggleToday,
    handleSaveDailyMemo,
    getMemoText,
    handleArchive,
    handleRestore,
    handleResetManage,

    // timer actions (UI용)
    handleStartTimer,
    handleStopTimer,
    handlePauseTimer: handleStopTimer,
    handleResumeTimer,
    handleFinishTimer,
    handleShortenSession,
    handleBackToPlan,
    handleOpenMiniTimer,
  };
}
