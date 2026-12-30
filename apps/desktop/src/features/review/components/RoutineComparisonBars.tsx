import clsx from 'clsx';
import type {
  CoreAverageBasis,
  CoreRoutinesComparison,
} from '../../../infrastructure/tauri/core';
import type { Task } from '../../../shared/types';
import {
  formatAverageMinutes,
  formatRatioPercent,
  formatReviewMinutes,
} from '../../../app/pages/reviewModel';

export function RoutineComparisonBars(props: {
  comparison: CoreRoutinesComparison;
  tasks: Task[];
  basis: CoreAverageBasis;
  selectedRoutineId?: string | null;
  hideWhenEmpty?: boolean;
  onSelectRoutine?: (routineId: string) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { comparison, tasks, basis, selectedRoutineId, onSelectRoutine, t } =
    props;

  const taskById = new Map(tasks.map((task) => [task.id, task]));

  const rows = comparison.items
    .map((item) => ({
      item,
      task: taskById.get(item.routineId),
      metric: item.averages[basis],
    }))
    .filter(
      ({ item }) =>
        item.totalActualMinutes > 0 ||
        item.totalPlannedMinutes > 0 ||
        item.completedDays > 0,
    )
    .sort((left, right) => {
      const leftVal = left.metric.averageMinutes ?? -1;
      const rightVal = right.metric.averageMinutes ?? -1;
      if (rightVal !== leftVal) return rightVal - leftVal;
      return right.item.totalActualMinutes - left.item.totalActualMinutes;
    });

  // Overview already explains an empty period in the routine breakdown.
  if (props.hideWhenEmpty && rows.length === 0) return null;

  const maxAvg = Math.max(
    1,
    ...rows.map((row) => row.metric.averageMinutes ?? 0),
  );

  const basisLabel =
    basis === 'executionDay'
      ? t('review.basis.executionDay')
      : basis === 'scheduledDay'
        ? t('review.basis.scheduledDay')
        : t('review.basis.calendarDay');

  return (
    <section
      aria-labelledby="review-routine-comparison-heading"
      className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3
          id="review-routine-comparison-heading"
          className="text-sm font-semibold text-[var(--text-primary)]">
          {t('review.compareRoutines')}
        </h3>
        <span className="text-xs text-[var(--text-muted)]">
          {basisLabel} · {comparison.startDate} –{' '}
          {comparison.observedEndDate ?? comparison.endDate}
        </span>
      </div>

      {basis !== 'calendarDay' && (
        <p className="text-xs text-[var(--text-muted)]">
          {t('review.nonAdditiveBasisNote')}
        </p>
      )}

      {rows.length === 0 ? (
        <p className="py-4 text-xs text-[var(--text-muted)]">
          {t('review.noTrackedTime')}
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)]">
          {rows.map(({ item, task, metric }) => {
            const title = task?.title ?? t('review.unknownRoutine');
            const avg = metric.averageMinutes;
            const widthPct =
              avg == null || avg <= 0
                ? 0
                : Math.max(3, Math.round((avg / maxAvg) * 100));
            const isSelected = selectedRoutineId === item.routineId;

            return (
              <li key={item.routineId}>
                <button
                  type="button"
                  onClick={() => onSelectRoutine?.(item.routineId)}
                  aria-pressed={selectedRoutineId != null ? isSelected : undefined}
                  className={clsx(
                    'flex w-full flex-col gap-1.5 py-2.5 text-left transition-colors motion-reduce:transition-none',
                    isSelected
                      ? 'bg-[var(--surface-active)]/60 px-2 -mx-2 rounded-md'
                      : 'hover:bg-[var(--surface-subtle)]',
                  )}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {title}
                      </span>
                      {task && !task.isActive && (
                        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                          ({t('common.archived')})
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-baseline gap-2.5 tabular-nums text-[var(--text-secondary)]">
                      <strong className="font-medium text-[var(--text-primary)]">
                        {formatAverageMinutes(avg, t)}/{t('review.dayUnit')}
                      </strong>
                      <span>
                        {formatRatioPercent(metric.dailyInvestmentRatioPct, t)}
                      </span>
                      <span className="text-[var(--text-muted)]">
                        ({formatReviewMinutes(item.totalActualMinutes, t)} /{' '}
                        {metric.denominatorDays}d)
                      </span>
                    </div>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--accent-track)]">
                    {widthPct > 0 && (
                      <div
                        className="h-full rounded-full bg-[var(--chart-actual)] transition-[width] motion-reduce:transition-none"
                        style={{ width: `${widthPct}%` }}
                        aria-hidden="true"
                      />
                    )}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
