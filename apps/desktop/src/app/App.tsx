import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { useRestart, type RestartChange } from './restart';
import { isModalOpen } from '../shared/ui/dialogFocus';
import { initializeUpdates } from './desktopUpdateStore';
import { AppSidebar } from './layout/AppSidebar';
import { WebUpdateBar } from '../features/web/WebUpdateBar';
import { ErrorBanner } from './layout/ErrorBanner';
import { UnsavedMemo } from './layout/UnsavedMemo';

import { TodayPage } from './pages/TodayPage';
import { ManagePage } from './pages/ManagePage';
import { SchedulePage } from './pages/SchedulePage';
import { SettingsPage } from './pages/SettingsPage';
import { ReviewPage } from './pages/ReviewPage';
import type { SchedulePlanFocus } from './pages/SchedulePage';
import { OneOffPlanDialog } from '../features/plan/components/OneOffPlanDialog';

import { useAppModel } from './hooks/useAppModel';
import { useTargetReachedTick } from '../features/task/hooks/useTargetReachedTick';
import { useReminderTick } from '../features/reminder/useReminderTick';

import type { Plan, Task } from '../shared/types';

import { ToastHost } from './ui/ToastHost';
import { initNotifier } from './bootstrap/initNotifier';
import { startOfWeekMonday, toYmd } from '../shared/utils/date';
import { LocaleContext } from '../i18n/context';
import { useTimerKeyboardShortcuts } from '../features/task/hooks/useTimerKeyboardShortcuts';
import { CommandPalette } from '../features/quickActions/CommandPalette';
import { useCommandPaletteShortcut } from '../features/quickActions/useCommandPaletteShortcut';
import {
  listenQuickActionsRequested,
  takePendingQuickActionsRequest,
} from '../infrastructure/tauri/desktopShell';
import { platformRuntime } from '../infrastructure/platform';

// NOTE: Initializing outside App prevents re-init on every render.
initNotifier();

function AppShell({ change, children }: { change: RestartChange | null; children: ReactNode }) {
  const { t } = useContext(LocaleContext);
  return (
    <>
      {change && (
        <div role="status" className="fixed inset-0 z-[100] flex items-center justify-center bg-[var(--backdrop)] p-4">
          <p className="rounded-lg bg-[var(--surface-elevated)] p-4 text-sm text-[var(--text-primary)] shadow">
            {t(`common.restarting.${change}`)}
          </p>
        </div>
      )}
      <div inert={change !== null} className="app-shell flex w-screen flex-col-reverse overflow-hidden min-[640px]:flex-row bg-[var(--surface-base)] text-[var(--text-primary)]">
        {children}
      </div>
    </>
  );
}

