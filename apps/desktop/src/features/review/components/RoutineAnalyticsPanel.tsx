import { useContext, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  HelpCircle,
  NotebookPen,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import {
  getCoreRoutineAnalytics,
  getCoreRoutinesComparison,
  type CoreAverageBasis,
  type CoreRoutineAnalytics,
  type CoreRoutineAnalyticsPeriodKind,
  type CoreRoutinesComparison,
} from '../../../infrastructure/tauri/core';
import { loadAppData } from '../../../infrastructure/storage';
import type {
  Completion,
  JournalEntry,
  Plan,
  Task,
  TaskDailyMemo,
  TimeEntry,
} from '../../../shared/types';
import { Button } from '../../../shared/ui';
import {
  formatReviewMinutes,
  formatReviewVariance,
  formatSignedAverageDelta,
  shiftReviewDate,
} from '../../../app/pages/reviewModel';
import { TimeInvestmentRing } from './TimeInvestmentRing';
import { RoutineTrendChart } from './RoutineTrendChart';
import { RoutineComparisonBars } from './RoutineComparisonBars';

type RoutinePeriodOption = 'week' | 'month' | 'lifetime';

function formatClockRange(
  startedAt: string,
  endedAt: string | null,
  pausedAt: string | null,
  locale: string,
  t: (key: string) => string,
): string {
  const fmt = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
  });
  const start = new Date(startedAt);
  const startStr = Number.isFinite(start.getTime()) ? fmt.format(start) : '';
  if (endedAt) {
    const end = new Date(endedAt);
    const endStr = Number.isFinite(end.getTime()) ? fmt.format(end) : '';
    return `${startStr} – ${endStr}`;
  }
  return `${startStr} – ${pausedAt ? t('timer.paused') : t('timer.running')}`;
}

