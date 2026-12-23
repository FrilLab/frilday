import { describe, expect, test } from 'bun:test';
import type { Plan } from '../src/shared/types';
import { createOneOffPlan } from '../src/domain/plan/oneOffPlan';
import {
  isExternalTask,
  isOneOffPlan,
  isOneOffTask,
  planIsExecutable,
  standalonePlanToTask,
} from '../src/domain/plan/standalonePlan';
import { PlansSchema } from '../src/shared/schemas';
import {
  compareTimeOfDay,
  formatTimeOfDay,
  parseTimeOfDay,
} from '../src/shared/utils/timeOfDay';

function importedPlan(overrides: Partial<Plan> = {}): Plan {
  return {
    id: 'external-plan:google:event-1',
    routineId: null,
    title: 'Rust study',
    date: '2026-09-23',
    baselineDurationMinutes: 90,
    durationOverrideMinutes: null,
    status: 'planned',
    movedToYmd: null,
    source: {
      kind: 'externalCalendar',
      providerId: 'google',
      calendarId: 'primary',
      eventId: 'event-1',
      occurrenceId: null,
      availability: 'present',
    },
    ...overrides,
  };
}

describe('external Plan UI projection', () => {
  test('keeps source identity and exposes an executable date task', () => {
    const plan = importedPlan();
    const task = standalonePlanToTask(plan);

    expect(planIsExecutable(plan)).toBe(true);
    expect(task?.id).toBe(plan.id);
    expect(task?.title).toBe('Rust study');
    expect(task?.durationMinutes).toBe(90);
    expect(task?.source).toEqual(plan.source);
  });

  test('keeps unavailable source records visible without making them executable', () => {
    const plan = importedPlan({
      source: {
        ...importedPlan().source!,
        availability: 'unavailable',
      },
    });
    expect(planIsExecutable(plan)).toBe(false);
    expect(standalonePlanToTask(plan)?.isActive).toBe(false);
  });
});

describe('one-off Plans', () => {
  const input = {
    title: '  Check work schedule ',
    date: '2026-12-24',
    durationMinutes: 20,
    scheduledMinute: 540,
  };

  test('is a local standalone Plan with its own title, time and duration', () => {
    const plan = createOneOffPlan('one-off:1', input);
    const task = standalonePlanToTask(plan)!;

    expect(isOneOffPlan(plan)).toBe(true);
    expect(isExternalTask(task)).toBe(false);
    expect(isOneOffTask(task)).toBe(true);
    expect(task).toMatchObject({
      id: 'one-off:1',
      title: 'Check work schedule',
      durationMinutes: 20,
      scheduledMinute: 540,
      isActive: true,
    });
    expect(PlansSchema.parse([plan])).toEqual([plan]);
  });

  test('rejects input that could not be planned', () => {
    for (const invalid of [
      { title: ' ' },
      { date: '2026-02-30' },
      { durationMinutes: 0 },
      { durationMinutes: 721 },
      { scheduledMinute: 1440 },
    ]) {
      expect(() => createOneOffPlan('one-off:1', { ...input, ...invalid })).toThrow();
    }
  });
});

test('times of day parse, format and sort with untimed entries last', () => {
  expect(parseTimeOfDay('09:05')).toBe(545);
  expect(parseTimeOfDay('')).toBeNull();
  expect(parseTimeOfDay('24:00')).toBeNull();
  expect(formatTimeOfDay(545)).toBe('09:05');
  expect([null, 1260, 540, null].sort(compareTimeOfDay)).toEqual([540, 1260, null, null]);
});
