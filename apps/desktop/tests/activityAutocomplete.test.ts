import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildActivitySuggestions,
  normalizeActivityText,
  rankActivitySuggestions,
} from '../src/domain/activity/activityAutocomplete';
import { ActivityTitleAutocomplete } from '../src/features/activity/components/ActivityTitleAutocomplete';
import { LocaleContext } from '../src/i18n/context';
import { translate } from '../src/i18n/translate';
import type { Plan, Task, TimeEntry } from '../src/shared/types';

function makeTask(overrides: Partial<Task> & Pick<Task, 'id' | 'title'>): Task {
  return {
    description: '',
    category: 'weekday',
    daysOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
    durationMinutes: 30,
    scheduledMinute: null,
    startYmd: null,
    completionLimit: null,
    occurrenceLimit: null,
    isActive: true,
    createdAt: '2026-04-01T09:00:00.000Z',
    ...overrides,
  };
}

function makePlan(overrides: Partial<Plan> & Pick<Plan, 'id' | 'date'>): Plan {
  return {
    routineId: null,
    title: 'Ad-hoc reading',
    baselineDurationMinutes: 45,
    durationOverrideMinutes: null,
    scheduledMinute: null,
    status: 'planned',
    movedToYmd: null,
    source: {
      kind: 'local',
      providerId: null,
      calendarId: null,
      eventId: null,
      occurrenceId: null,
      availability: 'present',
    },
    ...overrides,
  };
}

