import { useContext, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  ExternalLink,
  LineChart,
} from 'lucide-react';
import clsx from 'clsx';
import type {
  CoreReview,
  CoreReviewTotals,
  CoreRoutinesComparison,
} from '../../infrastructure/tauri/core';
import {
  getCoreReview,
  getCoreRoutinesComparison,
} from '../../infrastructure/tauri/core';
import { DailyLifeReviewContext } from '../../features/review/components/DailyLifeReviewContext';
import { DailyComparisonChart } from '../../features/review/components/DailyComparisonChart';
import { RoutineAnalyticsPanel } from '../../features/review/components/RoutineAnalyticsPanel';
import { SessionHistoryPanel } from '../../features/review/components/SessionHistoryPanel';
import { RoutineComparisonBars } from '../../features/review/components/RoutineComparisonBars';
import type { Completion, Plan, Task, TimeEntry } from '../../shared/types';
import { Button } from '../../shared/ui';
import { LocaleContext } from '../../i18n/context';
import {
  formatReviewMinutes,
  formatReviewVariance,
  getReviewRange,
  shiftReviewDate,
  type ReviewRangeMode,
  type ReviewSubTab,
} from './reviewModel';

const EMPTY_TOTALS: CoreReviewTotals = {
  plannedMinutes: 0,
  actualMinutes: 0,
  targetedActualMinutes: 0,
  untargetedActualMinutes: 0,
  varianceMinutes: 0,
  targetedVarianceMinutes: null,
  executionRatio: null,
  plannedOccurrences: 0,
  targetedPlannedOccurrences: 0,
  openEndedOccurrences: 0,
  completedOccurrences: 0,
  unplannedActualMinutes: 0,
};

type ReviewLoad = {
  rangeKey: string;
  result?: CoreReview;
  comparison?: CoreRoutinesComparison;
  error?: string;
};

function formatDate(ymd: string, locale: string): string {
  const [year, month, day] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(new Date(year, month - 1, day, 12));
}

function formatMonthHeading(ymd: string, locale: string): string {
  const [year, month, day] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
  }).format(new Date(year, month - 1, day, 12));
}

function signedStatus(
  varianceMinutes: number,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (varianceMinutes === 0) return t('review.onPlan');
  const duration = formatReviewMinutes(Math.abs(varianceMinutes), t);
  return varianceMinutes > 0
    ? t('review.overBy', { duration })
    : t('review.underBy', { duration });
}

function SummaryMetric(props: {
  label: string;
  value: string;
  emphasis?: boolean;
  detail?: string;
}) {
  return (
    <div className="min-w-0 py-3 sm:px-5 sm:first:pl-0 sm:last:pr-0">
      <div className="text-xs font-medium text-[var(--text-secondary)]">
        {props.label}
      </div>
      <div
        className={clsx(
          'mt-1 whitespace-nowrap tabular-nums tracking-tight text-[var(--text-primary)]',
          props.emphasis ? 'text-2xl font-semibold' : 'text-xl font-medium',
        )}>
        {props.value}
      </div>
      {props.detail && (
        <div className="mt-1 text-xs text-[var(--text-secondary)]">
          {props.detail}
        </div>
      )}
    </div>
  );
}

