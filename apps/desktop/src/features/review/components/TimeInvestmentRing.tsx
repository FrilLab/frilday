import type {
  CoreAverageBasis,
  CoreAverageMetric,
} from '../../../infrastructure/tauri/core';
import {
  formatAverageMinutes,
  formatRatioPercent,
  formatReviewMinutes,
} from '../../../app/pages/reviewModel';

export function TimeInvestmentRing(props: {
  metric: CoreAverageMetric;
  basis: CoreAverageBasis;
  totalActualMinutes: number;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { metric, basis, totalActualMinutes, t } = props;
  const pct = metric.dailyInvestmentRatioPct;
  const clampedPct = pct == null ? 0 : Math.min(100, Math.max(0, pct));

  const radius = 42;
  const strokeWidth = 7;
  const circumference = 2 * Math.PI * radius;
  const arcLength = (clampedPct / 100) * circumference;

  const basisLabel =
    basis === 'executionDay'
      ? t('review.basis.executionDay')
      : basis === 'scheduledDay'
        ? t('review.basis.scheduledDay')
        : t('review.basis.calendarDay');

  const denominatorLabel =
    basis === 'executionDay'
      ? t('review.denominator.executionDays', { count: metric.denominatorDays })
      : basis === 'scheduledDay'
        ? t('review.denominator.scheduledDays', { count: metric.denominatorDays })
        : t('review.denominator.calendarDays', { count: metric.denominatorDays });

  return (
    <div className="flex items-center gap-4">
      <div
        className="relative size-[104px] shrink-0"
        role="img"
        aria-label={t('review.investmentRingAria', {
          ratio: formatRatioPercent(pct, t),
          basis: basisLabel,
        })}>
        <svg viewBox="0 0 104 104" className="size-full" aria-hidden="true">
          <circle
            cx="52"
            cy="52"
            r={radius}
            fill="none"
            stroke="var(--accent-track)"
            strokeWidth={strokeWidth}
          />
          {pct != null && clampedPct > 0 && (
            <circle
              cx="52"
              cy="52"
              r={radius}
              fill="none"
              stroke="var(--chart-actual)"
              strokeWidth={strokeWidth}
              strokeDasharray={`${Math.max(arcLength, 2)} ${circumference}`}
              strokeLinecap="butt"
              transform="rotate(-90 52 52)"
            />
          )}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="tabular-nums text-sm font-semibold text-[var(--text-primary)]">
            {formatRatioPercent(pct, t)}
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">
            {t('review.of24h')}
          </span>
        </div>
      </div>

      <div className="min-w-0 space-y-1">
        <div className="text-xs font-medium text-[var(--text-secondary)]">
          {t('review.dailyInvestmentRatio')} · {basisLabel}
        </div>
        <div className="tabular-nums text-xl font-semibold tracking-tight text-[var(--text-primary)]">
          {formatAverageMinutes(metric.averageMinutes, t)}
          <span className="ml-1 text-xs font-normal text-[var(--text-muted)]">
            / {t('review.dayUnit')}
          </span>
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums text-xs text-[var(--text-muted)]">
          <span>{denominatorLabel}</span>
          <span>·</span>
          <span>
            {t('review.totalTracked')}:{' '}
            {formatReviewMinutes(totalActualMinutes, t)}
          </span>
        </div>
      </div>
    </div>
  );
}
