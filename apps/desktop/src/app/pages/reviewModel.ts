import {
  buildWeekDates,
  startOfWeekMonday,
  toYmd,
} from '../../shared/utils/date';

export type ReviewRangeMode = 'day' | 'week' | 'month';
export type ReviewSubTab = 'overview' | 'routines' | 'history';

export function getReviewRange(mode: ReviewRangeMode, dateYmd: string) {
  if (mode === 'day') {
    return { startYmd: dateYmd, endYmd: dateYmd };
  }

  if (mode === 'month') {
    const [year, month] = dateYmd.split('-').map(Number);
    const start = new Date(year, month - 1, 1, 12);
    const end = new Date(year, month, 0, 12);
    return {
      startYmd: toYmd(start),
      endYmd: toYmd(end),
    };
  }

  const weekStartYmd = toYmd(
    startOfWeekMonday(new Date(`${dateYmd}T12:00:00`)),
  );
  return {
    startYmd: weekStartYmd,
    endYmd: buildWeekDates(weekStartYmd)[6] ?? weekStartYmd,
  };
}

export function shiftReviewDate(
  mode: ReviewRangeMode,
  dateYmd: string,
  direction: -1 | 1,
): string {
  const [year, month, day] = dateYmd.split('-').map(Number);
  if (mode === 'month') {
    const first = new Date(year, month - 1 + direction, 1, 12);
    const maxDay = new Date(
      first.getFullYear(),
      first.getMonth() + 1,
      0,
      12,
    ).getDate();
    return toYmd(
      new Date(
        first.getFullYear(),
        first.getMonth(),
        Math.min(day, maxDay),
        12,
      ),
    );
  }
  const date = new Date(year, month - 1, day, 12);
  date.setDate(date.getDate() + direction * (mode === 'week' ? 7 : 1));
  return toYmd(date);
}

export function formatReviewMinutes(
  minutes: number,
  t: (key: string) => string,
): string {
  const value = Math.max(0, Math.floor(minutes));
  const hours = Math.floor(value / 60);
  const remainder = value % 60;

  if (hours === 0) return `${remainder}${t('time.minuteShort')}`;
  if (remainder === 0) return `${hours}${t('time.hourShort')}`;
  return `${hours}${t('time.hourShort')} ${remainder}${t('time.minuteShort')}`;
}

export function formatReviewVariance(
  minutes: number,
  t: (key: string) => string,
): string {
  const sign = minutes > 0 ? '+' : minutes < 0 ? '−' : '';
  return `${sign}${formatReviewMinutes(Math.abs(minutes), t)}`;
}

export function formatAverageMinutes(
  minutes: number | null,
  t: (key: string) => string,
): string {
  if (minutes == null || !Number.isFinite(minutes)) {
    return t('review.unavailable');
  }
  if (minutes >= 60) {
    const rounded = Math.round(minutes);
    return formatReviewMinutes(rounded, t);
  }
  const display =
    Math.abs(minutes - Math.round(minutes)) < 0.05
      ? String(Math.round(minutes))
      : minutes.toFixed(1);
  return `${display}${t('time.minuteShort')}`;
}

export function formatRatioPercent(
  pct: number | null,
  t: (key: string) => string,
): string {
  if (pct == null || !Number.isFinite(pct)) {
    return t('review.unavailable');
  }
  return `${pct.toFixed(pct >= 10 ? 1 : 2)}%`;
}

export function formatSignedAverageDelta(
  delta: number | null,
  t: (key: string) => string,
): string {
  if (delta == null || !Number.isFinite(delta)) {
    return t('review.unavailable');
  }
  const sign = delta > 0.04 ? '+' : delta < -0.04 ? '−' : '';
  const abs = Math.abs(delta);
  const formatted =
    abs >= 60
      ? formatReviewMinutes(Math.round(abs), t)
      : `${abs.toFixed(abs >= 10 ? 0 : 1)}${t('time.minuteShort')}`;
  return `${sign}${formatted}`;
}
