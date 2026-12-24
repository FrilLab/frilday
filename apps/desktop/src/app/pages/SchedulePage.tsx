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
  isValidYmd,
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
import { planSourceName } from '../../features/plan/planSource';
import { localPlanSource } from '../../domain/plan/plan';
import { Badge, Button, Dialog, Input } from '../../shared/ui';
import { formatTimeOfDay } from '../../shared/utils/timeOfDay';

type PlanMutation = (input: {
  taskId: string;
  date: string;
  planId?: string;
  durationMinutes: number | null;
  clearToNoTarget?: boolean;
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
  return toYmd(startOfWeekMonday(new Date(`${ymd}T12:00:00`)));
}

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const date = new Date(y, m - 1, d, 12);
  date.setDate(date.getDate() + deltaDays);
  return toYmd(date);
}

function shiftMonthYmd(ymd: string, deltaMonths: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const targetMonthIndex = m - 1 + deltaMonths;
  const firstOfTarget = new Date(y, targetMonthIndex, 1, 12);
  const lastDay = new Date(
    firstOfTarget.getFullYear(),
    firstOfTarget.getMonth() + 1,
    0,
    12,
  ).getDate();
  return toYmd(
    new Date(
      firstOfTarget.getFullYear(),
      firstOfTarget.getMonth(),
      Math.min(d, lastDay),
      12,
    ),
  );
}

function formatMonthLabel(ymd: string, locale: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
  }).format(new Date(y, m - 1, d, 12));
}

