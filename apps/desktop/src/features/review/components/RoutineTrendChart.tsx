import { useMemo, useState } from 'react';
import clsx from 'clsx';
import type {
  CoreAverageBasis,
  CoreRoutineAnalyticsPeriod,
  CoreRoutineDayPoint,
  CoreRoutineTrendBucket,
} from '../../../infrastructure/tauri/core';
import {
  formatAverageMinutes,
  formatRatioPercent,
  formatReviewMinutes,
} from '../../../app/pages/reviewModel';

type ChartViewMode = 'duration' | 'averageTrend';

const WIDTH = 640;
const HEIGHT = 210;
const PAD_LEFT = 42;
const PAD_RIGHT = 14;
const PAD_TOP = 14;
const PAD_BOTTOM = 26;
const PLOT_W = WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_H = HEIGHT - PAD_TOP - PAD_BOTTOM;

function xForIndex(index: number, count: number): number {
  if (count <= 1) return PAD_LEFT + PLOT_W / 2;
  return PAD_LEFT + (index / (count - 1)) * PLOT_W;
}

function yForValue(value: number, maxVal: number): number {
  const safeMax = Math.max(1, maxVal);
  return PAD_TOP + PLOT_H - (Math.max(0, value) / safeMax) * PLOT_H;
}

function buildPolyline(coords: Array<{ x: number; y: number }>): string {
  return coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
}

function statusLabel(
  point: CoreRoutineDayPoint,
  t: (key: string) => string,
): string {
  switch (point.status) {
    case 'future':
      return t('review.status.future');
    case 'incompleteSession':
      return t('review.status.incompleteSession');
    case 'executed':
      return t('review.status.executed');
    case 'zeroDurationRecorded':
      return t('review.status.zeroDurationRecorded');
    case 'noRecord':
      return t('review.status.noRecord');
    case 'skipped':
      return t('review.status.skipped');
    case 'unscheduledExecution':
      return t('review.status.unscheduledExecution');
    case 'notScheduled':
      return t('review.status.notScheduled');
  }
}

