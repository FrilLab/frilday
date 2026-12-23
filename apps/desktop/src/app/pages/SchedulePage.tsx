import { useContext, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Plus,
} from 'lucide-react';
import clsx from 'clsx';
import type { Completion, Plan, Task } from '../../shared/types';
import {
  buildWeeklyTimeBudget,
  canAdjustPlanDate,
  totalPlannedMinutes,
  type WeeklyDayBudget,
  type WeeklyPlanItem,
} from '../../domain/schedule/weeklyTimeBudget';
import {
  getVisibleScheduleSlots,
  type CoreScheduleSlot,
} from '../../infrastructure/tauri/core';
import {
  buildWeekDates,
  startOfWeekMonday,
  toYmd,
} from '../../shared/utils/date';
import { LocaleContext } from '../../i18n/context';
import {
  isExternalTask,
  isOneOffTask,
  isStandaloneTask,
} from '../../domain/plan/standalonePlan';
import { PlanSourceBadge } from '../../features/plan/components/PlanSourceBadge';
import { Badge, Button, Dialog, Input } from '../../shared/ui';
import { formatTimeOfDay } from '../../shared/utils/timeOfDay';

type PlanMutation = (input: {
  taskId: string;
  date: string;
  planId?: string;
  durationMinutes: number | null;
}) => boolean | void;

type PlanDateMutation = (input: {
  taskId: string;
  date: string;
  planId?: string;
}) => boolean | void;

type PlanMoveMutation = (input: {
  taskId: string;
  planId: string;
  fromDate: string;
  destinationDate: string;
}) => boolean | void | Promise<boolean | void>;

export type SchedulePlanFocus = {
  taskId: string;
  dateYmd: string;
};

const EMPTY_SCHEDULE_SLOTS: CoreScheduleSlot[] = [];

function formatDuration(
  minutes: number,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const value = Math.max(0, Math.floor(minutes || 0));
  const hours = Math.floor(value / 60);
  const remainder = value % 60;

  if (hours <= 0) return `${value}${t('time.minuteShort')}`;
  if (remainder === 0) return `${hours}${t('time.hourShort')}`;
  return `${hours}${t('time.hourShort')} ${remainder}${t('time.minuteShort')}`;
}

function normalizeWeekStart(ymd: string): string {
  return toYmd(startOfWeekMonday(new Date(`${ymd}T00:00:00`)));
}

function shiftWeekStart(weekStartYmd: string, deltaDays: number): string {
  const date = new Date(`${weekStartYmd}T00:00:00`);
  date.setDate(date.getDate() + deltaDays);
  return normalizeWeekStart(toYmd(date));
}

function mutationSucceeded(result: boolean | void): boolean {
  return result !== false;
}

