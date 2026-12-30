import {
  CompletionsSchema,
  PlansSchema,
  TaskDailyMemosSchema,
  TasksSchema,
  TimeEntriesSchema,
} from '../../shared/schemas';
import type {
  Completion,
  Plan,
  Task,
  TaskDailyMemo,
  TimeEntry,
  ReadingDue,
  ReadingItem,
  JournalEntry,
  ReminderSchedule,
  ReminderView,
} from '../../shared/types';
import {
  appDb,
  type PersistedAppData,
  type PlanReminderChange,
} from '../tauri/db';
import { hasBackend } from '../backend';
import { isTauri } from '../tauri/runtime';

// These keys are persisted data identifiers. Keep them stable unless an
// explicit data migration accompanies a future rename.
const STORAGE_KEYS = {
  tasks: 'dailycheck.tasks.v2',
  completions: 'dailycheck.completions.v1',
  timeEntries: 'dailycheck.timeEntries.v1',
  taskDailyMemos: 'dailycheck.taskDailyMemos.v1',
} as const;

type LegacyCollection<T> = {
  value: T;
  valid: boolean;
};

type LegacyAppData = {
  data: PersistedAppData;
  valid: boolean;
  hasData: boolean;
};

function migrateLegacyTaskRecord(value: unknown): unknown {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }

  const record = value as Record<string, unknown>;
  const hasCanonicalLimits =
    'completionLimit' in record || 'occurrenceLimit' in record;
  if (hasCanonicalLimits) return value;

  // `autoArchiveAfter` and `repeatCount` were ambiguous names in the v2
  // localStorage shape. Keep the storage key stable, but migrate records at
  // the boundary to the explicit Routine meanings used by the app.
  return {
    ...record,
    completionLimit: record.autoArchiveAfter ?? null,
    occurrenceLimit: record.repeatCount ?? null,
  };
}

function parseLegacyTasks(): LegacyCollection<Task[]> {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.tasks);
    if (raw == null) return { value: [], valid: true };

    const parsed = JSON.parse(raw) as unknown;
    const migrated = Array.isArray(parsed)
      ? parsed.map(migrateLegacyTaskRecord)
      : parsed;
    const result = TasksSchema.safeParse(migrated);
    return result.success
      ? { value: result.data as Task[], valid: true }
      : { value: [], valid: false };
  } catch {
    return { value: [], valid: false };
  }
}

function parseLegacyJson<T>(
  key: string,
  schema: {
    safeParse: (
      value: unknown,
    ) => { success: true; data: T } | { success: false };
  },
  fallback: T,
): LegacyCollection<T> {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) {
      return { value: fallback, valid: true };
    }

    const result = schema.safeParse(JSON.parse(raw) as unknown);
    return result.success
      ? { value: result.data, valid: true }
      : { value: fallback, valid: false };
  } catch {
    return { value: fallback, valid: false };
  }
}

function loadLegacyAppData(): LegacyAppData {
  const tasks = parseLegacyTasks();
  const completions = parseLegacyJson(
    STORAGE_KEYS.completions,
    CompletionsSchema,
    [] as Completion[],
  );
  const timeEntries = parseLegacyJson(
    STORAGE_KEYS.timeEntries,
    TimeEntriesSchema,
    [] as TimeEntry[],
  );
  const taskDailyMemos = parseLegacyJson(
    STORAGE_KEYS.taskDailyMemos,
    TaskDailyMemosSchema,
    [] as TaskDailyMemo[],
  );

  const data = {
    tasks: tasks.value,
    completions: completions.value,
    plans: [],
    timeEntries: timeEntries.value,
    taskDailyMemos: taskDailyMemos.value,
    readingItems: [],
    readingAcknowledgements: [],
    journalEntries: [],
    reminderSchedules: [],
    reminderOccurrences: [],
  };

  return {
    data,
    valid:
      tasks.valid &&
      completions.valid &&
      timeEntries.valid &&
      taskDailyMemos.valid,
    hasData:
      tasks.value.length > 0 ||
      completions.value.length > 0 ||
      timeEntries.value.length > 0 ||
      taskDailyMemos.value.length > 0,
  };
}

function clearLegacyAppData(): void {
  for (const key of Object.values(STORAGE_KEYS)) {
    localStorage.removeItem(key);
  }
}

let migrationPromise: Promise<void> | null = null;

async function migrateLegacyStorageIfNeeded(): Promise<void> {
  if (!isTauri()) return;

  const legacyData = loadLegacyAppData();
  if (!legacyData.valid) {
    console.error(
      'Legacy app data is invalid; leaving it untouched for recovery.',
    );
    return;
  }

  const result = await appDb.importLegacy(legacyData.data);
  // The Rust adapter writes the import marker only after a committed import.
  // If current SQLite data already exists, it explicitly wins over legacy data.
  if (result.imported || result.skippedExistingData || !legacyData.hasData) {
    clearLegacyAppData();
  }
}

async function ensureLegacyMigration(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = migrateLegacyStorageIfNeeded();
  }
  const pending = migrationPromise;
  try {
    await pending;
  } finally {
    if (migrationPromise === pending) migrationPromise = null;
  }
}