function ReviewSummary(props: {
  totals: CoreReviewTotals;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { totals, t } = props;
  const completionContext = t('review.completionContext', {
    completed: totals.completedOccurrences,
    planned: totals.plannedOccurrences,
  });
  const hasTargetedPlans = totals.targetedVarianceMinutes != null;
  const hasOpenEndedTime = totals.untargetedActualMinutes > 0;
  const hasPlans = totals.plannedOccurrences > 0;

  return (
    <section
      aria-label={t('review.timeSummary')}
      className="border-y border-[var(--border-subtle)]">
      <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <SummaryMetric
          label={t('review.planned')}
          value={
            hasTargetedPlans
              ? formatReviewMinutes(totals.plannedMinutes, t)
              : totals.openEndedOccurrences > 0
                ? t('task.noTargetShort')
                : formatReviewMinutes(0, t)
          }
          detail={
            totals.openEndedOccurrences > 0
              ? t('review.openEndedOccurrences', {
                  count: totals.openEndedOccurrences,
                })
              : undefined
          }
        />
        <SummaryMetric
          label={t('review.actual')}
          value={formatReviewMinutes(totals.actualMinutes, t)}
          emphasis
          detail={
            hasOpenEndedTime
              ? t('review.targetedAndOpenEnded', {
                  targeted: formatReviewMinutes(
                    totals.targetedActualMinutes,
                    t,
                  ),
                  openEnded: formatReviewMinutes(
                    totals.untargetedActualMinutes,
                    t,
                  ),
                })
              : undefined
          }
        />
        <SummaryMetric
          label={t('review.variance')}
          value={
            hasTargetedPlans
              ? formatReviewVariance(totals.targetedVarianceMinutes!, t)
              : hasPlans
                ? t('task.noTargetShort')
                : '—'
          }
          detail={
            hasTargetedPlans
              ? signedStatus(totals.targetedVarianceMinutes!, t)
              : hasPlans
                ? t('review.excludedFromTarget')
                : t('review.noPlansInPeriod')
          }
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-[var(--border-subtle)] py-2 text-xs">
        <span className="text-[var(--text-secondary)]">
          {hasPlans ? completionContext : t('review.noPlansInPeriod')}
        </span>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {hasOpenEndedTime && (
            <span className="tabular-nums text-[var(--text-secondary)]">
              {t('review.openEndedTime')}:{' '}
              {formatReviewMinutes(totals.untargetedActualMinutes, t)}
            </span>
          )}
          {totals.unplannedActualMinutes > 0 && (
            <span className="tabular-nums text-[var(--text-secondary)]">
              {t('review.unplannedActual')}:{' '}
              {formatReviewMinutes(totals.unplannedActualMinutes, t)}
            </span>
          )}
        </div>
      </div>
      {totals.unplannedActualMinutes > 0 && (
        <p className="pb-2 text-xs text-[var(--text-muted)]">
          {t('review.unplannedHint')}
        </p>
      )}
    </section>
  );
}

function RoutineBreakdown(props: {
  review: CoreReview;
  tasks: Task[];
  onOpenRoutine: (taskId: string) => void;
  onOpenRoutineAnalytics: (taskId: string) => void;
  onOpenPlan: (taskId: string, dateYmd: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  locale: string;
}) {
  const {
    review,
    tasks,
    onOpenRoutine,
    onOpenRoutineAnalytics,
    onOpenPlan,
    t,
    locale,
  } = props;
  const taskById = useMemo(
    () => new Map(tasks.map((task) => [task.id, task])),
    [tasks],
  );
  const routines = review.routines
    .map((routine) => ({ ...routine, task: taskById.get(routine.routineId) }))
    .filter(
      (routine) =>
        routine.totals.plannedMinutes > 0 ||
        routine.totals.actualMinutes > 0 ||
        routine.totals.openEndedOccurrences > 0 ||
        routine.totals.completedOccurrences > 0,
    )
    .sort(
      (left, right) =>
        right.totals.actualMinutes +
        right.totals.plannedMinutes -
        (left.totals.actualMinutes + left.totals.plannedMinutes),
    );

  const maxMinutes = Math.max(
    1,
    ...routines.map((r) =>
      Math.max(r.totals.actualMinutes, r.totals.plannedMinutes),
    ),
  );

  return (
    <section aria-labelledby="review-routines-heading">
      <div className="flex items-baseline justify-between gap-3 border-b border-[var(--border-subtle)] pb-2">
        <h2
          id="review-routines-heading"
          className="text-sm font-semibold text-[var(--text-primary)]">
          {t('review.routineBreakdown')}
        </h2>
        <span className="text-xs text-[var(--text-muted)]">
          {t('review.routineCount', { count: routines.length })}
        </span>
      </div>

      {routines.length === 0 ? (
        <p className="py-5 text-sm text-[var(--text-secondary)]">
          {t('review.noTrackedTime')}
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)]">
          {routines.map((routine) => {
            const title = routine.task?.title ?? t('review.unknownRoutine');
            const matchingDay = review.days.find((day) =>
              day.routines.some(
                (item) =>
                  item.routineId === routine.routineId &&
                  (item.totals.plannedMinutes > 0 ||
                    item.totals.actualMinutes > 0),
              ),
            );
            const canOpenPlan = Boolean(routine.task && matchingDay);
            const actualPct =
              routine.totals.actualMinutes > 0
                ? Math.max(
                    3,
                    Math.round(
                      (routine.totals.actualMinutes / maxMinutes) * 100,
                    ),
                  )
                : 0;
            const plannedPct =
              routine.totals.plannedMinutes > 0
                ? Math.max(
                    3,
                    Math.round(
                      (routine.totals.plannedMinutes / maxMinutes) * 100,
                    ),
                  )
                : 0;
            const zeroCompleted =
              routine.totals.actualMinutes === 0 &&
              routine.totals.completedOccurrences > 0;

            return (
              <li
                key={routine.routineId}
                className="flex flex-col gap-2.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {routine.task ? (
                      <button
                        type="button"
                        onClick={() => onOpenRoutineAnalytics(routine.routineId)}
                        className="truncate text-left text-sm font-medium text-[var(--text-primary)] hover:underline">
                        {title}
                      </button>
                    ) : (
                      <h3 className="truncate text-sm font-medium text-[var(--text-primary)]">
                        {title}
                      </h3>
                    )}
                    {routine.task && !routine.task.isActive && (
                      <span className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {t('review.archivedRoutine')}
                      </span>
                    )}
                    {zeroCompleted && (
                      <span className="text-[11px] text-[var(--text-muted)]">
                        · {t('review.zeroDurationCompleted')}
                      </span>
                    )}
                  </div>

                  {/* Proportional planned vs actual bars */}
                  <div className="space-y-1">
                    <div className="h-1.5 w-full max-w-md overflow-hidden rounded-full bg-[var(--accent-track)]">
                      {actualPct > 0 && (
                        <div
                          className="h-full rounded-full bg-[var(--chart-actual)]"
                          style={{ width: `${actualPct}%` }}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    {plannedPct > 0 && (
                      <div className="h-1 w-full max-w-md overflow-hidden rounded-full bg-[var(--accent-track)]">
                        <div
                          className="h-full rounded-full bg-[var(--chart-planned)]"
                          style={{ width: `${plannedPct}%` }}
                          aria-hidden="true"
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-[var(--text-secondary)]">
                    <span className="tabular-nums">
                      {t('review.actual')}:{' '}
                      <strong className="font-medium text-[var(--text-primary)]">
                        {formatReviewMinutes(routine.totals.actualMinutes, t)}
                      </strong>
                    </span>
                    <span className="tabular-nums">
                      {t('review.planned')}:{' '}
                      {routine.totals.targetedVarianceMinutes != null
                        ? formatReviewMinutes(routine.totals.plannedMinutes, t)
                        : t('task.noTargetShort')}
                    </span>
                    {routine.totals.targetedVarianceMinutes != null && (
                      <span className="tabular-nums">
                        {t('review.variance')}:{' '}
                        {formatReviewVariance(
                          routine.totals.targetedVarianceMinutes,
                          t,
                        )}
                      </span>
                    )}
                    {routine.totals.untargetedActualMinutes > 0 &&
                      routine.totals.targetedVarianceMinutes != null && (
                        <span className="tabular-nums">
                          {t('review.openEndedTime')}:{' '}
                          {formatReviewMinutes(
                            routine.totals.untargetedActualMinutes,
                            t,
                          )}
                        </span>
                      )}
                  </div>
                  {routine.totals.unplannedActualMinutes > 0 && (
                    <p className="text-xs text-[var(--text-muted)]">
                      {t('review.unplannedRoutineHint', {
                        duration: formatReviewMinutes(
                          routine.totals.unplannedActualMinutes,
                          t,
                        ),
                      })}
                    </p>
                  )}
                </div>

                {routine.task && (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="secondary"
                      className="motion-reduce:transition-none"
                      aria-label={t('review.openRoutineAnalytics', {
                        routine: title,
                      })}
                      onClick={() => onOpenRoutineAnalytics(routine.task!.id)}>
                      <LineChart size={12} aria-hidden="true" />
                      {t('review.analyticsAction')}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="motion-reduce:transition-none"
                      aria-label={t('review.adjustRoutine', { routine: title })}
                      onClick={() => onOpenRoutine(routine.task!.id)}>
                      <ExternalLink size={12} aria-hidden="true" />
                      {t('review.adjustRoutineAction')}
                    </Button>
                    {canOpenPlan && matchingDay && (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="motion-reduce:transition-none"
                        aria-label={t('review.openPlan', {
                          routine: title,
                          date: formatDate(matchingDay.date, locale),
                        })}
                        onClick={() =>
                          onOpenPlan(routine.task!.id, matchingDay.date)
                        }>
                        <CalendarDays size={12} aria-hidden="true" />
                        {t('review.openPlanAction')}
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function ReviewPage(props: {
  hydrated: boolean;
  tasks: Task[];
  plans: Plan[];
  completions: Completion[];
  timeEntries: TimeEntry[];
  nowIso: string;
  todayYmd: string;
  initialSubTab?: ReviewSubTab;
  initialRoutineId?: string | null;
  onRoutineFocusHandled?: () => void;
  onOpenRoutine: (taskId: string) => void;
  onOpenPlan: (taskId: string, dateYmd: string) => void;
  onShortenSession: (sessionId: string, minutes: number) => Promise<boolean>;
}) {
  const {
    hydrated,
    tasks,
    plans,
    completions,
    timeEntries,
    nowIso,
    todayYmd,
    initialSubTab,
    initialRoutineId,
    onRoutineFocusHandled,
    onOpenRoutine,
    onOpenPlan,
    onShortenSession,
  } = props;
  const { locale, t } = useContext(LocaleContext);

  const [subTab, setSubTab] = useState<ReviewSubTab>(
    () => initialSubTab ?? (initialRoutineId ? 'routines' : 'overview'),
  );
  const [selectedRoutineId, setSelectedRoutineId] = useState<string | null>(
    () => initialRoutineId ?? null,
  );
  const [mode, setMode] = useState<ReviewRangeMode>('week');
  const [selectedDate, setSelectedDate] = useState(todayYmd);
  const [refreshKey, setRefreshKey] = useState(0);

  const effectiveSubTab: ReviewSubTab = initialRoutineId ? 'routines' : subTab;
  const effectiveSelectedRoutineId = initialRoutineId ?? selectedRoutineId;

  const selectSubTab = (next: ReviewSubTab) => {
    if (initialRoutineId) onRoutineFocusHandled?.();
    setSubTab(next);
  };

  const selectRoutineId = (next: string) => {
    if (initialRoutineId) onRoutineFocusHandled?.();
    setSelectedRoutineId(next);
  };

  const range = useMemo(
    () => getReviewRange(mode, selectedDate),
    [mode, selectedDate],
  );
  const rangeKey = `${range.startYmd}:${range.endYmd}`;
  const [load, setLoad] = useState<ReviewLoad | null>(null);

  useEffect(() => {
    if (!hydrated || effectiveSubTab === 'routines') return;
    let current = true;
    void Promise.all([
      getCoreReview({
        tasks,
        completions,
        plans,
        timeEntries,
        startYmd: range.startYmd,
        endYmd: range.endYmd,
        nowIso,
      }),
      getCoreRoutinesComparison({
        tasks,
        completions,
        plans,
        timeEntries,
        startYmd: range.startYmd,
        endYmd: range.endYmd,
        todayYmd,
        nowIso,
      }),
    ])
      .then(([result, comparison]) => {
        if (current) setLoad({ rangeKey, result, comparison });
      })
      .catch((error: unknown) => {
        if (current) {
          setLoad({
            rangeKey,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });

    return () => {
      current = false;
    };
  }, [
    hydrated,
    effectiveSubTab,
    tasks,
    completions,
    plans,
    timeEntries,
    nowIso,
    todayYmd,
    range.startYmd,
    range.endYmd,
    rangeKey,
    refreshKey,
  ]);

  const review = load?.rangeKey === rangeKey ? load.result : undefined;
  const comparison = load?.rangeKey === rangeKey ? load.comparison : undefined;
  const error = load?.rangeKey === rangeKey ? load.error : undefined;
  const totals = review?.totals ?? EMPTY_TOTALS;
  const currentDay = review?.days.find((day) => day.date === selectedDate);

  const shiftPeriod = (direction: -1 | 1) => {
    setSelectedDate(shiftReviewDate(mode, selectedDate, direction));
  };

  const rangeLabel =
    mode === 'day'
      ? formatDate(range.startYmd, locale)
      : mode === 'month'
        ? formatMonthHeading(selectedDate, locale)
        : `${formatDate(range.startYmd, locale)} – ${formatDate(range.endYmd, locale)}`;

  const openRoutineAnalytics = (routineId: string) => {
    if (initialRoutineId) onRoutineFocusHandled?.();
    setSelectedRoutineId(routineId);
    setSubTab('routines');
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Header Bar with Sub-Navigation (Overview / Routines / History) */}
      <header className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
            {t('common.review')}
          </h1>

          <div
            role="tablist"
            aria-label={t('review.sectionsLabel')}
            className="flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-0.5">
            {(['overview', 'routines', 'history'] as const).map((tabId) => {
              const active = effectiveSubTab === tabId;
              return (
                <button
                  key={tabId}
                  type="button"
                  role="tab"
                  data-review-tab={tabId}
                  aria-selected={active}
                  onClick={() => selectSubTab(tabId)}
                  className={clsx(
                    'rounded px-2.5 py-1 text-xs font-medium transition-colors motion-reduce:transition-none',
                    active
                      ? 'bg-[var(--surface-base)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}>
                  {t(`review.tabs.${tabId}`)}
                </button>
              );
            })}
          </div>
        </div>

        {effectiveSubTab !== 'routines' && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="hidden truncate tabular-nums text-xs text-[var(--text-muted)] md:inline">
              {rangeLabel}
            </span>
            <div
              className="flex items-center rounded-md border border-[var(--border-subtle)] p-0.5"
              role="group"
              aria-label={t('review.range')}>
              {(['day', 'week', 'month'] as const).map((item) => (
                <Button
                  key={item}
                  size="xs"
                  variant="ghost"
                  className="motion-reduce:transition-none"
                  active={mode === item}
                  aria-pressed={mode === item}
                  onClick={() => setMode(item)}>
                  {t(`review.${item}`)}
                </Button>
              ))}
            </div>
            <Button
              size="icon"
              variant="ghost"
              className="motion-reduce:transition-none"
              aria-label={t('review.previousPeriod')}
              title={t('review.previousPeriod')}
              onClick={() => shiftPeriod(-1)}>
              <ArrowLeft size={15} aria-hidden="true" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="motion-reduce:transition-none"
              aria-label={t('review.nextPeriod')}
              title={t('review.nextPeriod')}
              onClick={() => shiftPeriod(1)}>
              <ArrowRight size={15} aria-hidden="true" />
            </Button>
            <Button
              size="xs"
              variant="secondary"
              className="motion-reduce:transition-none"
              onClick={() => setSelectedDate(todayYmd)}>
              {mode === 'day'
                ? t('review.today')
                : mode === 'month'
                  ? t('review.thisMonth')
                  : t('review.thisWeek')}
            </Button>
          </div>
        )}
      </header>

      <div className="scroll-region min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl space-y-5 px-4 py-5 sm:px-6 lg:px-8">
          {effectiveSubTab === 'overview' && (
            <>
              <section aria-labelledby="review-period-heading">
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2
                      id="review-period-heading"
                      className="text-base font-semibold text-[var(--text-primary)]">
                      {mode === 'day'
                        ? t('review.dayHeading')
                        : mode === 'month'
                          ? t('review.monthHeading')
                          : t('review.weekHeading')}
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      {t('review.summaryHint')}
                    </p>
                  </div>
                  <span className="tabular-nums text-xs text-[var(--text-muted)] md:hidden">
                    {rangeLabel}
                  </span>
                </div>
                {error ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-y border-[var(--status-danger-border)] py-3 text-sm">
                    <p className="text-[var(--status-danger-fg)]" role="alert">
                      {t('review.loadError')}
                    </p>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => setRefreshKey((previous) => previous + 1)}>
                      {t('review.retry')}
                    </Button>
                  </div>
                ) : review ? (
                  <ReviewSummary totals={totals} t={t} />
                ) : (
                  <p
                    className="border-y border-[var(--border-subtle)] py-4 text-sm text-[var(--text-secondary)]"
                    role="status">
                    {t('review.loading')}
                  </p>
                )}
              </section>

              {review && mode !== 'day' && (
                <DailyComparisonChart
                  days={review.days}
                  selectedDate={selectedDate}
                  onSelectDate={(dateYmd) => {
                    setSelectedDate(dateYmd);
                    setMode('day');
                  }}
                  locale={locale}
                  t={t}
                />
              )}

              {review && (
                <RoutineBreakdown
                  review={
                    mode === 'day'
                      ? {
                          ...review,
                          routines: currentDay?.routines ?? review.routines,
                        }
                      : review
                  }
                  tasks={tasks}
                  onOpenRoutine={onOpenRoutine}
                  onOpenRoutineAnalytics={openRoutineAnalytics}
                  onOpenPlan={onOpenPlan}
                  t={t}
                  locale={locale}
                />
              )}

              {comparison && mode !== 'day' && (
                <RoutineComparisonBars
                  comparison={comparison}
                  tasks={tasks}
                  basis="calendarDay"
                  onSelectRoutine={openRoutineAnalytics}
                  t={t}
                />
              )}

              <DailyLifeReviewContext date={selectedDate} />
            </>
          )}

          {effectiveSubTab === 'routines' && (
            <RoutineAnalyticsPanel
              hydrated={hydrated}
              tasks={tasks}
              plans={plans}
              completions={completions}
              timeEntries={timeEntries}
              nowIso={nowIso}
              todayYmd={todayYmd}
              selectedRoutineId={effectiveSelectedRoutineId}
              onSelectRoutineId={selectRoutineId}
              onOpenRoutine={onOpenRoutine}
            />
          )}

          {effectiveSubTab === 'history' && (
            <SessionHistoryPanel
              hydrated={hydrated}
              tasks={tasks}
              plans={plans}
              timeEntries={timeEntries}
              startYmd={range.startYmd}
              endYmd={range.endYmd}
              onSelectRoutineAnalytics={openRoutineAnalytics}
              onShortenSession={onShortenSession}
            />
          )}
        </div>
      </div>
    </div>
  );
}