describe('local smart activity autocomplete', () => {
  test('ranks by partial match quality, recency, and frequency using local history only', () => {
    const tasks: Task[] = [
      makeTask({
        id: 'r-english',
        title: 'English Study',
        durationMinutes: 45,
        createdAt: '2026-03-01T08:00:00.000Z',
      }),
      makeTask({
        id: 'r-walk',
        title: 'Evening Walk',
        durationMinutes: null,
        createdAt: '2026-04-01T08:00:00.000Z',
      }),
    ];

    const plans: Plan[] = [
      makePlan({
        id: 'one-off:1',
        date: '2026-04-10',
        title: 'Deep Research',
        baselineDurationMinutes: null,
      }),
      makePlan({
        id: 'one-off:2',
        date: '2026-04-12',
        title: 'Deep Research',
        baselineDurationMinutes: null,
      }),
      makePlan({
        id: 'one-off:3',
        date: '2026-03-10',
        title: 'Deep Cleanup',
        baselineDurationMinutes: 30,
      }),
      // External calendar plans should not pollute local activity autocomplete.
      makePlan({
        id: 'ext:1',
        date: '2026-04-12',
        title: 'Deep Vendor Sync',
        baselineDurationMinutes: 60,
        source: {
          kind: 'externalCalendar',
          providerId: 'google',
          calendarId: 'primary',
          eventId: 'ev-1',
          occurrenceId: null,
          availability: 'present',
        },
      }),
    ];

    const timeEntries: TimeEntry[] = [
      {
        id: 's1',
        taskId: 'one-off:2',
        planId: 'one-off:2',
        date: '2026-04-12',
        startedAt: '2026-04-12T10:00:00.000Z',
        endedAt: '2026-04-12T10:40:00.000Z',
        pausedAt: null,
        activeStartedAt: null,
        accumulatedMillis: 40 * 60_000,
        minutes: 40,
      },
    ];

    const suggestions = buildActivitySuggestions({ tasks, plans, timeEntries });

    // External event excluded
    expect(suggestions.some((s) => s.title === 'Deep Vendor Sync')).toBe(false);

    // Partial case-insensitive match ranks frequent + recent "Deep Research" above older "Deep Cleanup"
    const ranked = rankActivitySuggestions(suggestions, 'deep', {
      nowMillis: Date.parse('2026-04-13T09:00:00.000Z'),
    });
    expect(ranked.map((item) => item.title)).toEqual([
      'Deep Research',
      'Deep Cleanup',
    ]);
    // History entries never link to a Routine and preserve explicit null target preference
    expect(ranked[0]?.kind).toBe('history');
    expect(ranked[0]?.routineId).toBeNull();
    expect(ranked[0]?.durationMinutes).toBeNull();
    expect(ranked[1]?.durationMinutes).toBe(30);
  });

  test('keeps duplicate titles belonging to different routines distinct by stable Routine ID', () => {
    const tasks: Task[] = [
      makeTask({
        id: 'routine-morning-reading',
        title: 'Reading',
        category: 'weekday',
        daysOfWeek: ['Mon', 'Wed', 'Fri'],
        durationMinutes: 30,
      }),
      makeTask({
        id: 'routine-weekend-reading',
        title: 'Reading',
        category: 'weekend',
        daysOfWeek: ['Sat', 'Sun'],
        durationMinutes: null,
      }),
    ];

    const suggestions = buildActivitySuggestions({
      tasks,
      plans: [],
      timeEntries: [],
    });

    const readingSuggestions = rankActivitySuggestions(suggestions, 'read');
    expect(readingSuggestions).toHaveLength(2);
    expect(new Set(readingSuggestions.map((item) => item.routineId))).toEqual(
      new Set(['routine-morning-reading', 'routine-weekend-reading']),
    );
    expect(
      readingSuggestions.every((item) => item.hasDuplicateRoutineTitle),
    ).toBe(true);
    // Preserves each routine's distinct duration / no-target preference
    const byId = new Map(readingSuggestions.map((item) => [item.routineId, item]));
    expect(byId.get('routine-morning-reading')?.durationMinutes).toBe(30);
    expect(byId.get('routine-weekend-reading')?.durationMinutes).toBeNull();
  });

  test('supports Unicode-aware NFC normalization and case-insensitive matching across scripts', () => {
    // NFD vs NFC normalization for accented Latin and Korean/Japanese scripts
    const nfdCafe = 'Cafe\u0301 Study';
    const nfcCafe = 'Café Study';
    expect(normalizeActivityText(nfdCafe)).toBe(normalizeActivityText(nfcCafe));

    const suggestions = buildActivitySuggestions({
      tasks: [
        makeTask({ id: 'r-ko', title: '영어 회화 연습', durationMinutes: 30 }),
        makeTask({ id: 'r-ja', title: '技術書の読書', durationMinutes: null }),
        makeTask({ id: 'r-lat', title: nfcCafe, durationMinutes: 45 }),
      ],
      plans: [],
      timeEntries: [],
    });

    expect(
      rankActivitySuggestions(suggestions, '회화').map((s) => s.routineId),
    ).toEqual(['r-ko']);
    expect(
      rankActivitySuggestions(suggestions, '読書').map((s) => s.routineId),
    ).toEqual(['r-ja']);
    expect(
      rankActivitySuggestions(suggestions, 'cafe\u0301').map((s) => s.routineId),
    ).toEqual(['r-lat']);
  });

  test('renders accessible ARIA combobox markup and complete en/ko/ja autocomplete strings', () => {
    const html = renderToStaticMarkup(
      createElement(
        LocaleContext.Provider,
        {
          value: {
            locale: 'en',
            setLocale: () => {},
            t: (key, params) => translate('en', key, params),
          },
        },
        createElement(ActivityTitleAutocomplete, {
          id: 'test-title',
          value: 'Read',
          onChange: () => {},
          suggestions: [],
          allowRoutineLink: true,
          onSelectSuggestion: () => {},
        }),
      ),
    );

    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('aria-expanded="false"');

    for (const loc of ['en', 'ko', 'ja'] as const) {
      expect(translate(loc, 'autocomplete.suggestionsLabel')).not.toBe(
        'autocomplete.suggestionsLabel',
      );
      expect(translate(loc, 'autocomplete.recent')).not.toBe(
        'autocomplete.recent',
      );
      expect(translate(loc, 'autocomplete.titleOnly')).not.toBe(
        'autocomplete.titleOnly',
      );
      expect(
        translate(loc, 'autocomplete.linkedToRoutine', { routine: 'Reading' }),
      ).toContain('Reading');
    }
  });
});
