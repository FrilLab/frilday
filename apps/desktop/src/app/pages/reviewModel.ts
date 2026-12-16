import { buildWeekDates, startOfWeekMonday, toYmd } from '../../shared/utils/date';

export type ReviewRangeMode = 'day' | 'week';

export function getReviewRange(mode: ReviewRangeMode, dateYmd: string) {
  if (mode === 'day') {
    return { startYmd: dateYmd, endYmd: dateYmd };
  }

  const weekStartYmd = toYmd(
    startOfWeekMonday(new Date(`${dateYmd}T00:00:00`)),
  );
  return {
    startYmd: weekStartYmd,
    endYmd: buildWeekDates(weekStartYmd)[6] ?? weekStartYmd,
  };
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
