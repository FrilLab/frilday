import { describe, expect, test } from 'bun:test';
import {
  formatAverageMinutes,
  formatRatioPercent,
  formatReviewMinutes,
  formatReviewVariance,
  getReviewRange,
  shiftReviewDate,
} from '../src/app/pages/reviewModel';

const t = (key: string) => ({
  'time.hourShort': 'h',
  'time.minuteShort': 'm',
  'review.unavailable': 'Unavailable',
})[key] ?? key;

describe('Review view formatting and ranges', () => {
  test('uses a single local date for day review', () => {
    expect(getReviewRange('day', '2026-12-16')).toEqual({
      startYmd: '2026-12-16',
      endYmd: '2026-12-16',
    });
  });

  test('uses Monday through Sunday for week review regardless of selected day', () => {
    expect(getReviewRange('week', '2026-12-20')).toEqual({
      startYmd: '2026-12-14',
      endYmd: '2026-12-20',
    });
  });

  test('computes full month bounds including leap years and safe month shifting', () => {
    expect(getReviewRange('month', '2024-02-15')).toEqual({
      startYmd: '2024-02-01',
      endYmd: '2024-02-29',
    });
    expect(getReviewRange('month', '2026-02-15')).toEqual({
      startYmd: '2026-02-01',
      endYmd: '2026-02-28',
    });
    expect(shiftReviewDate('month', '2026-03-31', -1)).toBe('2026-02-28');
  });

  test('keeps hours uncapped and displays positive or negative variance explicitly', () => {
    expect(formatReviewMinutes(187, t)).toBe('3h 7m');
    expect(formatReviewVariance(187, t)).toBe('+3h 7m');
    expect(formatReviewVariance(-187, t)).toBe('−3h 7m');
    expect(formatReviewVariance(0, t)).toBe('0m');
  });

  test('formats average minutes and 24-hour investment ratios with unavailable fallback', () => {
    expect(formatAverageMinutes(null, t)).toBe('Unavailable');
    expect(formatRatioPercent(null, t)).toBe('Unavailable');
    expect(formatAverageMinutes(37.5, t)).toBe('37.5m');
    expect(formatRatioPercent(2.604, t)).toBe('2.60%');
  });
});