function formatFullDayLabel(ymd: string, locale: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(new Date(y, m - 1, d, 12));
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

  const [noTarget, setNoTarget] = useState(
    item ? item.plan.plannedDurationMinutes == null : false,
  );
  const [draft, setDraft] = useState(
    item ? String(item.plan.plannedDurationMinutes ?? 30) : '',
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
    if (noTarget) {
      setValidationError(null);
      if (
        onSetPlanDuration &&
        mutationSucceeded(
          onSetPlanDuration({
            taskId: item.task.id,
            date: item.dateYmd,
            planId: item.plan.id,
            durationMinutes: null,
            clearToNoTarget: true,
          }),
        )
      ) {
        onClose();
      }
      return;
    }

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
            {t('plan.source.providerOwnedHint', {
              provider: planSourceName(
                item.plan.source ?? item.task.source ?? localPlanSource,
                t,
              ),
            })}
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

                <div className="space-y-2">
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
                      {t('task.planned')}
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="number"
                          min={1}
                          max={720}
                          disabled={noTarget}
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

                  <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={noTarget}
                      onChange={(event) => {
                        setNoTarget(event.target.checked);
                        setValidationError(null);
                      }}
                    />
                    {t('task.noTargetDuration')}
                  </label>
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

function WeeklyDateSelector(props: {
  days: WeeklyDayBudget[];
  selectedDateYmd: string;
  todayYmd: string;
  onSelectDate: (dateYmd: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { days, selectedDateYmd, todayYmd, onSelectDate, t } = props;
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

  const handleKeyDown = (event: React.KeyboardEvent, index: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      const next = days[(index + 1) % days.length];
      if (next) onSelectDate(next.dateYmd);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev = days[(index - 1 + days.length) % days.length];
      if (prev) onSelectDate(prev.dateYmd);
    }
  };

  return (
    <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-4 py-2.5">
      <div className="mx-auto w-full max-w-4xl">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="tabular-nums font-semibold text-[var(--text-primary)]">
              {formatDuration(weekTotal, t)}
            </span>
            <span className="tabular-nums text-[var(--text-secondary)]">
              {t('schedule.weekSummary', {
                days: plannedDayCount,
                plans: activePlanCount,
              })}
            </span>
          </div>
          <span className="tabular-nums text-[var(--text-muted)]">
            {t('schedule.capacity', {
              duration: formatDuration(dailyCapacityMinutes, t),
            })}
          </span>
        </div>

        <div
          role="tablist"
          aria-label={t('schedule.weekDays')}
          className="grid grid-cols-7 gap-1 sm:gap-1.5">
          {days.map((day, index) => {
            const isSelected = day.dateYmd === selectedDateYmd;
            const isToday = day.dateYmd === todayYmd;
            const dayNum = Number(day.dateYmd.slice(8, 10));
            const loadRatio =
              day.plannedMinutes === 0
                ? 0
                : Math.max(
                    16,
                    Math.round((day.plannedMinutes / maxDailyMinutes) * 100),
                  );

            return (
              <button
                key={day.dateYmd}
                type="button"
                role="tab"
                data-schedule-day={day.day}
                data-schedule-date={day.dateYmd}
                aria-selected={isSelected}
                aria-label={`${t(`time.day.${day.day}`)} ${day.dateYmd}, ${formatDuration(day.plannedMinutes, t)}`}
                onClick={() => onSelectDate(day.dateYmd)}
                onKeyDown={(event) => handleKeyDown(event, index)}
                className={clsx(
                  'flex flex-col items-center rounded-md border px-1 py-2 transition-colors motion-reduce:transition-none sm:px-2',
                  isSelected
                    ? 'border-[var(--border-strong)] bg-[var(--surface-base)] text-[var(--text-primary)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                )}>
                <span className="text-[11px] font-medium leading-none">
                  {t(`time.day.${day.day}`)}
                </span>
                <span
                  className={clsx(
                    'mt-1 flex size-6 items-center justify-center rounded-full tabular-nums text-xs font-semibold leading-none',
                    isToday && isSelected
                      ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                      : isToday
                        ? 'border border-[var(--border-strong)] text-[var(--text-primary)]'
                        : 'text-[var(--text-primary)]',
                  )}>
                  {dayNum}
                </span>
                <span className="mt-1 hidden tabular-nums text-[10px] leading-none text-[var(--text-muted)] sm:inline">
                  {day.plannedMinutes > 0
                    ? formatDuration(day.plannedMinutes, t)
                    : '—'}
                </span>
                <div className="mt-1.5 h-1 w-full max-w-10 overflow-hidden rounded-full bg-[var(--accent-track)]">
                  {loadRatio > 0 && (
                    <div
                      className={clsx(
                        'h-full rounded-full transition-[width] motion-reduce:transition-none',
                        day.overloaded
                          ? 'bg-[var(--status-warning-bar)]'
                          : 'bg-[var(--accent-progress)]',
                      )}
                      style={{ width: `${loadRatio}%` }}
                      aria-hidden="true"
                    />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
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
  const { locale, t } = useContext(LocaleContext);
  const {
    tasks,
    completions,
    plans,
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

  // Defaults to the current local date (or deep-linked focusPlan date).
  const [selectedDateYmd, setSelectedDateYmd] = useState<string>(
    () => focusPlan?.dateYmd ?? todayYmd,
  );
  const [activeItemKey, setActiveItemKey] = useState<string | null>(null);

  const effectiveSelectedDateYmd = focusPlan?.dateYmd ?? selectedDateYmd;

  const normalizedWeekStartYmd = useMemo(
    () => normalizeWeekStart(effectiveSelectedDateYmd),
    [effectiveSelectedDateYmd],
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

  const selectedDay =
    days.find((day) => day.dateYmd === effectiveSelectedDateYmd) ?? days[0];

  const selectDate = (nextDateYmd: string) => {
    if (!isValidYmd(nextDateYmd)) return;
    if (focusPlan) onPlanFocusHandled?.();
    setSelectedDateYmd(nextDateYmd);
  };

  const shiftWeek = (deltaDays: number) => {
    selectDate(shiftDateYmd(effectiveSelectedDateYmd, deltaDays));
  };

  const shiftMonth = (deltaMonths: number) => {
    selectDate(shiftMonthYmd(effectiveSelectedDateYmd, deltaMonths));
  };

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

  const selectedDayIsToday = selectedDay?.dateYmd === todayYmd;
  const canAddOnSelectedDay =
    selectedDay != null && canAdjustPlanDate(selectedDay.dateYmd, todayYmd);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Header Bar: Month/date navigation + Week navigation */}
      <header className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
            {t('common.schedule')}
          </h1>
          <span className="hidden h-3.5 w-px bg-[var(--border-default)] sm:block" aria-hidden="true" />
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              onClick={() => shiftMonth(-1)}
              aria-label={t('schedule.prevMonth')}
              title={t('schedule.prevMonth')}>
              <ChevronLeft size={14} aria-hidden="true" />
            </Button>
            <span className="min-w-0 truncate text-xs font-medium text-[var(--text-secondary)]">
              {formatMonthLabel(effectiveSelectedDateYmd, locale)}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              onClick={() => shiftMonth(1)}
              aria-label={t('schedule.nextMonth')}
              title={t('schedule.nextMonth')}>
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
          <input
            type="date"
            value={effectiveSelectedDateYmd}
            onChange={(event) => selectDate(event.target.value)}
            aria-label={t('schedule.jumpToDate')}
            className="hidden h-7 rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 tabular-nums text-xs text-[var(--text-primary)] sm:block"
          />
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="secondary"
            size="xs"
            onClick={() => shiftWeek(-7)}
            aria-label={t('schedule.prevWeek')}>
            <ChevronLeft size={13} aria-hidden="true" />
            <span className="hidden sm:inline">{t('schedule.prevWeek')}</span>
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => selectDate(todayYmd)}>
            {t('schedule.thisWeek')}
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => shiftWeek(7)}
            aria-label={t('schedule.nextWeek')}>
            <span className="hidden sm:inline">{t('schedule.nextWeek')}</span>
            <ChevronRight size={13} aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* Compact, persistent weekly date selector (Mon–Sun) */}
      <WeeklyDateSelector
        days={days}
        selectedDateYmd={effectiveSelectedDateYmd}
        todayYmd={todayYmd}
        onSelectDate={selectDate}
        t={t}
      />

      {/* Selected Day's Detailed Schedule Only */}
      {selectedDay && (
        <section
          role="tabpanel"
          aria-label={`${t(`time.day.${selectedDay.day}`)} ${selectedDay.dateYmd}`}
          className="scroll-region min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-4xl px-4 py-4 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  {formatFullDayLabel(selectedDay.dateYmd, locale)}
                </h2>
                {selectedDayIsToday && (
                  <Badge tone="info">{t('common.today')}</Badge>
                )}
                {selectedDay.overloaded && (
                  <Badge tone="warning">
                    <AlertTriangle size={11} aria-hidden="true" />
                    {formatDuration(selectedDay.plannedMinutes, t)} /{' '}
                    {formatDuration(selectedDay.capacityMinutes, t)}
                  </Badge>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <span className="tabular-nums text-xs font-medium text-[var(--text-secondary)]">
                  {formatDuration(selectedDay.plannedMinutes, t)}
                </span>
                <input
                  type="date"
                  value={effectiveSelectedDateYmd}
                  onChange={(event) => selectDate(event.target.value)}
                  aria-label={t('schedule.jumpToDate')}
                  className="h-7 rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 tabular-nums text-xs text-[var(--text-primary)] sm:hidden"
                />
                {canAddOnSelectedDay && (
                  <Button
                    variant="primary"
                    size="xs"
                    onClick={() => onAddPlan(selectedDay.dateYmd)}>
                    <Plus size={13} aria-hidden="true" />
                    {t('plan.oneOff.add')}
                  </Button>
                )}
              </div>
            </div>

            {selectedDay.plans.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <p className="text-sm text-[var(--text-muted)]">
                  {t('schedule.noPlansForDay')}
                </p>
                {canAddOnSelectedDay && (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => onAddPlan(selectedDay.dateYmd)}>
                    <Plus size={13} aria-hidden="true" />
                    {t('plan.oneOff.add')}
                  </Button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {selectedDay.plans.map((item) => {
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
                        'flex items-center justify-between gap-3 py-3 transition-colors motion-reduce:transition-none hover:bg-[var(--surface-subtle)]',
                        isSkipped && 'opacity-70',
                      )}>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          {item.plan.scheduledMinute != null && (
                            <span className="shrink-0 tabular-nums text-xs font-medium text-[var(--text-secondary)]">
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
                          <p className="mt-1 truncate text-xs text-[var(--text-muted)]">
                            {item.memoText}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2.5">
                        <span
                          className={clsx(
                            'tabular-nums text-xs font-medium',
                            isSkipped
                              ? 'text-[var(--text-muted)] line-through'
                              : 'text-[var(--text-secondary)]',
                          )}>
                          {item.plan.plannedDurationMinutes != null
                            ? formatDuration(
                                item.plan.plannedDurationMinutes,
                                t,
                              )
                            : t('task.noTargetShort')}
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
          </div>
        </section>
      )}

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