export function RoutineTrendChart(props: {
  current: CoreRoutineAnalyticsPeriod;
  previous: CoreRoutineAnalyticsPeriod | null;
  trendBuckets: CoreRoutineTrendBucket[];
  basis: CoreAverageBasis;
  showPrevious: boolean;
  selectedDate: string | null;
  onSelectDate: (dateYmd: string | null) => void;
  locale: string;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const {
    current,
    previous,
    trendBuckets,
    basis,
    showPrevious,
    selectedDate,
    onSelectDate,
    locale,
    t,
  } = props;

  const defaultMode: ChartViewMode =
    current.points.length > 45 ? 'averageTrend' : 'duration';
  const [chartMode, setChartMode] = useState<ChartViewMode>(defaultMode);
  const [inspectedBucketIdx, setInspectedBucketIdx] = useState<number | null>(
    null,
  );

  const effectiveMode: ChartViewMode =
    current.points.length === 0 && trendBuckets.length > 0
      ? 'averageTrend'
      : chartMode;

  const durationPoints = current.points;
  const previousPoints = useMemo(
    () => (showPrevious ? previous?.points ?? [] : []),
    [showPrevious, previous],
  );

  const durationMax = useMemo(() => {
    let max = 30;
    for (const pt of durationPoints) {
      max = Math.max(max, pt.actualMinutes, pt.plannedMinutes ?? 0);
    }
    for (const pt of previousPoints) {
      max = Math.max(max, pt.actualMinutes);
    }
    return Math.ceil(max / 15) * 15;
  }, [durationPoints, previousPoints]);

  const plannedTargetSegments = useMemo(() => {
    const segments: Array<Array<{ x: number; y: number }>> = [];
    let currentSegment: Array<{ x: number; y: number }> = [];
    durationPoints.forEach((pt, idx) => {
      if (pt.plannedMinutes != null) {
        currentSegment.push({
          x: xForIndex(idx, durationPoints.length),
          y: yForValue(pt.plannedMinutes, durationMax),
        });
      } else if (currentSegment.length > 0) {
        segments.push(currentSegment);
        currentSegment = [];
      }
    });
    if (currentSegment.length > 0) {
      segments.push(currentSegment);
    }
    return segments;
  }, [durationPoints, durationMax]);

  const hasAnyPlannedTarget = durationPoints.some(
    (pt) => pt.plannedMinutes != null,
  );

  const bucketValues = useMemo(
    () =>
      trendBuckets.map((bucket) => {
        const metric = bucket.averages[basis];
        return {
          bucket,
          avg: metric.averageMinutes,
          ratio: metric.dailyInvestmentRatioPct,
          denom: metric.denominatorDays,
        };
      }),
    [trendBuckets, basis],
  );

  const bucketMax = useMemo(() => {
    const peak = bucketValues.reduce(
      (max, item) => Math.max(max, item.avg ?? 0),
      0,
    );
    return Math.max(15, Math.ceil(peak / 15) * 15);
  }, [bucketValues]);

  const inspectedPoint =
    durationPoints.find((pt) => pt.date === selectedDate) ??
    durationPoints.find((pt) => !pt.isFuture && pt.actualMinutes > 0) ??
    durationPoints[durationPoints.length - 1] ??
    null;

  const inspectedBucket =
    inspectedBucketIdx != null
      ? bucketValues[inspectedBucketIdx] ?? null
      : bucketValues[bucketValues.length - 1] ?? null;

  const formatShortDate = (ymd: string) => {
    const [year, month, day] = ymd.split('-').map(Number);
    return new Intl.DateTimeFormat(locale, {
      month: 'numeric',
      day: 'numeric',
    }).format(new Date(year, month - 1, day, 12));
  };

  const yTicks = (maxValue: number) => [0, Math.round(maxValue / 2), maxValue];

  return (
    <section
      aria-labelledby="routine-trend-chart-heading"
      className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h3
            id="routine-trend-chart-heading"
            className="text-sm font-semibold text-[var(--text-primary)]">
            {effectiveMode === 'duration'
              ? t('review.routineTrendTitle')
              : t('review.averageTrendTitle')}
          </h3>

          <div
            role="group"
            aria-label={t('review.chartMode')}
            className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-0.5 text-[11px]">
            <button
              type="button"
              aria-pressed={effectiveMode === 'duration'}
              disabled={durationPoints.length === 0}
              onClick={() => setChartMode('duration')}
              className={clsx(
                'rounded px-2 py-0.5 font-medium transition-colors motion-reduce:transition-none',
                effectiveMode === 'duration'
                  ? 'bg-[var(--surface-base)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}>
              {t('review.occurrenceDuration')}
            </button>
            <button
              type="button"
              aria-pressed={effectiveMode === 'averageTrend'}
              disabled={trendBuckets.length === 0}
              onClick={() => setChartMode('averageTrend')}
              className={clsx(
                'rounded px-2 py-0.5 font-medium transition-colors motion-reduce:transition-none',
                effectiveMode === 'averageTrend'
                  ? 'bg-[var(--surface-base)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}>
              {t('review.averageDurationTrend')}
            </button>
          </div>
        </div>

        {/* Legend */}
        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-0.5 w-3.5 bg-[var(--chart-actual)]"
              aria-hidden="true"
            />
            {effectiveMode === 'duration'
              ? t('review.actual')
              : t('review.averageDuration')}
          </span>
          {effectiveMode === 'duration' && hasAnyPlannedTarget && (
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-0.5 w-3.5 bg-[var(--chart-planned)]"
                aria-hidden="true"
              />
              {t('review.plannedTarget')}
            </span>
          )}
          {effectiveMode === 'duration' &&
            showPrevious &&
            previousPoints.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-0.5 w-3.5 border-t border-dashed border-[var(--chart-previous)]"
                  aria-hidden="true"
                />
                {t('review.previousPeriod')}
              </span>
            )}
        </div>
      </div>

      {effectiveMode === 'duration' ? (
        durationPoints.length === 0 ? (
          <p className="py-6 text-xs text-[var(--text-muted)]">
            {t('review.noRoutineHistory')}
          </p>
        ) : (
          <div>
            <svg
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              className="h-auto w-full select-none"
              role="img"
              aria-label={t('review.routineTrendTitle')}>
              {/* Horizontal grid lines */}
              {yTicks(durationMax).map((tickVal) => {
                const y = yForValue(tickVal, durationMax);
                return (
                  <g key={tickVal}>
                    <line
                      x1={PAD_LEFT}
                      y1={y}
                      x2={WIDTH - PAD_RIGHT}
                      y2={y}
                      stroke="var(--chart-grid)"
                      strokeWidth="1"
                    />
                    <text
                      x={PAD_LEFT - 6}
                      y={y}
                      textAnchor="end"
                      dominantBaseline="central"
                      fill="var(--text-muted)"
                      fontSize="10"
                      style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {tickVal}m
                    </text>
                  </g>
                );
              })}

              {/* Previous period neutral dashed comparison line */}
              {showPrevious && previousPoints.length > 1 && (
                <polyline
                  fill="none"
                  stroke="var(--chart-previous)"
                  strokeWidth="1.5"
                  strokeDasharray="4 4"
                  points={buildPolyline(
                    previousPoints.map((pt, idx) => ({
                      x: xForIndex(
                        idx,
                        Math.max(durationPoints.length, previousPoints.length),
                      ),
                      y: yForValue(pt.actualMinutes, durationMax),
                    })),
                  )}
                />
              )}

              {/* Historical planned target series (Fril yellow #FFCD49), broken cleanly across no-target days */}
              {plannedTargetSegments.map((segment, segIdx) =>
                segment.length > 1 ? (
                  <polyline
                    key={`planned-seg-${segIdx}`}
                    fill="none"
                    stroke="var(--chart-planned)"
                    strokeWidth="2"
                    points={buildPolyline(segment)}
                  />
                ) : null,
              )}

              {/* Actual tracked duration series (Fril blue #1186CE) for observed dates */}
              {durationPoints.filter((pt) => !pt.isFuture).length > 1 && (
                <polyline
                  fill="none"
                  stroke="var(--chart-actual)"
                  strokeWidth="2.25"
                  points={buildPolyline(
                    durationPoints
                      .map((pt, idx) => ({ pt, idx }))
                      .filter(({ pt }) => !pt.isFuture)
                      .map(({ pt, idx }) => ({
                        x: xForIndex(idx, durationPoints.length),
                        y: yForValue(pt.actualMinutes, durationMax),
                      })),
                  )}
                />
              )}

              {/* Interactive data points */}
              {durationPoints.map((pt, idx) => {
                const x = xForIndex(idx, durationPoints.length);
                const yActual = yForValue(pt.actualMinutes, durationMax);
                const yPlanned =
                  pt.plannedMinutes != null
                    ? yForValue(pt.plannedMinutes, durationMax)
                    : null;
                const isSelected = inspectedPoint?.date === pt.date;
                const showLabel =
                  durationPoints.length <= 10 ||
                  idx === 0 ||
                  idx === durationPoints.length - 1 ||
                  idx % Math.ceil(durationPoints.length / 7) === 0;

                return (
                  <g key={pt.date}>
                    {showLabel && (
                      <text
                        x={x}
                        y={HEIGHT - 8}
                        textAnchor="middle"
                        fill="var(--text-muted)"
                        fontSize="10"
                        style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {formatShortDate(pt.date)}
                      </text>
                    )}

                    {isSelected && (
                      <line
                        x1={x}
                        y1={PAD_TOP}
                        x2={x}
                        y2={PAD_TOP + PLOT_H}
                        stroke="var(--border-strong)"
                        strokeWidth="1"
                        strokeDasharray="2 2"
                      />
                    )}

                    {yPlanned != null && (pt.plannedMinutes ?? 0) > 0 && (
                      <circle
                        cx={x}
                        cy={yPlanned}
                        r={isSelected ? 3.5 : 2.5}
                        fill="var(--chart-planned)"
                      />
                    )}

                    {!pt.isFuture && (
                      <circle
                        cx={x}
                        cy={yActual}
                        r={isSelected ? 4.5 : 3}
                        fill="var(--chart-actual)"
                        stroke="var(--surface-base)"
                        strokeWidth="1.5"
                      />
                    )}

                    {/* Keyboard & pointer hit target */}
                    <rect
                      x={x - Math.max(8, PLOT_W / (durationPoints.length * 2))}
                      y={PAD_TOP}
                      width={Math.max(16, PLOT_W / durationPoints.length)}
                      height={PLOT_H}
                      fill="transparent"
                      tabIndex={0}
                      role="button"
                      aria-label={`${pt.date}: ${t('review.actual')} ${pt.actualMinutes}m, ${t('review.planned')} ${pt.plannedMinutes != null ? `${pt.plannedMinutes}m` : t('task.noTargetShort')}, ${statusLabel(pt, t)}`}
                      onClick={() =>
                        onSelectDate(selectedDate === pt.date ? null : pt.date)
                      }
                      onFocus={() => onSelectDate(pt.date)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onSelectDate(pt.date);
                        }
                      }}
                      className="cursor-pointer outline-none"
                    />
                  </g>
                );
              })}
            </svg>

            {/* Point inspection readout */}
            {inspectedPoint && (
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="tabular-nums font-medium text-[var(--text-primary)]">
                    {inspectedPoint.date}
                  </span>
                  <span className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                    {statusLabel(inspectedPoint, t)}
                  </span>
                  {inspectedPoint.isCompleted && (
                    <span className="text-[11px] text-[var(--text-muted)]">
                      · {t('schedule.completed')}
                    </span>
                  )}
                  {inspectedPoint.isCurrentDay && (
                    <span className="text-[11px] text-[var(--text-muted)]">
                      · {t('review.inProgressDay')}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 tabular-nums text-[var(--text-secondary)]">
                  <span>
                    {t('review.actual')}:{' '}
                    <strong className="font-medium text-[var(--text-primary)]">
                      {formatReviewMinutes(inspectedPoint.actualMinutes, t)}
                    </strong>
                  </span>
                  <span>
                    {t('review.plannedTarget')}:{' '}
                    {inspectedPoint.plannedMinutes != null
                      ? formatReviewMinutes(inspectedPoint.plannedMinutes, t)
                      : t('task.noTargetShort')}
                  </span>
                  {inspectedPoint.overtimeMinutes > 0 && (
                    <span>
                      {t('timer.overtime')}: +
                      {formatReviewMinutes(inspectedPoint.overtimeMinutes, t)}
                    </span>
                  )}
                  {selectedDate != null && (
                    <button
                      type="button"
                      onClick={() => onSelectDate(null)}
                      className="text-[11px] text-[var(--text-muted)] underline hover:text-[var(--text-primary)]">
                      {t('review.showFullPeriod')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      ) : bucketValues.length === 0 ? (
        <p className="py-6 text-xs text-[var(--text-muted)]">
          {t('review.noRoutineHistory')}
        </p>
      ) : (
        <div>
          <svg
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            className="h-auto w-full select-none"
            role="img"
            aria-label={t('review.averageDurationTrend')}>
            {yTicks(bucketMax).map((tickVal) => {
              const y = yForValue(tickVal, bucketMax);
              return (
                <g key={tickVal}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={WIDTH - PAD_RIGHT}
                    y2={y}
                    stroke="var(--chart-grid)"
                    strokeWidth="1"
                  />
                  <text
                    x={PAD_LEFT - 6}
                    y={y}
                    textAnchor="end"
                    dominantBaseline="central"
                    fill="var(--text-muted)"
                    fontSize="10"
                    style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {tickVal}m
                  </text>
                </g>
              );
            })}

            {bucketValues.filter((item) => item.avg != null).length > 1 && (
              <polyline
                fill="none"
                stroke="var(--chart-actual)"
                strokeWidth="2.25"
                points={buildPolyline(
                  bucketValues
                    .map((item, idx) => ({ item, idx }))
                    .filter(({ item }) => item.avg != null)
                    .map(({ item, idx }) => ({
                      x: xForIndex(idx, bucketValues.length),
                      y: yForValue(item.avg ?? 0, bucketMax),
                    })),
                )}
              />
            )}

            {bucketValues.map((item, idx) => {
              const x = xForIndex(idx, bucketValues.length);
              const isSelected = inspectedBucket?.bucket.startDate === item.bucket.startDate;
              const showLabel =
                bucketValues.length <= 8 ||
                idx === 0 ||
                idx === bucketValues.length - 1 ||
                idx % Math.ceil(bucketValues.length / 6) === 0;

              return (
                <g key={item.bucket.startDate}>
                  {showLabel && (
                    <text
                      x={x}
                      y={HEIGHT - 8}
                      textAnchor="middle"
                      fill="var(--text-muted)"
                      fontSize="10"
                      style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {formatShortDate(item.bucket.startDate)}
                    </text>
                  )}

                  {item.avg != null && (
                    <circle
                      cx={x}
                      cy={yForValue(item.avg, bucketMax)}
                      r={isSelected ? 4.5 : 3}
                      fill="var(--chart-actual)"
                      stroke="var(--surface-base)"
                      strokeWidth="1.5"
                    />
                  )}

                  <rect
                    x={x - Math.max(10, PLOT_W / (bucketValues.length * 2))}
                    y={PAD_TOP}
                    width={Math.max(20, PLOT_W / bucketValues.length)}
                    height={PLOT_H}
                    fill="transparent"
                    tabIndex={0}
                    role="button"
                    aria-label={`${item.bucket.startDate} – ${item.bucket.endDate}: ${formatAverageMinutes(item.avg, t)}`}
                    onClick={() => setInspectedBucketIdx(idx)}
                    onFocus={() => setInspectedBucketIdx(idx)}
                    className="cursor-pointer outline-none"
                  />
                </g>
              );
            })}
          </svg>

          {inspectedBucket && (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-xs tabular-nums">
              <span className="font-medium text-[var(--text-primary)]">
                {inspectedBucket.bucket.startDate} –{' '}
                {inspectedBucket.bucket.endDate}
                {inspectedBucket.bucket.isPartialPeriod && (
                  <span className="ml-1.5 font-normal text-[var(--text-muted)]">
                    ({t('review.partialPeriod')})
                  </span>
                )}
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[var(--text-secondary)]">
                <span>
                  {t('review.averageDuration')}:{' '}
                  <strong className="font-medium text-[var(--text-primary)]">
                    {formatAverageMinutes(inspectedBucket.avg, t)}
                  </strong>
                </span>
                <span>
                  {t('review.of24h')}:{' '}
                  {formatRatioPercent(inspectedBucket.ratio, t)}
                </span>
                <span>
                  {t('review.totalTracked')}:{' '}
                  {formatReviewMinutes(
                    inspectedBucket.bucket.totalActualMinutes,
                    t,
                  )}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
