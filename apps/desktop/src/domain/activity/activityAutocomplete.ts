import type { DayOfWeek, Plan, Task, TimeEntry } from '../../shared/types';
import { isExternalPlan, isStandalonePlan } from '../plan/standalonePlan';

export type ActivitySuggestionKind = 'routine' | 'history';

export interface ActivitySuggestion {
  /** Stable unique UI key (`routine:<id>` or `history:<normalizedTitle>`). */
  id: string;
  kind: ActivitySuggestionKind;
  /** Stable Routine ID when `kind === 'routine'`; always `null` for unlinked history titles. */
  routineId: string | null;
  title: string;
  /** Explicit planned target in minutes, or `null` when the previous activity had no target. */
  durationMinutes: number | null;
  scheduledMinute: number | null;
  category?: Task['category'];
  daysOfWeek?: readonly DayOfWeek[];
  isArchived: boolean;
  useCount: number;
  lastUsedMillis: number;
  /** True when another distinct Routine shares the same normalized display title. */
  hasDuplicateRoutineTitle: boolean;
}

export function normalizeActivityText(value: string): string {
  return value.trim().normalize('NFC').toLocaleLowerCase();
}

function parseMillisSafe(isoOrDate: string | null | undefined): number {
  if (!isoOrDate) return 0;
  const parsed =
    isoOrDate.length === 10
      ? Date.parse(`${isoOrDate}T12:00:00.000Z`)
      : Date.parse(isoOrDate);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Build local autocomplete suggestions strictly from local Routines, Plans,
 * and Session history. Distinct Routines sharing the same title remain
 * separate entries keyed by their stable Routine ID.
 */
export function buildActivitySuggestions(input: {
  tasks: readonly Task[];
  plans: readonly Plan[];
  timeEntries: readonly TimeEntry[];
}): ActivitySuggestion[] {
  const { tasks, plans, timeEntries } = input;

  // Pre-compute usage counts & recency per taskId and per planId.
  const sessionStatsByTask = new Map<
    string,
    { count: number; lastUsedMillis: number }
  >();
  const sessionStatsByPlan = new Map<
    string,
    { count: number; lastUsedMillis: number }
  >();

  for (const entry of timeEntries) {
    const ts = Math.max(
      parseMillisSafe(entry.endedAt),
      parseMillisSafe(entry.startedAt),
      parseMillisSafe(entry.date),
    );
    const taskBucket = sessionStatsByTask.get(entry.taskId) ?? {
      count: 0,
      lastUsedMillis: 0,
    };
    taskBucket.count += 1;
    taskBucket.lastUsedMillis = Math.max(taskBucket.lastUsedMillis, ts);
    sessionStatsByTask.set(entry.taskId, taskBucket);

    if (entry.planId) {
      const planBucket = sessionStatsByPlan.get(entry.planId) ?? {
        count: 0,
        lastUsedMillis: 0,
      };
      planBucket.count += 1;
      planBucket.lastUsedMillis = Math.max(planBucket.lastUsedMillis, ts);
      sessionStatsByPlan.set(entry.planId, planBucket);
    }
  }

  const planStatsByRoutine = new Map<
    string,
    { count: number; lastUsedMillis: number }
  >();
  for (const plan of plans) {
    if (!plan.routineId) continue;
    const ts = parseMillisSafe(plan.date);
    const bucket = planStatsByRoutine.get(plan.routineId) ?? {
      count: 0,
      lastUsedMillis: 0,
    };
    bucket.count += 1;
    bucket.lastUsedMillis = Math.max(bucket.lastUsedMillis, ts);
    planStatsByRoutine.set(plan.routineId, bucket);
  }

  // Detect duplicate routine titles so the UI surfaces distinguishing metadata.
  const routineTitleCounts = new Map<string, number>();
  for (const task of tasks) {
    const key = normalizeActivityText(task.title);
    if (!key) continue;
    routineTitleCounts.set(key, (routineTitleCounts.get(key) ?? 0) + 1);
  }

  const suggestions: ActivitySuggestion[] = [];

  for (const task of tasks) {
    const title = task.title.trim();
    if (!title) continue;
    const norm = normalizeActivityText(title);
    const sess = sessionStatsByTask.get(task.id);
    const pl = planStatsByRoutine.get(task.id);
    const lastUsedMillis = Math.max(
      sess?.lastUsedMillis ?? 0,
      pl?.lastUsedMillis ?? 0,
      parseMillisSafe(task.createdAt),
    );
    suggestions.push({
      id: `routine:${task.id}`,
      kind: 'routine',
      routineId: task.id,
      title,
      durationMinutes: task.durationMinutes ?? null,
      scheduledMinute: task.scheduledMinute ?? null,
      category: task.category,
      daysOfWeek: task.daysOfWeek,
      isArchived: !task.isActive,
      useCount: (sess?.count ?? 0) + (pl?.count ?? 0),
      lastUsedMillis,
      hasDuplicateRoutineTitle: (routineTitleCounts.get(norm) ?? 0) > 1,
    });
  }

  // Aggregate local one-off / historical standalone activity titles without linking them to any Routine.
  const historyByNormalized = new Map<string, ActivitySuggestion>();
  for (const plan of plans) {
    if (!isStandalonePlan(plan) || isExternalPlan(plan)) continue;
    const title = plan.title?.trim();
    if (!title) continue;
    const norm = normalizeActivityText(title);
    if (!norm) continue;

    const sess = sessionStatsByPlan.get(plan.id);
    const planMillis = Math.max(
      sess?.lastUsedMillis ?? 0,
      parseMillisSafe(plan.date),
    );
    const durationMinutes =
      plan.durationOverrideMinutes ?? plan.baselineDurationMinutes ?? null;
    const weight = 1 + (sess?.count ?? 0);

    const existing = historyByNormalized.get(norm);
    if (!existing) {
      historyByNormalized.set(norm, {
        id: `history:${norm}`,
        kind: 'history',
        routineId: null,
        title,
        durationMinutes,
        scheduledMinute: plan.scheduledMinute ?? null,
        isArchived: false,
        useCount: weight,
        lastUsedMillis: planMillis,
        hasDuplicateRoutineTitle: false,
      });
    } else {
      existing.useCount += weight;
      if (planMillis >= existing.lastUsedMillis) {
        existing.lastUsedMillis = planMillis;
        existing.title = title;
        existing.durationMinutes = durationMinutes;
        existing.scheduledMinute = plan.scheduledMinute ?? null;
      }
    }
  }

  suggestions.push(...historyByNormalized.values());
  return suggestions;
}

function matchTier(normalizedTitle: string, normalizedQuery: string): number {
  if (!normalizedQuery) return 1;
  if (normalizedTitle === normalizedQuery) return 4;
  if (normalizedTitle.startsWith(normalizedQuery)) return 3;
  const words = normalizedTitle.split(/[\s\-_/·:,()]+/u);
  if (words.some((word) => word.startsWith(normalizedQuery))) return 2;
  if (normalizedTitle.includes(normalizedQuery)) return 1;
  return 0;
}

/**
 * Filter and rank local suggestions by Unicode-aware partial match quality,
 * recency, and reuse frequency.
 */
export function rankActivitySuggestions(
  suggestions: readonly ActivitySuggestion[],
  query: string,
  options?: {
    nowMillis?: number;
    limit?: number;
    excludeRoutineId?: string | null;
    includeRoutines?: boolean;
  },
): ActivitySuggestion[] {
  const normalizedQuery = normalizeActivityText(query);
  const nowMillis = options?.nowMillis ?? Date.now();
  const limit = options?.limit ?? 8;
  const excludeRoutineId = options?.excludeRoutineId ?? null;
  const includeRoutines = options?.includeRoutines ?? true;

  const scored: Array<{ item: ActivitySuggestion; tier: number; score: number }> =
    [];

  for (const item of suggestions) {
    if (excludeRoutineId && item.routineId === excludeRoutineId) continue;
    if (!includeRoutines && item.kind === 'routine') continue;

    const normalizedTitle = normalizeActivityText(item.title);
    const tier = matchTier(normalizedTitle, normalizedQuery);
    if (tier === 0) continue;

    const ageDays = Math.max(
      0,
      (nowMillis - item.lastUsedMillis) / (24 * 60 * 60 * 1000),
    );
    // Smooth local recency boost (0..20) + logarithmic frequency boost (0..18).
    const recencyScore = item.lastUsedMillis > 0 ? 20 / (1 + ageDays / 7) : 0;
    const frequencyScore = Math.min(18, Math.log1p(item.useCount) * 6);
    const activeBonus = item.isArchived ? -4 : 2;
    const score = tier * 100 + recencyScore + frequencyScore + activeBonus;

    scored.push({ item, tier, score });
  }

  scored.sort((left, right) => {
    if (right.tier !== left.tier) return right.tier - left.tier;
    if (Math.abs(right.score - left.score) > 0.001) {
      return right.score - left.score;
    }
    if (left.item.isArchived !== right.item.isArchived) {
      return left.item.isArchived ? 1 : -1;
    }
    return left.item.title.localeCompare(right.item.title);
  });

  return scored.slice(0, limit).map((entry) => entry.item);
}