export async function loadAppData(): Promise<PersistedAppData> {
  if (!hasBackend()) {
    return {
      tasks: [],
      completions: [],
      plans: [],
      timeEntries: [],
      taskDailyMemos: [],
      readingItems: [],
      readingAcknowledgements: [],
      journalEntries: [],
      reminderSchedules: [],
      reminderOccurrences: [],
    };
  }

  await appDb.init();
  await ensureLegacyMigration();
  const data = await appDb.load();

  return {
    tasks: TasksSchema.parse(data.tasks) as Task[],
    completions: CompletionsSchema.parse(data.completions) as Completion[],
    plans: PlansSchema.parse(data.plans ?? []),
    timeEntries: TimeEntriesSchema.parse(data.timeEntries) as TimeEntry[],
    taskDailyMemos: TaskDailyMemosSchema.parse(
      data.taskDailyMemos,
    ) as TaskDailyMemo[],
    readingItems: data.readingItems ?? [],
    readingAcknowledgements: data.readingAcknowledgements ?? [],
    journalEntries: data.journalEntries ?? [],
    reminderSchedules: data.reminderSchedules ?? [],
    reminderOccurrences: data.reminderOccurrences ?? [],
  };
}

export async function getReadingDue(date: string): Promise<ReadingDue[]> {
  if (!hasBackend()) return [];
  await appDb.init();
  await ensureLegacyMigration();
  return appDb.getReadingDue(date);
}

export async function saveReadingItem(item: ReadingItem): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.saveReadingItem(item);
}

export async function archiveReadingItem(
  itemId: string,
  isArchived: boolean,
  updatedAtMillis: number,
): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.archiveReadingItem(itemId, isArchived, updatedAtMillis);
}

export async function reorderReadingItems(itemIds: string[]): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.reorderReadingItems(itemIds);
}

export async function setReadingAcknowledgement(
  itemId: string,
  date: string,
  isRead: boolean,
  readAtMillis: number,
): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.setReadingAcknowledgement(itemId, date, isRead, readAtMillis);
}

export async function saveJournalEntry(entry: JournalEntry): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.saveJournalEntry(entry);
}

export async function deleteJournalEntry(entryId: string): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.deleteJournalEntry(entryId);
}

export async function saveReminderSchedule(schedule: ReminderSchedule): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.saveReminderSchedule(schedule);
}

export async function cancelReminderSchedule(scheduleId: string, date: string): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.cancelReminderSchedule(scheduleId, date);
}

export async function snoozeReminderOccurrence(
  scheduleId: string,
  date: string,
  snoozedUntilMillis: number,
): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.snoozeReminderOccurrence(scheduleId, date, snoozedUntilMillis);
}

export async function completeReminderNotification(
  scheduleId: string,
  date: string,
  permissionGranted: boolean,
  delayed: boolean,
  nowMillis: number,
): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.completeReminderNotification(scheduleId, date, permissionGranted, delayed, nowMillis);
}

export async function claimTimerTargetNotification(sessionId: string, nowMillis: number): Promise<boolean> {
  if (!hasBackend()) return false;
  await appDb.init();
  return appDb.claimTimerTargetNotification(sessionId, nowMillis);
}

export async function reconcileTodayReminders(
  date: string,
  nowMillis: number,
  currentMinuteOfDay: number,
): Promise<ReminderView[]> {
  if (!hasBackend()) return [];
  await appDb.init();
  await ensureLegacyMigration();
  return appDb.reconcileTodayReminders(date, nowMillis, currentMinuteOfDay);
}

export async function listRemindersForDate(
  date: string,
  nowMillis: number,
  currentMinuteOfDay: number,
): Promise<ReminderView[]> {
  if (!hasBackend()) return [];
  await appDb.init();
  await ensureLegacyMigration();
  return appDb.listRemindersForDate(date, nowMillis, currentMinuteOfDay);
}

export async function saveTask(task: Task): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.saveTask(task);
}

export async function setTaskActive(
  taskId: string,
  isActive: boolean,
): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.setTaskActive(taskId, isActive);
}

export async function deleteTask(taskId: string): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.deleteTask(taskId);
}

export async function setCompletion(
  taskId: string,
  date: string,
  completed: boolean,
  planId?: string | null,
  materializedPlan?: Plan | null,
  autoArchive = false,
): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.setCompletion(taskId, date, completed, planId, materializedPlan, autoArchive);
}

export async function savePlan(plan: Plan, reminder?: PlanReminderChange): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.savePlan(plan, reminder);
}

export async function deletePlan(planId: string): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.deletePlan(planId);
}

export async function saveTimeEntries(entries: TimeEntry[]): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.saveTimeEntries(entries);
}

export async function saveTaskDailyMemo(memo: TaskDailyMemo): Promise<void> {
  if (!hasBackend()) return;
  await ensureLegacyMigration();
  await appDb.saveTaskDailyMemo(memo);
}

export async function loadTasks(): Promise<Task[]> {
  return (await loadAppData()).tasks;
}

export async function loadCompletions(): Promise<Completion[]> {
  return (await loadAppData()).completions;
}

export async function loadTimeEntries(): Promise<TimeEntry[]> {
  return (await loadAppData()).timeEntries;
}

export async function loadTaskDailyMemos(): Promise<TaskDailyMemo[]> {
  return (await loadAppData()).taskDailyMemos;
}
