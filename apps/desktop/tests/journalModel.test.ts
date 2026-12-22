import { describe, expect, test } from 'bun:test';
import { draftAfterQuickMemoSave, shiftJournalDate } from '../src/features/journal/journalModel';

describe('Journal draft and date helpers', () => {
  test('clears only the draft value that was saved', () => {
    expect(draftAfterQuickMemoSave('saved text', 'saved text')).toBe('');
    expect(draftAfterQuickMemoSave('new text typed during save', 'saved text')).toBe('new text typed during save');
  });

  test('preserves a valid selected date when an empty or invalid value is shifted', () => {
    expect(shiftJournalDate('', 1)).toBe('');
    expect(shiftJournalDate('2026-02-30', 1)).toBe('2026-02-30');
  });

  test('shifts dates across month and leap-day boundaries', () => {
    expect(shiftJournalDate('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftJournalDate('2024-02-28', 1)).toBe('2024-02-29');
  });
});
