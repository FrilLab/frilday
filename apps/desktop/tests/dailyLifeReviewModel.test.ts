import { describe, expect, test } from 'bun:test';
import { getReadingReviewContext } from '../src/features/review/dailyLifeReviewModel';
import type { ReadingAcknowledgement, ReadingDue, ReadingItem } from '../src/shared/types';

const item = (id: string, isArchived: boolean): ReadingItem => ({
  id,
  title: id,
  source: null,
  originalText: `Passage ${id}`,
  translation: null,
  scheduleKind: 'daily',
  daysOfWeek: [],
  scheduledMinutesAfterMidnight: null,
  position: 0,
  isArchived,
  createdAtMillis: 1,
  updatedAtMillis: 1,
});

describe('daily life review context', () => {
  test('keeps acknowledged readings after their item is archived or rescheduled', () => {
    const archived = item('archived', true);
    const rescheduled = item('rescheduled', false);
    const dueItem = item('due-unread', false);
    const due: ReadingDue[] = [{ item: dueItem, isRead: false }];
    const acknowledgements: ReadingAcknowledgement[] = [
      { itemId: archived.id, date: '2026-01-05', readAtMillis: 100 },
      { itemId: rescheduled.id, date: '2026-01-05', readAtMillis: 200 },
      { itemId: archived.id, date: '2026-01-04', readAtMillis: 300 },
    ];

    expect(getReadingReviewContext(due, [archived, rescheduled, dueItem], acknowledgements, '2026-01-05'))
      .toEqual([
        { item: archived, isRead: true },
        { item: rescheduled, isRead: true },
        { item: dueItem, isRead: false },
      ]);
  });
});
