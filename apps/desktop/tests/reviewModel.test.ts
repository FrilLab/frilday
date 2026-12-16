import { describe, expect, test } from 'bun:test';
import {
  formatReviewMinutes,
  formatReviewVariance,
  getReviewRange,
} from '../src/app/pages/reviewModel';

const t = (key: string) => ({
  'time.hourShort': 'h',
  'time.minuteShort': 'm',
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

  test('keeps hours uncapped and displays positive or negative variance explicitly', () => {
    expect(formatReviewMinutes(187, t)).toBe('3h 7m');
    expect(formatReviewVariance(187, t)).toBe('+3h 7m');
    expect(formatReviewVariance(-187, t)).toBe('−3h 7m');
    expect(formatReviewVariance(0, t)).toBe('0m');
  });
});