function PlanDetailDialog(props: {
  item: WeeklyPlanItem | null;
  todayYmd: string;
  onClose: () => void;
  onOpenTask?: (taskId: string) => void;
  onSetPlanDuration?: PlanMutation;
  onSkipPlan?: PlanDateMutation;
  onRestorePlan?: PlanDateMutation;
  onMovePlan?: PlanMoveMutation;
}) {
  const { t } = useContext(LocaleContext);
  const {
    item,
    todayYmd,
    onClose,
    onOpenTask,
    onSetPlanDuration,
    onSkipPlan,
    onRestorePlan,
    onMovePlan,
  } = props;

  const [draft, setDraft] = useState(
    item ? String(item.plan.plannedDurationMinutes) : '',
  );
  const [moveDraft, setMoveDraft] = useState(item ? item.dateYmd : '');
  const [validationError, setValidationError] = useState<string | null>(null);

  if (!item) return null;

  const isSkipped = !item.plan.executable || item.plan.status === 'skipped';
  const isMoved = item.plan.status === 'moved';
  const imported = isExternalTask(item.task);
  const standalone = isStandaloneTask(item.task);
  const canAdjustDate = canAdjustPlanDate(item.dateYmd, todayYmd);
  const editable =
    !standalone &&
    canAdjustDate &&
    Boolean(onSetPlanDuration || onSkipPlan || onRestorePlan || onMovePlan);

  const saveDuration = () => {
    const durationMinutes = Number(draft.trim());
    if (
      !Number.isInteger(durationMinutes) ||
      durationMinutes < 1 ||
      durationMinutes > 720
    ) {
      setValidationError(t('task.validation.durationInvalid'));
      return;
    }

    setValidationError(null);
    if (
      onSetPlanDuration &&
      mutationSucceeded(
        onSetPlanDuration({
          taskId: item.task.id,
          date: item.dateYmd,
          planId: item.plan.id,
          durationMinutes,
        }),
      )
    ) {
      onClose();
    }
  };

  const restore = () => {
    if (
      onRestorePlan &&
      mutationSucceeded(
        onRestorePlan({
          taskId: item.task.id,
          date: item.dateYmd,
          planId: item.plan.id,
        }),
      )
    ) {
      onClose();
    }
  };

  const skip = () => {
    if (
      onSkipPlan &&
      mutationSucceeded(onSkipPlan({ taskId: item.task.id, date: item.dateYmd }))
    ) {
      onClose();
    }
  };

  const move = async () => {
    if (!onMovePlan || !moveDraft) return;
    setValidationError(null);
    const result = await onMovePlan({
      taskId: item.task.id,
      planId: item.plan.id,
      fromDate: item.plan.date,
      destinationDate: moveDraft,
    });
    if (mutationSucceeded(result)) {
      onClose();
    }
  };

  return (
    <Dialog
      open={true}
      onClose={onClose}
      title={item.task.title}
      description={t('schedule.planDate', { date: item.dateYmd })}
      closeLabel={t('common.close')}
      maxWidthClassName="max-w-md"
      footer={
        <>
          {onOpenTask && !standalone && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onClose();
                onOpenTask(item.task.id);
              }}
              className="mr-auto">
              <ExternalLink size={13} aria-hidden="true" />
              {t('schedule.routine')}
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <PlanSourceBadge
            source={item.plan.source ?? item.task.source}
            unavailable={!item.plan.executable}
          />
          {!item.task.isActive && (
            <Badge tone="neutral">{t('common.archived')}</Badge>
          )}
          {isSkipped && <Badge tone="warning">{t('schedule.skipped')}</Badge>}
          {isMoved && <Badge tone="info">{t('schedule.moved')}</Badge>}
          {item.plan.durationOverrideMinutes != null && !isSkipped && (
            <Badge tone="neutral">{t('schedule.override')}</Badge>
          )}
          {item.completed && (
            <Badge tone="neutral">
              <Check size={11} aria-hidden="true" />
              {t('schedule.completed')}
            </Badge>
          )}
        </div>

        {item.memoText && (
          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">
              {t('task.memo')}:
            </span>{' '}
            {item.memoText}
          </div>
        )}

        {imported && (
          <p className="text-xs text-[var(--text-secondary)]">
            {t('plan.source.providerOwnedHint')}
          </p>
        )}

        {!imported && !canAdjustDate && (
          <p className="text-xs text-[var(--text-muted)]">
            {t('schedule.pastReadOnly')}
          </p>
        )}

        {editable && (
          <div className="space-y-4 border-t border-[var(--border-subtle)] pt-3">
            <p className="text-xs text-[var(--text-muted)]">
              {t('schedule.adjustPlanHint')}
            </p>

            {isSkipped ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[var(--status-warning-fg)]">
                  {t('schedule.skipped')}
                </span>
                {onRestorePlan && (
                  <Button variant="primary" size="sm" onClick={restore}>
                    {t('schedule.restorePlan')}
                  </Button>
                )}
              </div>
            ) : (
              <>
                {isMoved && (
                  <p className="text-xs text-[var(--status-info-fg)]">
                    {t('schedule.movedPlanHint')}
                  </p>
                )}

                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
                    {t('task.planned')}
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="number"
                        min={1}
                        max={720}
                        value={draft}
                        onChange={(event) => {
                          setDraft(event.target.value);
                          setValidationError(null);
                        }}
                        className="w-24 text-right tabular-nums"
                        aria-label={t('schedule.plannedDurationFor', {
                          task: item.task.title,
                        })}
                      />
                      <span className="text-xs text-[var(--text-muted)]">
                        {t('time.minuteShort')}
                      </span>
                    </div>
                  </label>

                  {onSetPlanDuration && (
                    <Button variant="primary" size="sm" onClick={saveDuration}>
                      {t('common.save')}
                    </Button>
                  )}
                </div>

                {validationError && (
                  <p
                    className="text-xs text-[var(--status-danger-fg)]"
                    role="alert">
                    {validationError}
                  </p>
                )}

                <div className="flex flex-wrap gap-2">
                  {item.plan.durationOverrideMinutes != null &&
                    onRestorePlan && (
                      <Button variant="secondary" size="sm" onClick={restore}>
                        {t('schedule.restoreRoutinePlan')}
                      </Button>
                    )}
                  {!isMoved && onSkipPlan && (
                    <Button variant="secondary" size="sm" onClick={skip}>
                      {t('schedule.skipPlan')}
                    </Button>
                  )}
                </div>

                {onMovePlan && (
                  <div className="flex flex-wrap items-end gap-2 border-t border-[var(--border-subtle)] pt-3">
                    <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
                      {t('schedule.moveTo')}
                      <Input
                        type="date"
                        min={todayYmd}
                        value={moveDraft}
                        onChange={(event) => {
                          setMoveDraft(event.target.value);
                          setValidationError(null);
                        }}
                        className="w-40 tabular-nums"
                        aria-label={t('schedule.moveTo')}
                      />
                    </label>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void move()}>
                      {t('schedule.movePlan')}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function WeeklySummaryStrip(props: {
  days: WeeklyDayBudget[];
  todayYmd: string;
  onSelectDay: (dateYmd: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { days, todayYmd, onSelectDay, t } = props;
  const peakDayMinutes = Math.max(0, ...days.map((day) => day.plannedMinutes));
  const maxDailyMinutes = Math.max(1, peakDayMinutes);
  const weekTotal = totalPlannedMinutes(days);
  const dailyCapacityMinutes = days[0]?.capacityMinutes ?? 0;
  const activePlanCount = days.reduce(
    (total, day) =>
      total + day.plans.filter((item) => item.plan.executable).length,
    0,
  );
  const plannedDayCount = days.filter((day) => day.plannedMinutes > 0).length;

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-4 py-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="tabular-nums text-base font-semibold text-[var(--text-primary)]">
          {formatDuration(weekTotal, t)}
        </span>
        <span className="tabular-nums text-xs text-[var(--text-secondary)]">
          {t('schedule.weekSummary', {
            days: plannedDayCount,
            plans: activePlanCount,
          })}
        </span>
        <span className="hidden tabular-nums text-xs text-[var(--text-muted)] md:inline">
          ·{' '}
          {t('schedule.capacity', {
            duration: formatDuration(dailyCapacityMinutes, t),
          })}
        </span>
      </div>

      <div
        className="grid w-full grid-cols-7 gap-1 sm:w-auto sm:min-w-[300px] lg:min-w-[360px]"
        aria-label={t('schedule.dailyLoad')}>
        {days.map((day) => {
          const height =
            day.plannedMinutes === 0
              ? 0
              : Math.max(18, Math.round((day.plannedMinutes / maxDailyMinutes) * 100));
          const isToday = day.dateYmd === todayYmd;

          return (
            <button
              key={day.dateYmd}
              type="button"
              onClick={() => onSelectDay(day.dateYmd)}
              title={`${t(`time.day.${day.day}`)} ${day.dateYmd}: ${formatDuration(day.plannedMinutes, t)}`}
              className={clsx(
                'flex flex-col items-center rounded px-1 py-0.5 transition-colors hover:bg-[var(--surface-hover)]',
                isToday && 'bg-[var(--surface-active)]',
              )}>
              <div className="flex h-5 w-full items-end justify-center">
                <div
                  className={clsx(
                    'w-3.5 rounded-t-[2px] transition-[height]',
                    day.overloaded
                      ? 'bg-[var(--status-warning-bar)]'
                      : 'bg-[var(--accent-progress)]',
                  )}
                  style={{ height: `${height}%` }}
                  aria-hidden="true"
                />
              </div>
              <span
                className={clsx(
                  'mt-0.5 text-[10px] leading-tight',
                  isToday
                    ? 'font-semibold text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)]',
                )}>
                {t(`time.day.${day.day}`)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AddPlanButton(props: {
  dateYmd: string;
  onAdd: (dateYmd: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const label = `${props.t('plan.oneOff.add')} — ${props.dateYmd}`;
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-6"
      title={label}
      aria-label={label}
      onClick={() => props.onAdd(props.dateYmd)}>
      <Plus size={13} aria-hidden="true" />
    </Button>
  );
}

function CalendarPlanCard(props: {
  item: WeeklyPlanItem;
  onSelect: (item: WeeklyPlanItem) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { item, onSelect, t } = props;
  const isSkipped = !item.plan.executable || item.plan.status === 'skipped';
  const isMoved = item.plan.status === 'moved';
  const hasOverride = item.plan.durationOverrideMinutes != null && !isSkipped;

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      title={`${item.task.title} · ${formatDuration(item.plan.plannedDurationMinutes, t)}`}
      className={clsx(
        'w-full rounded-md border px-2 py-1.5 text-left transition-colors',
        isSkipped
          ? 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] opacity-80'
          : 'border-[var(--border-subtle)] bg-[var(--surface-base)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-subtle)]',
      )}>
      {item.plan.scheduledMinute != null && (
        <div className="tabular-nums text-[11px] text-[var(--text-secondary)]">
          {formatTimeOfDay(item.plan.scheduledMinute)}
        </div>
      )}
      <div className="line-clamp-2 text-xs font-medium leading-snug text-[var(--text-primary)]">
        {item.task.title}
      </div>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-1">
        <span
          className={clsx(
            'tabular-nums text-[11px] font-medium',
            isSkipped
              ? 'text-[var(--text-muted)] line-through'
              : 'text-[var(--text-secondary)]',
          )}>
          {formatDuration(item.plan.plannedDurationMinutes, t)}
        </span>

        <div className="flex items-center gap-1">
          {item.completed && (
            <span
              className="inline-flex size-4 items-center justify-center rounded-full bg-[var(--surface-active)] text-[var(--text-primary)]"
              title={t('schedule.completed')}
              aria-label={t('schedule.completed')}>
              <Check size={10} aria-hidden="true" />
            </span>
          )}
          {isSkipped && (
            <span className="text-[10px] font-medium text-[var(--status-warning-fg)]">
              {t('schedule.skipped')}
            </span>
          )}
          {isMoved && (
            <span className="text-[10px] font-medium text-[var(--status-info-fg)]">
              {t('schedule.moved')}
            </span>
          )}
          {hasOverride && (
            <span
              className="size-1.5 rounded-full bg-[var(--accent-progress)]"
              title={t('schedule.override')}
            />
          )}
        </div>
      </div>

      {item.plan.source?.kind === 'externalCalendar' && (
        <div className="mt-1">
          <PlanSourceBadge
            source={item.plan.source}
            unavailable={!item.plan.executable}
          />
        </div>
      )}
    </button>
  );
}

export function SchedulePage(props: {
  tasks: Task[];
  completions: Completion[];
  plans: Plan[];
  weekStartYmd: string;
  todayYmd: string;
  getMemoText?: (taskId: string, date: string) => string;
  onOpenTask?: (taskId: string) => void;
  onSetPlanDuration?: PlanMutation;
  onSkipPlan?: PlanDateMutation;
  onRestorePlan?: PlanDateMutation;
  onMovePlan?: PlanMoveMutation;
  onAddPlan: (dateYmd: string) => void;
  onEditOneOff: (planId: string) => void;
  dailyCapacityMinutes?: number;
  focusPlan?: SchedulePlanFocus | null;
  onPlanFocusHandled?: () => void;
}) {
  const { t } = useContext(LocaleContext);
  const {
    tasks,
    completions,
    plans,
    weekStartYmd,
    todayYmd,
    getMemoText,
    onOpenTask,
    onSetPlanDuration,
    onSkipPlan,
    onRestorePlan,
    onMovePlan,
    onAddPlan,
    onEditOneOff,
    dailyCapacityMinutes,
    focusPlan,
    onPlanFocusHandled,
  } = props;

  const currentWeekStartYmd = useMemo(
    () => normalizeWeekStart(weekStartYmd),
    [weekStartYmd],
  );
  const [selectedWeek, setSelectedWeek] = useState<{
    baseWeekStartYmd: string;
    weekStartYmd: string;
  } | null>(() =>
    focusPlan
      ? {
          baseWeekStartYmd: normalizeWeekStart(weekStartYmd),
          weekStartYmd: normalizeWeekStart(focusPlan.dateYmd),
        }
      : null,
  );
  const [activeItemKey, setActiveItemKey] = useState<string | null>(null);

  const displayWeekStartYmd =
    selectedWeek?.baseWeekStartYmd === currentWeekStartYmd
      ? selectedWeek.weekStartYmd
      : currentWeekStartYmd;

  const shiftDisplayedWeek = (deltaDays: number) => {
    setSelectedWeek((previous) => {
      const currentDisplay =
        previous?.baseWeekStartYmd === currentWeekStartYmd
          ? previous.weekStartYmd
          : currentWeekStartYmd;
      return {
        baseWeekStartYmd: currentWeekStartYmd,
        weekStartYmd: shiftWeekStart(currentDisplay, deltaDays),
      };
    });
  };

  const normalizedWeekStartYmd = useMemo(
    () => normalizeWeekStart(displayWeekStartYmd),
    [displayWeekStartYmd],
  );
  const [scheduleSlotsState, setScheduleSlotsState] = useState<{
    weekStartYmd: string;
    slots: CoreScheduleSlot[];
  } | null>(null);

  useEffect(() => {
    let current = true;
    void getVisibleScheduleSlots({
      tasks: tasks.filter((task) => !isStandaloneTask(task)),
      completions,
      plans,
      weekStartYmd: normalizedWeekStartYmd,
      includeArchived: true,
    })
      .then((slots) => {
        if (current) {
          setScheduleSlotsState({
            weekStartYmd: normalizedWeekStartYmd,
            slots,
          });
        }
      })
      .catch((error: unknown) => {
        console.error('Failed to calculate schedule with frilday-core', error);
        if (current) {
          setScheduleSlotsState({
            weekStartYmd: normalizedWeekStartYmd,
            slots: [],
          });
        }
      });

    return () => {
      current = false;
    };
  }, [tasks, completions, plans, normalizedWeekStartYmd]);

  const scheduleSlots = useMemo(
    () =>
      scheduleSlotsState?.weekStartYmd === normalizedWeekStartYmd
        ? scheduleSlotsState.slots
        : EMPTY_SCHEDULE_SLOTS,
    [scheduleSlotsState, normalizedWeekStartYmd],
  );
  const scheduleSlotsLoaded =
    scheduleSlotsState?.weekStartYmd === normalizedWeekStartYmd;

  const weekDates = useMemo(
    () => buildWeekDates(normalizedWeekStartYmd),
    [normalizedWeekStartYmd],
  );
  const days = useMemo(
    () =>
      buildWeeklyTimeBudget({
        tasks,
        scheduleSlots,
        weekDates,
        completions,
        getMemoText,
        dailyCapacityMinutes,
      }),
    [
      tasks,
      scheduleSlots,
      weekDates,
      completions,
      getMemoText,
      dailyCapacityMinutes,
    ],
  );
  const weekEndYmd = weekDates[6] ?? normalizedWeekStartYmd;

  const focusedItem = useMemo(() => {
    if (!focusPlan || !scheduleSlotsLoaded) return null;
    for (const day of days) {
      for (const item of day.plans) {
        if (
          item.task.id === focusPlan.taskId &&
          item.dateYmd === focusPlan.dateYmd
        ) {
          return item;
        }
      }
    }
    return null;
  }, [days, focusPlan, scheduleSlotsLoaded]);

  const activeItem = useMemo(() => {
    if (focusedItem) return focusedItem;
    if (!activeItemKey) return null;
    for (const day of days) {
      for (const item of day.plans) {
        const key = `${item.task.id}:${item.plan.id}:${item.dateYmd}`;
        if (key === activeItemKey) return item;
      }
    }
    return null;
  }, [activeItemKey, days, focusedItem]);
  const activeItemKeyForDialog = focusedItem
    ? `${focusedItem.task.id}:${focusedItem.plan.id}:${focusedItem.dateYmd}`
    : activeItemKey;

  useEffect(() => {
    if (focusPlan && scheduleSlotsLoaded && !focusedItem) {
      onPlanFocusHandled?.();
    }
  }, [focusPlan, focusedItem, onPlanFocusHandled, scheduleSlotsLoaded]);

  const openPlanItem = (item: WeeklyPlanItem) => {
    if (
      isOneOffTask(item.task) &&
      !item.completed &&
      canAdjustPlanDate(item.dateYmd, todayYmd)
    ) {
      onEditOneOff(item.plan.id);
      return;
    }
    setActiveItemKey(`${item.task.id}:${item.plan.id}:${item.dateYmd}`);
  };

  const scrollToAgendaDay = (dateYmd: string) => {
    const el = document.getElementById(`agenda-day-${dateYmd}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Header Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
            {t('common.schedule')}
          </h1>
          <span className="truncate tabular-nums text-xs text-[var(--text-muted)]">
            {t('schedule.weekRange', {
              start: normalizedWeekStartYmd,
              end: weekEndYmd,
            })}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="primary"
            size="xs"
            className="mr-1"
            aria-label={t('plan.oneOff.add')}
            onClick={() => onAddPlan(todayYmd)}>
            <Plus size={13} aria-hidden="true" />
            <span className="hidden min-[640px]:inline">{t('plan.oneOff.add')}</span>
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => shiftDisplayedWeek(-7)}
            aria-label={t('schedule.prevWeek')}>
            <ChevronLeft size={13} aria-hidden="true" />
            <span className="hidden sm:inline">{t('schedule.prevWeek')}</span>
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => setSelectedWeek(null)}>
            {t('schedule.thisWeek')}
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => shiftDisplayedWeek(7)}
            aria-label={t('schedule.nextWeek')}>
            <span className="hidden sm:inline">{t('schedule.nextWeek')}</span>
            <ChevronRight size={13} aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* Compact Weekly Summary */}
      <WeeklySummaryStrip
        days={days}
        todayYmd={todayYmd}
        onSelectDay={scrollToAgendaDay}
        t={t}
      />

      {/* Wide desktop: 7-column weekly calendar */}
      <div className="hidden min-h-0 min-w-0 flex-1 grid-cols-7 divide-x divide-[var(--border-subtle)] overflow-hidden lg:grid">
        {days.map((day) => {
          const isToday = day.dateYmd === todayYmd;
          const shortDate = day.dateYmd.slice(5);

          return (
            <section
              key={day.dateYmd}
              aria-label={`${t(`time.day.${day.day}`)} ${day.dateYmd}`}
              className="flex min-h-0 min-w-0 flex-col overflow-hidden">
              <div
                className={clsx(
                  'shrink-0 border-b border-[var(--border-subtle)] px-2.5 py-2',
                  isToday
                    ? 'bg-[var(--surface-active)]'
                    : 'bg-[var(--surface-subtle)]',
                )}>
                <div className="flex items-center justify-between gap-1">
                  <div className="flex min-w-0 items-baseline gap-1.5">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {t(`time.day.${day.day}`)}
                    </span>
                    <time
                      dateTime={day.dateYmd}
                      className="tabular-nums text-[11px] text-[var(--text-muted)]">
                      {shortDate}
                    </time>
                  </div>
                  {day.overloaded && (
                    <span
                      title={t('schedule.highLoad', {
                        planned: formatDuration(day.plannedMinutes, t),
                        capacity: formatDuration(day.capacityMinutes, t),
                      })}
                      aria-label={t('schedule.highLoad', {
                        planned: formatDuration(day.plannedMinutes, t),
                        capacity: formatDuration(day.capacityMinutes, t),
                      })}
                      className="inline-flex shrink-0 text-[var(--status-warning-fg)]">
                      <AlertTriangle size={13} aria-hidden="true" />
                    </span>
                  )}
                </div>

                <div className="mt-0.5 flex h-6 items-center justify-between gap-1">
                  <span className="tabular-nums text-xs font-medium text-[var(--text-secondary)]">
                    {formatDuration(day.plannedMinutes, t)}
                  </span>
                  {canAdjustPlanDate(day.dateYmd, todayYmd) && (
                    <AddPlanButton dateYmd={day.dateYmd} onAdd={onAddPlan} t={t} />
                  )}
                </div>
              </div>

              <div className="scroll-region min-h-0 flex-1 space-y-1.5 overflow-y-auto p-1.5">
                {day.plans.length === 0 ? (
                  <p className="px-1 py-4 text-center text-[11px] text-[var(--text-muted)]">
                    —
                  </p>
                ) : (
                  day.plans.map((item) => (
                    <CalendarPlanCard
                      key={`${item.task.id}:${item.plan.id}:${item.dateYmd}`}
                      item={item}
                      onSelect={openPlanItem}
                      t={t}
                    />
                  ))
                )}
              </div>
            </section>
          );
        })}
      </div>

      {/* Narrow window: single-column Agenda layout */}
      <div className="scroll-region min-h-0 min-w-0 flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)] lg:hidden">
        {days.map((day) => {
          const isToday = day.dateYmd === todayYmd;

          return (
            <section
              key={day.dateYmd}
              id={`agenda-day-${day.dateYmd}`}
              aria-label={`${t(`time.day.${day.day}`)} ${day.dateYmd}`}>
              <div
                className={clsx(
                  'sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-1.5',
                  isToday
                    ? 'bg-[var(--surface-active)]'
                    : 'bg-[var(--surface-subtle)]',
                )}>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    {t(`time.day.${day.day}`)}
                  </span>
                  <time
                    dateTime={day.dateYmd}
                    className="tabular-nums text-xs text-[var(--text-muted)]">
                    {day.dateYmd}
                  </time>
                  {isToday && <Badge tone="info">{t('common.today')}</Badge>}
                  {day.overloaded && (
                    <Badge tone="warning">
                      <AlertTriangle size={11} aria-hidden="true" />
                      {formatDuration(day.plannedMinutes, t)} /{' '}
                      {formatDuration(day.capacityMinutes, t)}
                    </Badge>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <span className="tabular-nums text-xs font-medium text-[var(--text-secondary)]">
                    {formatDuration(day.plannedMinutes, t)}
                  </span>
                  {canAdjustPlanDate(day.dateYmd, todayYmd) && (
                    <AddPlanButton dateYmd={day.dateYmd} onAdd={onAddPlan} t={t} />
                  )}
                </div>
              </div>

              {day.plans.length === 0 ? (
                <div className="px-4 py-2.5 text-xs text-[var(--text-muted)]">
                  {t('schedule.noPlansForDay')}
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {day.plans.map((item) => {
                    const isSkipped =
                      !item.plan.executable || item.plan.status === 'skipped';
                    const isMoved = item.plan.status === 'moved';
                    const imported = isExternalTask(item.task);
                    const canAdjust =
                      !imported && canAdjustPlanDate(item.dateYmd, todayYmd);

                    return (
                      <div
                        key={`${item.task.id}:${item.plan.id}:${item.dateYmd}`}
                        className={clsx(
                          'flex items-center justify-between gap-3 px-4 py-2 transition-colors hover:bg-[var(--surface-subtle)]',
                          isSkipped && 'opacity-75',
                        )}>
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            {item.plan.scheduledMinute != null && (
                              <span className="shrink-0 tabular-nums text-xs text-[var(--text-secondary)]">
                                {formatTimeOfDay(item.plan.scheduledMinute)}
                              </span>
                            )}
                            <span
                              title={item.task.title}
                              className="min-w-0 truncate text-sm font-medium text-[var(--text-primary)]">
                              {item.task.title}
                            </span>
                            <PlanSourceBadge
                              source={item.plan.source ?? item.task.source}
                              unavailable={!item.plan.executable}
                            />
                            {isSkipped && (
                              <Badge tone="warning">
                                {t('schedule.skipped')}
                              </Badge>
                            )}
                            {isMoved && (
                              <Badge tone="info">{t('schedule.moved')}</Badge>
                            )}
                            {item.plan.durationOverrideMinutes != null &&
                              !isSkipped && (
                                <Badge tone="neutral">
                                  {t('schedule.override')}
                                </Badge>
                              )}
                            {item.completed && (
                              <Badge tone="neutral">
                                <Check size={11} aria-hidden="true" />
                                {t('schedule.completed')}
                              </Badge>
                            )}
                          </div>
                          {item.memoText && (
                            <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                              {item.memoText}
                            </p>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span
                            className={clsx(
                              'tabular-nums text-xs font-medium',
                              isSkipped
                                ? 'text-[var(--text-muted)] line-through'
                                : 'text-[var(--text-secondary)]',
                            )}>
                            {formatDuration(
                              item.plan.plannedDurationMinutes,
                              t,
                            )}
                          </span>
                          <Button
                            variant="secondary"
                            size="xs"
                            onClick={() => openPlanItem(item)}>
                            {canAdjust
                              ? t('schedule.adjustPlan')
                              : t('schedule.routine')}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Accessible Plan Adjustment Dialog */}
      <PlanDetailDialog
        key={activeItemKeyForDialog ?? 'closed'}
        item={activeItem}
        todayYmd={todayYmd}
        onClose={() => {
          setActiveItemKey(null);
          if (focusPlan) onPlanFocusHandled?.();
        }}
        onOpenTask={onOpenTask}
        onSetPlanDuration={onSetPlanDuration}
        onSkipPlan={onSkipPlan}
        onRestorePlan={onRestorePlan}
        onMovePlan={onMovePlan}
      />
    </div>
  );
}
