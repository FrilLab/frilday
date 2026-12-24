import { useMemo, useState } from 'react';
import clsx from 'clsx';
import type { CoreReviewDay } from '../../../infrastructure/tauri/core';
import {
  formatReviewMinutes,
  formatReviewVariance,
} from '../../../app/pages/reviewModel';

export function DailyComparisonChart(props: {
  days: CoreReviewDay[];
  selectedDate: string;
  onSelectDate: (dateYmd: string) => void;
  locale: string;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { days, selectedDate, onSelectDate, locale, t } = props;
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const maxMinutes = useMemo(() => {
    const peak = days.reduce(
      (max, day) =>
        Math.max(max, day.totals.plannedMinutes, day.totals.actualMinutes),
      0,
    );
    return Math.max(30, peak);
  }, [days]);

  const inspectedDay =
    days.find((day) => day.date === (hoveredDate ?? selectedDate)) ??
    days[days.length - 1] ??
    null;

  const isDense = days.length > 10;

  const formatShortLabel = (ymd: string, index: number) => {
    const [year, month, day] = ymd.split('-').map(Number);
    const dt = new Date(year, month - 1, day, 12);
    if (!isDense) {
      return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(dt);
    }
    if (index === 0 || index === days.length - 1 || day % 5 === 0) {
      return String(day);
    }
    return '';
  };

  const formatFullDate = (ymd: string) => {
    const [year, month, day] = ymd.split('-').map(Number);
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      weekday: 'short',
    }).format(new Date(year, month - 1, day, 12));
  };

  if (days.length === 0) return null;

  return (
    <section aria-labelledby="review-daily-chart-heading" className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <h2
          id="review-daily-chart-heading"
          className="text-sm font-semibold text-[var(--text-primary)]">
          {t('review.dayBreakdown')}
        </h2>
        <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="size-2.5 rounded-[2px] bg-[var(--chart-actual)]"
              aria-hidden="true"
            />
            {t('review.actual')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="size-2.5 rounded-[2px] bg-[var(--chart-planned)]"
              aria-hidden="true"
            />
            {t('review.planned')}
          </span>
        </div>
      </div>

      {/* Interactive paired bar chart */}
      <div className="pt-1">
        <div
          className={clsx(
            'grid items-end gap-1',
            isDense ? 'h-36' : 'h-40 gap-2',
          )}
          style={{
            gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`,
          }}
          role="group"
          aria-label={t('review.dayBreakdown')}>
          {days.map((day, index) => {
            const plannedHeight =
              day.totals.plannedMinutes > 0
                ? Math.max(
                    4,
                    Math.round((day.totals.plannedMinutes / maxMinutes) * 100),
                  )
                : 0;
            const actualHeight =
              day.totals.actualMinutes > 0
                ? Math.max(
                    4,
                    Math.round((day.totals.actualMinutes / maxMinutes) * 100),
                  )
                : 0;
            const isSelected = day.date === selectedDate;
            const zeroDurationCompleted =
              day.totals.actualMinutes === 0 &&
              day.totals.completedOccurrences > 0;
            const label = formatShortLabel(day.date, index);

            return (
              <button
                key={day.date}
                type="button"
                onClick={() => onSelectDate(day.date)}
                onMouseEnter={() => setHoveredDate(day.date)}
                onMouseLeave={() => setHoveredDate(null)}
                onFocus={() => setHoveredDate(day.date)}
                onBlur={() => setHoveredDate(null)}
                aria-pressed={isSelected}
                aria-label={`${day.date}: ${t('review.actual')} ${formatReviewMinutes(day.totals.actualMinutes, t)}, ${t('review.planned')} ${formatReviewMinutes(day.totals.plannedMinutes, t)}`}
                className={clsx(
                  'chart-day group flex h-full flex-col items-center justify-end rounded-sm px-0.5 pt-1 pb-0.5 transition-colors motion-reduce:transition-none',
                  isSelected
                    ? 'bg-[var(--surface-active)]/70'
                    : 'hover:bg-[var(--surface-subtle)]',
                )}>
                <div className="flex h-full w-full items-end justify-center gap-0.5">
                  <div
                    className={clsx(
                      'rounded-t-[2px] bg-[var(--chart-planned)] transition-[height] motion-reduce:transition-none',
                      isDense ? 'w-1.5' : 'w-3 sm:w-4',
                    )}
                    style={{ height: `${plannedHeight}%` }}
                    aria-hidden="true"
                  />
                  <div
                    className={clsx(
                      'rounded-t-[2px] bg-[var(--chart-actual)] transition-[height] motion-reduce:transition-none',
                      isDense ? 'w-1.5' : 'w-3 sm:w-4',
                    )}
                    style={{ height: `${actualHeight}%` }}
                    aria-hidden="true"
                  />
                </div>
                <div className="mt-1 flex h-4 items-center justify-center gap-0.5">
                  <span className="tabular-nums text-[10px] leading-none text-[var(--text-muted)]">
                    {label}
                  </span>
                  {zeroDurationCompleted && (
                    <span
                      className="size-1 rounded-full bg-[var(--text-secondary)]"
                      title={t('review.zeroDurationCompleted')}
                    />
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Concise inspected day readout */}
        {inspectedDay && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-[var(--border-subtle)] pt-2 text-xs">
            <span className="font-medium text-[var(--text-primary)]">
              {formatFullDate(inspectedDay.date)}
            </span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums text-[var(--text-secondary)]">
              <span>
                {t('review.actual')}:{' '}
                <strong className="font-medium text-[var(--text-primary)]">
                  {formatReviewMinutes(inspectedDay.totals.actualMinutes, t)}
                </strong>
              </span>
              <span>
                {t('review.planned')}:{' '}
                {inspectedDay.totals.targetedVarianceMinutes != null
                  ? formatReviewMinutes(inspectedDay.totals.plannedMinutes, t)
                  : inspectedDay.totals.openEndedOccurrences > 0
                    ? t('task.noTargetShort')
                    : formatReviewMinutes(0, t)}
              </span>
              {inspectedDay.totals.targetedVarianceMinutes != null && (
                <span>
                  {t('review.variance')}:{' '}
                  {formatReviewVariance(
                    inspectedDay.totals.targetedVarianceMinutes,
                    t,
                  )}
                </span>
              )}
              {inspectedDay.totals.untargetedActualMinutes > 0 && (
                <span>
                  {t('review.openEndedTime')}:{' '}
                  {formatReviewMinutes(
                    inspectedDay.totals.untargetedActualMinutes,
                    t,
                  )}
                </span>
              )}
              {inspectedDay.totals.actualMinutes === 0 &&
                inspectedDay.totals.completedOccurrences > 0 && (
                  <span className="text-[var(--text-muted)]">
                    · {t('review.zeroDurationCompleted')}
                  </span>
                )}
              {inspectedDay.totals.actualMinutes === 0 &&
                inspectedDay.totals.completedOccurrences === 0 &&
                inspectedDay.totals.plannedMinutes > 0 && (
                  <span className="text-[var(--text-muted)]">
                    · {t('review.unrecordedTime')}
                  </span>
                )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