export default function App() {
  useTargetReachedTick();
  useReminderTick();

  const m = useAppModel();
  const change = useRestart((state) => state.change);
  const { t } = useContext(LocaleContext);
  const [createRoutineOpen, setCreateRoutineOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [schedulePlanFocus, setSchedulePlanFocus] =
    useState<SchedulePlanFocus | null>(null);
  const [reviewRoutineFocus, setReviewRoutineFocus] = useState<string | null>(
    null,
  );
  const [planDialog, setPlanDialog] = useState<
    { plan: Plan } | { date: string } | null
  >(null);
  const openPlanEditor = (planId: string) => {
    const plan = m.plans.find((item) => item.id === planId);
    if (plan) setPlanDialog({ plan });
  };
  const clearSchedulePlanFocus = useCallback(() => {
    setSchedulePlanFocus(null);
  }, []);
  const clearReviewRoutineFocus = useCallback(() => {
    setReviewRoutineFocus(null);
  }, []);

  const openCommandPalette = useCallback(() => {
    if (!isModalOpen()) setCommandPaletteOpen(true);
  }, []);

  const closeCommandPalette = useCallback(() => {
    setCommandPaletteOpen(false);
  }, []);

  useEffect(() => {
    if (!m.hydrated) return;
    if (platformRuntime.isNativeDesktop()) void initializeUpdates();

    let active = true;
    let unlisten: (() => void) | null = null;
    void (async () => {
      const stopListening = await listenQuickActionsRequested(
        () => {
          openCommandPalette();
          void takePendingQuickActionsRequest().catch(() => {});
        },
      );
      if (!active) {
        stopListening();
        return;
      }
      unlisten = stopListening;

      if (await takePendingQuickActionsRequest()) {
        openCommandPalette();
      }
    })().catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, [m.hydrated, openCommandPalette]);

  useCommandPaletteShortcut({
    enabled: m.hydrated && !change,
    isOpen: commandPaletteOpen,
    onOpen: openCommandPalette,
    onClose: closeCommandPalette,
  });

  useTimerKeyboardShortcuts({
    tab: m.tab,
    setTab: m.setTab,
    todayTasks: m.todayTasks,
    taskDayStates: m.taskDayStates,
    runningTaskId: m.runningTaskId,
    onStartTimer: m.handleStartTimer,
    onPauseTimer: m.handleStopTimer,
    onFinishTimer: m.handleFinishTimer,
    t,
    disabled: Boolean(change) || commandPaletteOpen || planDialog != null,
  });

  const scheduleWeekStartYmd = useMemo(() => {
    return toYmd(startOfWeekMonday(m.today));
  }, [m.today]);

  if (!m.hydrated) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--surface-base)] text-xs text-[var(--text-muted)]">
        {t('common.loading')}
      </div>
    );
  }

  const hasRunningSession = m.runningTaskId != null;
  const hasPausedSession = m.openTimerTaskId != null && m.runningTaskId == null;

  return (
    <AppShell change={change}>
      <ToastHost durationMs={2200} />

      <AppSidebar
        tab={m.tab}
        onChange={m.setTab}
        hasRunningSession={hasRunningSession}
        hasPausedSession={hasPausedSession}
        onOpenCommandPalette={openCommandPalette}
      />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={closeCommandPalette}
        tab={m.tab}
        onNavigate={m.setTab}
        todayYmd={m.todayYmd}
        todayTasks={m.todayTasks}
        displayTasks={m.displayTasks}
        taskDayStates={m.taskDayStates}
        runningTaskId={m.runningTaskId}
        openTimerTaskId={m.openTimerTaskId}
        activeTimerPhase={m.activeTimerPhase}
        getMemoText={m.getMemoText}
        onSaveMemo={m.handleSaveDailyMemo}
        onStartTimer={m.handleStartTimer}
        onPauseTimer={m.handlePauseTimer}
        onResumeTimer={m.handleResumeTimer}
        onFinishTimer={m.handleFinishTimer}
        onOpenMiniTimer={m.handleOpenMiniTimer}
        miniTimerAvailable={platformRuntime.isNativeDesktop()}
      />

      {planDialog && (
        <OneOffPlanDialog
          target={planDialog}
          suggestions={m.activitySuggestions}
          externalError={m.errorMsg}
          onClose={() => {
            m.clearError();
            setPlanDialog(null);
          }}
          onSave={m.saveOneOffPlan}
          onDelete={m.deleteOneOffPlan}
        />
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {import.meta.env.VITE_FRILDAY_TARGET === 'web' && <WebUpdateBar />}
        {m.errorMsg && (
          <ErrorBanner message={m.errorMsg} onDismiss={m.clearError} />
        )}
        <UnsavedMemo onSave={m.handleSaveDailyMemo} />

        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {m.tab === 'today' && (
            <TodayPage
              todayYmd={m.todayYmd}
              todayDow={m.todayDow}
              todayTasks={m.todayTasks}
              todayStats={m.todayStats}
              todayTimeTotals={m.todayTimeTotals}
              taskDayStates={m.taskDayStates}
              completions={m.completions}
              timeEntries={m.timeEntries}
              nowIso={m.nowIso}
              runningTaskId={m.runningTaskId}
              openTimerTaskId={m.openTimerTaskId}
              activeTimerTask={m.activeTimerTask}
              activeTimerDate={m.activeTimerDate}
              activeTimerPlannedMinutes={m.activeTimerPlannedMinutes}
              activeTimerPhase={m.activeTimerPhase}
              getMemoText={m.getMemoText}
              onSaveMemo={m.handleSaveDailyMemo}
              onToggleToday={(task: Task) =>
                m.toggleToday({ taskId: task.id, today: m.today })
              }
              onSetPlanDuration={m.setPlanDurationOverride}
              onAddPlan={() => setPlanDialog({ date: m.todayYmd })}
              onCreateRoutine={() => {
                m.setTab('manage');
                setCreateRoutineOpen(true);
              }}
              onEditOneOff={openPlanEditor}
              onSkipPlan={m.skipPlan}
              onRestorePlan={m.restorePlan}
              onArchive={m.handleArchive}
              onError={m.setError}
              onStartTimer={m.handleStartTimer}
              onStopTimer={m.handleStopTimer}
              onPauseTimer={m.handlePauseTimer}
              onResumeTimer={m.handleResumeTimer}
              onFinishTimer={m.handleFinishTimer}
              targetReachedTaskIds={m.targetReachedTaskIds}
              onBackToPlan={m.handleBackToPlan}
              onOpenMiniTimer={
                platformRuntime.isWebClient() ? undefined : m.handleOpenMiniTimer
              }
            />
          )}

          {m.tab === 'manage' && (
            <ManagePage
              tasks={m.manageTasks}
              completions={m.completions}
              todayYmd={m.todayYmd}
              todayDow={m.todayDow}
              manageQuery={m.manageQuery}
              setManageQuery={m.setManageQuery}
              manageCategory={m.manageCategory}
              setManageCategory={m.setManageCategory}
              showArchived={m.showArchived}
              setShowArchived={m.setShowArchived}
              onReset={m.handleResetManage}
              createOpen={createRoutineOpen}
              setCreateOpen={setCreateRoutineOpen}
              saveError={m.errorMsg}
              onCreate={m.handleCreate}
              onUpdateTaskMeta={m.handleUpdateTaskMeta}
              activitySuggestions={m.activitySuggestions}
              onToggleToday={(task: Task) =>
                m.toggleToday({ taskId: task.id, today: m.today })
              }
              onArchive={m.handleArchive}
              onRestore={m.handleRestore}
              onError={m.setError}
              timeEntries={m.timeEntries}
              nowIso={m.nowIso}
              runningTaskId={m.runningTaskId}
              openTimerTaskId={m.openTimerTaskId}
              taskDayStates={m.taskDayStates}
              onStartTimer={m.handleStartTimer}
              onStopTimer={m.handleStopTimer}
              onFinishTimer={m.handleFinishTimer}
              onOpenRoutineAnalytics={(taskId) => {
                setReviewRoutineFocus(taskId);
                m.setTab('review');
              }}
            />
          )}

          {m.tab === 'schedule' && (
            <SchedulePage
              tasks={m.displayTasks}
              completions={m.completions}
              plans={m.plans}
              getMemoText={m.getMemoText}
              weekStartYmd={scheduleWeekStartYmd}
              todayYmd={m.todayYmd}
              onOpenTask={() => m.setTab('manage')}
              onSetPlanDuration={m.setPlanDurationOverride}
              onSkipPlan={m.skipPlan}
              onRestorePlan={m.restorePlan}
              onMovePlan={m.movePlan}
              onAddPlan={(date) => setPlanDialog({ date })}
              onEditOneOff={openPlanEditor}
              dailyCapacityMinutes={m.dailyPlanningCapacityMinutes}
              focusPlan={schedulePlanFocus}
              onPlanFocusHandled={clearSchedulePlanFocus}
            />
          )}

          {m.tab === 'review' && (
            <ReviewPage
              hydrated={m.hydrated}
              tasks={m.tasks}
              plans={m.plans}
              completions={m.completions}
              timeEntries={m.timeEntries}
              nowIso={m.nowIso}
              todayYmd={m.todayYmd}
              initialRoutineId={reviewRoutineFocus}
              onRoutineFocusHandled={clearReviewRoutineFocus}
              onOpenRoutine={(taskId) => {
                const task = m.tasks.find((item) => item.id === taskId);
                if (task) {
                  m.setManageQuery(task.title);
                  m.setShowArchived(!task.isActive);
                  m.setManageCategory('all');
                }
                m.setTab('manage');
              }}
              onShortenSession={m.handleShortenSession}
              onOpenPlan={(taskId, dateYmd) => {
                setSchedulePlanFocus({ taskId, dateYmd });
                m.setTab('schedule');
              }}
            />
          )}

          {m.tab === 'settings' && (
            <SettingsPage
              dailyCapacityMinutes={m.dailyPlanningCapacityMinutes}
              onSetDailyCapacity={m.setDailyPlanningCapacity}
            />
          )}
        </main>
      </div>
    </AppShell>
  );
}
