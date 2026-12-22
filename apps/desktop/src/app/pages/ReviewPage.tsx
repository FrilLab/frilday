import { useContext, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, CalendarDays, ExternalLink } from 'lucide-react';
import clsx from 'clsx';
import type {
  CoreReview,
  CoreReviewTotals,
} from '../../infrastructure/tauri/core';
import { getCoreReview } from '../../infrastructure/tauri/core';
import { DailyLifeReviewContext } from '../../features/review/components/DailyLifeReviewContext';
import type { Completion, Plan, Task, TimeEntry } from '../../shared/types';
import { Button } from '../../shared/ui';
import { LocaleContext } from '../../i18n/context';
import { buildWeekDates } from '../../shared/utils/date';
import {
  formatReviewMinutes,
  formatReviewVariance,
  getReviewRange,
  type ReviewRangeMode,
} from './reviewModel';

const EMPTY_TOTALS: CoreReviewTotals = {
  plannedMinutes: 0,
  actualMinutes: 0,
  varianceMinutes: 0,
  executionRatio: null,
  plannedOccurrences: 0,
  completedOccurrences: 0,
  unplannedActualMinutes: 0,
};

type ReviewLoad = {
  rangeKey: string;
  result?: CoreReview;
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

function shiftDate(ymd: string, amount: number): string {
  const [year, month, day] = ymd.split('-').map(Number);
  const date = new Date(year, month - 1, day, 12);
  date.setDate(date.getDate() + amount);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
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
    <div className="min-w-0 px-4 py-3 first:pl-0 last:pr-0 sm:px-5">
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

  return (
    <section
      aria-label={t('review.timeSummary')}
      className="border-y border-[var(--border-subtle)]">
      <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <SummaryMetric
          label={t('review.planned')}
          value={formatReviewMinutes(totals.plannedMinutes, t)}
        />
        <SummaryMetric
          label={t('review.actual')}
          value={formatReviewMinutes(totals.actualMinutes, t)}
          emphasis
        />
        <SummaryMetric
          label={t('review.variance')}
          value={formatReviewVariance(totals.varianceMinutes, t)}
          detail={signedStatus(totals.varianceMinutes, t)}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-[var(--border-subtle)] py-2 text-xs">
        <span className="text-[var(--text-secondary)]">{completionContext}</span>
        {totals.unplannedActualMinutes > 0 && (
          <span className="tabular-nums text-[var(--text-secondary)]">
            {t('review.unplannedActual')}:{' '}
            {formatReviewMinutes(totals.unplannedActualMinutes, t)}
          </span>
        )}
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
  onOpenPlan: (taskId: string, dateYmd: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  locale: string;
}) {
  const { review, tasks, onOpenRoutine, onOpenPlan, t, locale } = props;
  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const routines = review.routines
    .map((routine) => ({ ...routine, task: taskById.get(routine.routineId) }))
    .filter(
      (routine) =>
        routine.totals.plannedMinutes > 0 ||
        routine.totals.actualMinutes > 0 ||
        routine.totals.completedOccurrences > 0,
    )
    .sort((left, right) =>
      (right.totals.actualMinutes + right.totals.plannedMinutes) -
      (left.totals.actualMinutes + left.totals.plannedMinutes),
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
                  (item.totals.plannedMinutes > 0 || item.totals.actualMinutes > 0),
              ),
            );
            const canOpenPlan = Boolean(routine.task && matchingDay);

            return (
              <li
                key={routine.routineId}
                className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h3 className="truncate text-sm font-medium text-[var(--text-primary)]">
                      {title}
                    </h3>
                    {routine.task && !routine.task.isActive && (
                      <span className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {t('review.archivedRoutine')}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-[var(--text-secondary)]">
                    <span className="tabular-nums">
                      {t('review.planned')}: {formatReviewMinutes(routine.totals.plannedMinutes, t)}
                    </span>
                    <span className="tabular-nums">
                      {t('review.actual')}: {formatReviewMinutes(routine.totals.actualMinutes, t)}
                    </span>
                    <span className="tabular-nums font-medium text-[var(--text-primary)]">
                      {t('review.variance')}: {formatReviewVariance(routine.totals.varianceMinutes, t)}
                    </span>
                  </div>
                  {routine.totals.unplannedActualMinutes > 0 && (
                    <p className="mt-1 text-xs text-[var(--text-muted)]">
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
                        variant="secondary"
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
  onOpenRoutine: (taskId: string) => void;
  onOpenPlan: (taskId: string, dateYmd: string) => void;
}) {
  const {
    hydrated,
    tasks,
    plans,
    completions,
    timeEntries,
    nowIso,
    todayYmd,
    onOpenRoutine,
    onOpenPlan,
  } = props;
  const { locale, t } = useContext(LocaleContext);
  const [mode, setMode] = useState<ReviewRangeMode>('day');
  const [selectedDate, setSelectedDate] = useState(todayYmd);
  const [refreshKey, setRefreshKey] = useState(0);

  const range = useMemo(
    () => getReviewRange(mode, selectedDate),
    [mode, selectedDate],
  );
  const rangeKey = `${range.startYmd}:${range.endYmd}`;
  const [load, setLoad] = useState<ReviewLoad | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    let current = true;
    void getCoreReview({
      tasks,
      completions,
      plans,
      timeEntries,
      startYmd: range.startYmd,
      endYmd: range.endYmd,
      nowIso,
    })
      .then((result) => {
        if (current) setLoad({ rangeKey, result });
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
    tasks,
    completions,
    plans,
    timeEntries,
    nowIso,
    range.startYmd,
    range.endYmd,
    rangeKey,
    refreshKey,
  ]);

  const review = load?.rangeKey === rangeKey ? load.result : undefined;
  const error = load?.rangeKey === rangeKey ? load.error : undefined;
  const totals = review?.totals ?? EMPTY_TOTALS;
  const weekDates = mode === 'week' ? buildWeekDates(range.startYmd) : [];
  const currentDay = review?.days.find((day) => day.date === selectedDate);

  const shiftPeriod = (direction: -1 | 1) => {
    setSelectedDate(shiftDate(selectedDate, direction * (mode === 'week' ? 7 : 1)));
  };

  const rangeLabel =
    mode === 'day'
      ? formatDate(range.startYmd, locale)
      : `${formatDate(range.startYmd, locale)} – ${formatDate(range.endYmd, locale)}`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
            {t('common.review')}
          </h1>
          <span className="truncate tabular-nums text-xs text-[var(--text-muted)]">
            {rangeLabel}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div
            className="flex items-center rounded-md border border-[var(--border-subtle)] p-0.5"
            role="group"
            aria-label={t('review.range')}>
            {(['day', 'week'] as const).map((item) => (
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
            {mode === 'day' ? t('review.today') : t('review.thisWeek')}
          </Button>
        </div>
      </header>

      <div className="scroll-region min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl space-y-5 px-4 py-5 sm:px-6 lg:px-8">
          <section aria-labelledby="review-period-heading">
            <div className="mb-3">
              <h2
                id="review-period-heading"
                className="text-base font-semibold text-[var(--text-primary)]">
                {mode === 'day' ? t('review.dayHeading') : t('review.weekHeading')}
              </h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                {t('review.summaryHint')}
              </p>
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
              <p className="border-y border-[var(--border-subtle)] py-4 text-sm text-[var(--text-secondary)]" role="status">
                {t('review.loading')}
              </p>
            )}
          </section>

          <DailyLifeReviewContext date={selectedDate} />

          {mode === 'week' && review && (
            <section aria-labelledby="review-days-heading">
              <div className="flex items-baseline justify-between gap-3 border-b border-[var(--border-subtle)] pb-2">
                <h2
                  id="review-days-heading"
                  className="text-sm font-semibold text-[var(--text-primary)]">
                  {t('review.dayBreakdown')}
                </h2>
                <span className="text-xs text-[var(--text-muted)]">
                  {t('review.daysCount', { count: weekDates.length })}
                </span>
              </div>
              <div className="hidden grid-cols-[minmax(9rem,1.2fr)_repeat(3,minmax(0,1fr))] gap-2 border-b border-[var(--border-subtle)] py-2 text-xs font-medium text-[var(--text-muted)] sm:grid">
                <span />
                <span>{t('review.planned')}</span>
                <span>{t('review.actual')}</span>
                <span>{t('review.variance')}</span>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {weekDates.map((date) => {
                  const day = review.days.find((item) => item.date === date);
                  const dayTotals = day?.totals ?? EMPTY_TOTALS;
                  const selected = date === selectedDate;
                  return (
                    <button
                      key={date}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setSelectedDate(date);
                        setMode('day');
                      }}
                      className={clsx(
                        'grid w-full grid-cols-2 gap-x-3 gap-y-1 py-3 text-left text-xs transition-colors motion-reduce:transition-none sm:grid-cols-[minmax(9rem,1.2fr)_repeat(3,minmax(0,1fr))] sm:items-center',
                        selected
                          ? 'bg-[var(--surface-active)]'
                          : 'hover:bg-[var(--surface-subtle)]',
                      )}>
                      <span className="col-span-2 font-medium text-[var(--text-primary)] sm:col-span-1">
                        <time dateTime={date}>{formatDate(date, locale)}</time>
                      </span>
                      <span className="tabular-nums text-[var(--text-secondary)]">
                        <span className="text-[var(--text-muted)] sm:hidden">
                          {t('review.planned')}:{' '}
                        </span>
                        {formatReviewMinutes(dayTotals.plannedMinutes, t)}
                      </span>
                      <span className="tabular-nums text-[var(--text-secondary)]">
                        <span className="text-[var(--text-muted)] sm:hidden">
                          {t('review.actual')}:{' '}
                        </span>
                        {formatReviewMinutes(dayTotals.actualMinutes, t)}
                      </span>
                      <span className="tabular-nums font-medium text-[var(--text-primary)]">
                        <span className="text-[var(--text-muted)] sm:hidden">
                          {t('review.variance')}:{' '}
                        </span>
                        {formatReviewVariance(dayTotals.varianceMinutes, t)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {review && (
            <RoutineBreakdown
              review={mode === 'day' ? { ...review, routines: currentDay?.routines ?? review.routines } : review}
              tasks={tasks}
              onOpenRoutine={onOpenRoutine}
              onOpenPlan={onOpenPlan}
              t={t}
              locale={locale}
            />
          )}
        </div>
      </div>
    </div>
  );
}