export function RoutineAnalyticsPanel(props: {
  hydrated: boolean;
  tasks: Task[];
  plans: Plan[];
  completions: Completion[];
  timeEntries: TimeEntry[];
  nowIso: string;
  todayYmd: string;
  selectedRoutineId: string | null;
  onSelectRoutineId: (routineId: string) => void;
  onOpenRoutine: (taskId: string) => void;
}) {
  const {
    hydrated,
    tasks,
    plans,
    completions,
    timeEntries,
    nowIso,
    todayYmd,
    selectedRoutineId,
    onSelectRoutineId,
    onOpenRoutine,
  } = props;
  const { locale, t } = useContext(LocaleContext);

  const [periodKind, setPeriodKind] = useState<RoutinePeriodOption>('week');
  const [anchorDate, setAnchorDate] = useState(todayYmd);
  const [basis, setBasis] = useState<CoreAverageBasis>('executionDay');
  const [showPrevious, setShowPrevious] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [inspectedDate, setInspectedDate] = useState<string | null>(null);

  const [loadState, setLoadState] = useState<{
    key: string;
    analytics?: CoreRoutineAnalytics;
    comparison?: CoreRoutinesComparison;
    error?: string;
  } | null>(null);
  const [journalEntries, setJournalEntries] = useState<JournalEntry[]>([]);
  const [taskMemos, setTaskMemos] = useState<TaskDailyMemo[]>([]);

  const effectiveRoutineId = useMemo(() => {
    if (
      selectedRoutineId &&
      tasks.some((task) => task.id === selectedRoutineId)
    ) {
      return selectedRoutineId;
    }
    return tasks.find((task) => task.isActive)?.id ?? tasks[0]?.id ?? null;
  }, [selectedRoutineId, tasks]);

  const selectedTask = useMemo(
    () => tasks.find((task) => task.id === effectiveRoutineId) ?? null,
    [tasks, effectiveRoutineId],
  );

  const loadKey = `${effectiveRoutineId ?? ''}:${periodKind}:${anchorDate}:${showPrevious ? '1' : '0'}:${todayYmd}:${nowIso}:${timeEntries.length}:${plans.length}:${completions.length}`;

  useEffect(() => {
    if (!hydrated || !effectiveRoutineId) return;
    let active = true;
    void getCoreRoutineAnalytics({
      tasks,
      completions,
      plans,
      timeEntries,
      routineId: effectiveRoutineId,
      periodKind: periodKind as CoreRoutineAnalyticsPeriodKind,
      anchorDateYmd: anchorDate,
      todayYmd,
      nowIso,
      includePreviousPeriod: showPrevious && periodKind !== 'lifetime',
    })
      .then(async (result) => {
        if (!active) return;
        const cmp = await getCoreRoutinesComparison({
          tasks,
          completions,
          plans,
          timeEntries,
          startYmd: result.current.startDate,
          endYmd: result.current.endDate,
          todayYmd,
          nowIso,
        });
        if (!active) return;
        setLoadState({ key: loadKey, analytics: result, comparison: cmp });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setLoadState({
          key: loadKey,
          error: err instanceof Error ? err.message : String(err),
        });
      });

    return () => {
      active = false;
    };
  }, [
    hydrated,
    tasks,
    completions,
    plans,
    timeEntries,
    effectiveRoutineId,
    periodKind,
    anchorDate,
    todayYmd,
    nowIso,
    showPrevious,
    loadKey,
  ]);

  const isCurrentLoad = loadState?.key === loadKey;
  const analytics =
    effectiveRoutineId != null && loadState?.analytics?.routineId === effectiveRoutineId
      ? loadState.analytics
      : null;
  const comparison =
    effectiveRoutineId != null && loadState?.analytics?.routineId === effectiveRoutineId
      ? loadState.comparison ?? null
      : null;
  const error = isCurrentLoad ? loadState?.error ?? null : null;
  const loading = hydrated && effectiveRoutineId != null && !isCurrentLoad;

  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    void loadAppData()
      .then((data) => {
        if (!active) return;
        setJournalEntries(data.journalEntries);
        setTaskMemos(data.taskDailyMemos);
      })
      .catch(() => {
        if (active) {
          setJournalEntries([]);
          setTaskMemos([]);
        }
      });
    return () => {
      active = false;
    };
  }, [hydrated, effectiveRoutineId]);

  const routineSessionsInView = useMemo(() => {
    if (!effectiveRoutineId || !analytics) return [];
    const { startDate, endDate } = analytics.current;
    return timeEntries
      .filter((entry) => {
        if (entry.taskId !== effectiveRoutineId) return false;
        if (inspectedDate) return entry.date === inspectedDate;
        return entry.date >= startDate && entry.date <= endDate;
      })
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }, [effectiveRoutineId, analytics, timeEntries, inspectedDate]);

  const routineNotesInView = useMemo(() => {
    if (!effectiveRoutineId || !analytics) return { journals: [], memos: [] };
    const { startDate, endDate } = analytics.current;
    const inScope = (date: string) =>
      inspectedDate ? date === inspectedDate : date >= startDate && date <= endDate;
    return {
      journals: journalEntries.filter(
        (entry) =>
          inScope(entry.date) &&
          (entry.routineId === effectiveRoutineId || inspectedDate != null),
      ),
      memos: taskMemos.filter(
        (memo) => memo.taskId === effectiveRoutineId && inScope(memo.date),
      ),
    };
  }, [effectiveRoutineId, analytics, journalEntries, taskMemos, inspectedDate]);

  if (tasks.length === 0) {
    return (
      <p className="py-8 text-sm text-[var(--text-secondary)]">
        {t('review.noRoutinesAvailable')}
      </p>
    );
  }

  const summary = analytics?.current.summary ?? null;
  const activeMetric = summary ? summary.averages[basis] : null;
  const weeklyDelta = analytics?.weeklyChange;
  const monthlyDelta = analytics?.monthlyChange;

  const deltaForBasis = (delta: typeof weeklyDelta) => {
    if (!delta) return null;
    if (basis === 'executionDay') return delta.executionDayAverageDelta;
    if (basis === 'scheduledDay') return delta.scheduledDayAverageDelta;
    return delta.calendarDayAverageDelta;
  };

  return (
    <div className="space-y-5">
      {/* Compact Routine & Period Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <span className="sr-only">{t('review.selectRoutine')}</span>
            <select
              aria-label={t('review.selectRoutine')}
              value={effectiveRoutineId ?? ''}
              onChange={(event) => {
                setInspectedDate(null);
                onSelectRoutineId(event.target.value);
              }}
              className="h-8 max-w-[220px] rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2.5 text-xs font-medium text-[var(--text-primary)]">
              {tasks.map((task) => (
                <option key={task.id} value={task.id}>
                  {task.title}
                  {!task.isActive ? ` (${t('common.archived')})` : ''}
                </option>
              ))}
            </select>
          </label>

          {selectedTask && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => onOpenRoutine(selectedTask.id)}
              aria-label={t('review.adjustRoutine', {
                routine: selectedTask.title,
              })}>
              <ExternalLink size={12} aria-hidden="true" />
              {t('review.adjustRoutineAction')}
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label={t('review.range')}
            className="flex items-center rounded-md border border-[var(--border-subtle)] p-0.5">
            {(['week', 'month', 'lifetime'] as const).map((option) => (
              <Button
                key={option}
                size="xs"
                variant="ghost"
                active={periodKind === option}
                aria-pressed={periodKind === option}
                onClick={() => {
                  setInspectedDate(null);
                  setPeriodKind(option);
                }}>
                {t(`review.period.${option}`)}
              </Button>
            ))}
          </div>

          {periodKind !== 'lifetime' && (
            <>
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label={t('review.previousPeriod')}
                onClick={() => {
                  setInspectedDate(null);
                  setAnchorDate(shiftReviewDate(periodKind, anchorDate, -1));
                }}>
                <ArrowLeft size={14} aria-hidden="true" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label={t('review.nextPeriod')}
                onClick={() => {
                  setInspectedDate(null);
                  setAnchorDate(shiftReviewDate(periodKind, anchorDate, 1));
                }}>
                <ArrowRight size={14} aria-hidden="true" />
              </Button>
              <label className="ml-1 inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={showPrevious}
                  onChange={(event) => setShowPrevious(event.target.checked)}
                  className="accent-[var(--chart-actual)]"
                />
                <span>{t('review.comparePrevious')}</span>
              </label>
            </>
          )}
        </div>
      </div>

      {/* Averaging Basis Selector + Contextual Help */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[var(--text-secondary)]">
            {t('review.averagingBasis')}
          </span>
          <div
            role="group"
            aria-label={t('review.averagingBasis')}
            className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-0.5">
            {(
              ['executionDay', 'scheduledDay', 'calendarDay'] as const
            ).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={basis === option}
                onClick={() => setBasis(option)}
                className={clsx(
                  'rounded px-2.5 py-1 text-xs font-medium transition-colors motion-reduce:transition-none',
                  basis === option
                    ? 'bg-[var(--surface-base)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}>
                {t(`review.basis.${option}`)}
              </button>
            ))}
          </div>
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            active={helpOpen}
            aria-expanded={helpOpen}
            aria-label={t('review.basisHelpLabel')}
            title={t('review.basisHelpLabel')}
            onClick={() => setHelpOpen((prev) => !prev)}>
            <HelpCircle size={14} aria-hidden="true" />
          </Button>
        </div>

        {analytics && (
          <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-[var(--text-muted)]">
            <span>
              {analytics.current.startDate} –{' '}
              {analytics.current.observedEndDate ?? analytics.current.endDate}
            </span>
            {analytics.current.summary.isPartialPeriod && (
              <span className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                {t('review.partialPeriod')}
              </span>
            )}
          </div>
        )}
      </div>

      {helpOpen && (
        <dl className="space-y-1.5 border-y border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <div>
            <dt className="inline font-medium text-[var(--text-primary)]">
              {t('review.basis.executionDay')}:{' '}
            </dt>
            <dd className="inline">{t('review.basisHelp.executionDay')}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-[var(--text-primary)]">
              {t('review.basis.scheduledDay')}:{' '}
            </dt>
            <dd className="inline">{t('review.basisHelp.scheduledDay')}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-[var(--text-primary)]">
              {t('review.basis.calendarDay')}:{' '}
            </dt>
            <dd className="inline">{t('review.basisHelp.calendarDay')}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-[var(--text-primary)]">
              {t('review.dailyInvestmentRatio')}:{' '}
            </dt>
            <dd className="inline">{t('review.basisHelp.ratio')}</dd>
          </div>
        </dl>
      )}

      {error ? (
        <p className="text-sm text-[var(--status-danger-fg)]" role="alert">
          {t('review.loadError')}
        </p>
      ) : loading && !analytics ? (
        <p className="py-4 text-sm text-[var(--text-secondary)]" role="status">
          {t('review.loading')}
        </p>
      ) : analytics && summary && activeMetric ? (
        <>
          {/* Time Investment Ring + Compact Hairline Statistics Strip */}
          <div className="grid grid-cols-1 gap-5 border-y border-[var(--border-subtle)] py-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] lg:items-center">
            <TimeInvestmentRing
              metric={activeMetric}
              basis={basis}
              totalActualMinutes={summary.totalActualMinutes}
              t={t}
            />

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-[var(--border-subtle)] pt-3 text-xs sm:grid-cols-3 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
              <div>
                <dt className="text-[var(--text-muted)]">
                  {t('review.plannedVsActual')}
                </dt>
                <dd className="mt-0.5 tabular-nums font-medium text-[var(--text-primary)]">
                  {summary.totalPlannedMinutes != null
                    ? `${formatReviewMinutes(summary.totalActualMinutes, t)} / ${formatReviewMinutes(summary.totalPlannedMinutes, t)}`
                    : formatReviewMinutes(summary.totalActualMinutes, t)}
                </dd>
                <dd className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {summary.varianceMinutes != null
                    ? summary.untargetedActualMinutes > 0
                      ? `${formatReviewVariance(summary.varianceMinutes, t)} · ${t('review.openEndedTime')}: ${formatReviewMinutes(summary.untargetedActualMinutes, t)}`
                      : formatReviewVariance(summary.varianceMinutes, t)
                    : t('task.noTargetShort')}
                </dd>
              </div>

              <div>
                <dt className="text-[var(--text-muted)]">
                  {t('review.executedVsScheduled')}
                </dt>
                <dd className="mt-0.5 tabular-nums font-medium text-[var(--text-primary)]">
                  {summary.scheduledExecutedDays} / {summary.scheduledDays}{' '}
                  {t('review.daysShort')}
                </dd>
                <dd className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {t('review.completedDaysCount', {
                    count: summary.completedDays,
                  })}
                </dd>
              </div>

              <div>
                <dt className="text-[var(--text-muted)]">
                  {t('review.targetAttainment')}
                </dt>
                <dd className="mt-0.5 tabular-nums font-medium text-[var(--text-primary)]">
                  {summary.targetedScheduledDays === 0
                    ? t('task.noTargetShort')
                    : summary.targetAttainmentRatePct == null
                      ? t('review.unavailable')
                      : `${summary.targetAttainmentRatePct.toFixed(0)}%`}
                </dd>
                <dd className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {summary.targetedScheduledDays === 0
                    ? t('review.excludedFromTarget')
                    : t('review.targetAchievedDays', {
                        achieved: summary.targetAchievedDays,
                        scheduled: summary.targetedScheduledDays,
                      })}
                </dd>
              </div>

              <div>
                <dt className="text-[var(--text-muted)]">
                  {t('review.weeklyChange')}
                </dt>
                <dd className="mt-0.5 tabular-nums font-medium text-[var(--text-primary)]">
                  {formatSignedAverageDelta(deltaForBasis(weeklyDelta), t)}
                </dd>
                <dd className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {weeklyDelta
                    ? formatReviewVariance(weeklyDelta.actualMinutesDelta, t)
                    : t('review.unavailable')}
                </dd>
              </div>

              <div>
                <dt className="text-[var(--text-muted)]">
                  {t('review.monthlyChange')}
                </dt>
                <dd className="mt-0.5 tabular-nums font-medium text-[var(--text-primary)]">
                  {formatSignedAverageDelta(deltaForBasis(monthlyDelta), t)}
                </dd>
                <dd className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {monthlyDelta
                    ? formatReviewVariance(monthlyDelta.actualMinutesDelta, t)
                    : t('review.unavailable')}
                </dd>
              </div>

              <div>
                <dt className="text-[var(--text-muted)]">
                  {t('review.unscheduledExecution')}
                </dt>
                <dd className="mt-0.5 tabular-nums font-medium text-[var(--text-primary)]">
                  {formatReviewMinutes(summary.unscheduledActualMinutes, t)}
                </dd>
                <dd className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {summary.skippedDays > 0
                    ? t('review.skippedDaysCount', {
                        count: summary.skippedDays,
                      })
                    : t('review.overtimeSummary', {
                        duration: formatReviewMinutes(
                          summary.overtimeMinutes,
                          t,
                        ),
                      })}
                </dd>
              </div>
            </dl>
          </div>

          {summary.overlappingSessionsDetected > 0 && (
            <p className="text-xs text-[var(--text-muted)]">
              {t('review.overlapNotice', {
                count: summary.overlappingSessionsDetected,
              })}
            </p>
          )}

          {/* Routine Trend Line Chart */}
          <RoutineTrendChart
            current={analytics.current}
            previous={analytics.previous}
            trendBuckets={analytics.trendBuckets}
            basis={basis}
            showPrevious={showPrevious && periodKind !== 'lifetime'}
            selectedDate={inspectedDate}
            onSelectDate={setInspectedDate}
            locale={locale}
            t={t}
          />

          {/* Associated Sessions & Journal History */}
          <section
            aria-labelledby="routine-history-heading"
            className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
            <div className="flex items-baseline justify-between gap-2">
              <h3
                id="routine-history-heading"
                className="text-sm font-semibold text-[var(--text-primary)]">
                {t('review.associatedSessions')}
                {inspectedDate ? ` · ${inspectedDate}` : ''}
              </h3>
              <span className="tabular-nums text-xs text-[var(--text-muted)]">
                {t('review.sessionCount', {
                  count: routineSessionsInView.length,
                })}
              </span>
            </div>

            {routineSessionsInView.length === 0 ? (
              <p className="py-2 text-xs text-[var(--text-muted)]">
                {t('review.noSessionsInPeriod')}
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-subtle)]">
                {routineSessionsInView.slice(0, 15).map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-center justify-between gap-3 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2.5 tabular-nums">
                      <span className="font-medium text-[var(--text-primary)]">
                        {entry.date}
                      </span>
                      <span className="text-[var(--text-muted)]">
                        {formatClockRange(
                          entry.startedAt,
                          entry.endedAt,
                          entry.pausedAt,
                          locale,
                          t,
                        )}
                      </span>
                    </div>
                    <span className="shrink-0 tabular-nums font-medium text-[var(--text-primary)]">
                      {entry.endedAt == null
                        ? entry.pausedAt
                          ? t('timer.paused')
                          : t('timer.running')
                        : formatReviewMinutes(entry.minutes, t)}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {(routineNotesInView.journals.length > 0 ||
              routineNotesInView.memos.length > 0) && (
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                <h4 className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                  <NotebookPen size={12} aria-hidden="true" />
                  {t('review.journalContext')}
                </h4>
                <ul className="space-y-1 text-xs text-[var(--text-secondary)]">
                  {routineNotesInView.journals.map((entry) => (
                    <li key={entry.id} className="pointer-coarse:wrap-break-word whitespace-pre-wrap">
                      <span className="mr-2 tabular-nums text-[var(--text-muted)]">
                        {entry.date}
                      </span>
                      {entry.text}
                    </li>
                  ))}
                  {routineNotesInView.memos.map((memo) => (
                    <li key={`memo-${memo.id}`} className="pointer-coarse:wrap-break-word whitespace-pre-wrap">
                      <span className="mr-2 tabular-nums text-[var(--text-muted)]">
                        {memo.date}
                      </span>
                      {memo.text}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* Horizontal Comparison Across Routines */}
          {comparison && (
            <RoutineComparisonBars
              comparison={comparison}
              tasks={tasks}
              basis={basis}
              selectedRoutineId={effectiveRoutineId}
              onSelectRoutine={(routineId) => {
                setInspectedDate(null);
                onSelectRoutineId(routineId);
              }}
              t={t}
            />
          )}
        </>
      ) : null}
    </div>
  );
}
