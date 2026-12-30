import { toYmd } from '../../shared/utils/date';
import { invokeBackend } from '../backend';
import type {
  Completion,
  Plan,
  Task,
  TaskDailyMemo,
  TimeEntry,
  ReadingAcknowledgement,
  ReadingDue,
  ReadingItem,
  JournalEntry,
  ReminderSchedule,
  ReminderOccurrence,
  ReminderView,
} from '../../shared/types';

export type PersistedAppData = {
  tasks: Task[];
  completions: Completion[];
  plans: Plan[];
  timeEntries: TimeEntry[];
  taskDailyMemos: TaskDailyMemo[];
  readingItems: ReadingItem[];
  readingAcknowledgements: ReadingAcknowledgement[];
  journalEntries: JournalEntry[];
  reminderSchedules: ReminderSchedule[];
  reminderOccurrences: ReminderOccurrence[];
};

export type BackupSummary = {
  exportedAtMillis: number;
  routines: number;
  plans: number;
  sessions: number;
  completions: number;
  notes: number;
  readingItems: number;
  readingAcknowledgements: number;
  journalEntries: number;
  reminders: number;
  unresolvedReferences: number;
};

type LegacyMigrationOutput = {
  imported: boolean;
  skippedExistingData: boolean;
};

const invokePersistence = invokeBackend;

async function init(): Promise<void> {
  await invokePersistence<void>('initialize_app_database');
}

async function load(): Promise<PersistedAppData> {
  return invokePersistence<PersistedAppData>('load_app_data');
}

async function importLegacy(
  data: PersistedAppData,
): Promise<LegacyMigrationOutput> {
  return invokePersistence<LegacyMigrationOutput>('import_legacy_app_data', {
    data,
  });
}

async function saveTask(task: Task): Promise<void> {
  return invokePersistence<void>('save_task', { task });
}

/** An omitted choice preserves the existing reminder when moving a plan. */
export type PlanReminderChange = { enabled?: boolean; label?: string };

async function savePlan(plan: Plan, reminder?: PlanReminderChange): Promise<void> {
  if (!reminder) return invokePersistence<void>('save_plan', { plan });
  const now = new Date();
  return invokePersistence<void>('save_plan', {
    plan,
    reminder: {
      ...reminder,
      date: toYmd(now),
      currentMinuteOfDay: now.getHours() * 60 + now.getMinutes(),
      nowMillis: now.getTime(),
    },
  });
}

async function deletePlan(planId: string): Promise<void> {
  return invokePersistence<void>('delete_plan', { planId });
}

async function setTaskActive(taskId: string, isActive: boolean): Promise<void> {
  return invokePersistence<void>('set_task_active', {
    request: { taskId, isActive },
  });
}

async function deleteTask(taskId: string): Promise<void> {
  return invokePersistence<void>('delete_task', { taskId });
}

async function setCompletion(
  taskId: string,
  date: string,
  completed: boolean,
  planId?: string | null,
  materializedPlan?: Plan | null,
  autoArchive = false,
): Promise<void> {
  return invokePersistence<void>('set_completion', {
    request: {
      taskId,
      date,
      completed,
      planId: planId ?? null,
      ...(materializedPlan ? { materializedPlan } : {}),
      ...(autoArchive ? { autoArchive } : {}),
    },
  });
}

async function saveTimeEntries(entries: TimeEntry[]): Promise<void> {
  return invokePersistence<void>('save_time_entries', { entries });
}

async function saveTaskDailyMemo(memo: TaskDailyMemo): Promise<void> {
  return invokePersistence<void>('save_task_daily_memo', { memo });
}

async function getReadingDue(date: string): Promise<ReadingDue[]> {
  return invokePersistence<ReadingDue[]>('get_reading_due', { date });
}

async function saveReadingItem(item: ReadingItem): Promise<void> {
  return invokePersistence<void>('save_reading_item', { item });
}

async function archiveReadingItem(
  itemId: string,
  isArchived: boolean,
  updatedAtMillis: number,
): Promise<void> {
  return invokePersistence<void>('archive_reading_item', {
    request: { itemId, isArchived, updatedAtMillis },
  });
}

async function reorderReadingItems(itemIds: string[]): Promise<void> {
  return invokePersistence<void>('reorder_reading_items', {
    request: { itemIds },
  });
}

async function setReadingAcknowledgement(
  itemId: string,
  date: string,
  isRead: boolean,
  readAtMillis: number,
): Promise<void> {
  return invokePersistence<void>('set_reading_acknowledgement', {
    request: { itemId, date, isRead, readAtMillis },
  });
}

async function saveJournalEntry(entry: JournalEntry): Promise<void> {
  return invokePersistence<void>('save_journal_entry', { entry });
}

async function deleteJournalEntry(entryId: string): Promise<void> {
  return invokePersistence<void>('delete_journal_entry', {
    request: { entryId },
  });
}

async function saveReminderSchedule(schedule: ReminderSchedule): Promise<void> {
  const now = new Date();
  return invokePersistence<void>('save_reminder_schedule', {
    schedule,
    date: toYmd(now),
    currentMinuteOfDay: now.getHours() * 60 + now.getMinutes(),
  });
}

async function cancelReminderSchedule(scheduleId: string, date: string): Promise<void> {
  return invokePersistence<void>('cancel_reminder_schedule', {
    request: { scheduleId, date },
  });
}

async function snoozeReminderOccurrence(
  scheduleId: string,
  date: string,
  snoozedUntilMillis: number,
): Promise<void> {
  return invokePersistence<void>('snooze_reminder_occurrence', {
    request: { scheduleId, date, snoozedUntilMillis },
  });
}

async function completeReminderNotification(
  scheduleId: string,
  date: string,
  permissionGranted: boolean,
  delayed: boolean,
  nowMillis: number,
): Promise<void> {
  return invokePersistence<void>('complete_reminder_notification', {
    request: { scheduleId, date },
    permissionGranted,
    delayed,
    nowMillis,
  });
}

async function claimTimerTargetNotification(sessionId: string, nowMillis: number): Promise<boolean> {
  return invokePersistence<boolean>('claim_timer_target_notification', { sessionId, nowMillis });
}

async function reconcileTodayReminders(
  date: string,
  nowMillis: number,
  currentMinuteOfDay: number,
): Promise<ReminderView[]> {
  return invokePersistence<ReminderView[]>('reconcile_today_reminders', {
    date,
    nowMillis,
    currentMinuteOfDay,
  });
}

async function listRemindersForDate(
  date: string,
  nowMillis: number,
  currentMinuteOfDay: number,
): Promise<ReminderView[]> {
  return invokePersistence<ReminderView[]>('list_reminders_for_date', {
    date,
    nowMillis,
    currentMinuteOfDay,
  });
}

async function getSetting<T>(key: string): Promise<T | null> {
  return invokePersistence<T | null>('get_setting', { key });
}

async function setSetting(key: string, value: unknown): Promise<void> {
  return invokePersistence<void>('set_setting', {
    request: { key, value },
  });
}

async function getMigrationMarker(key: string): Promise<string | null> {
  return invokePersistence<string | null>('get_migration_marker', { key });
}

async function setMigrationMarker(key: string, value: string): Promise<void> {
  return invokePersistence<void>('set_migration_marker', {
    request: { key, value },
  });
}

async function exportReadableBackup(
  fileName: string,
  nowMillis: number,
): Promise<{ path?: string; contents?: string; summary: BackupSummary }> {
  return invokePersistence('export_readable_backup', { fileName, nowMillis });
}

async function previewReadableBackup(contents: string): Promise<BackupSummary> {
  return invokePersistence('preview_readable_backup', { contents });
}

async function restoreReadableBackup(
  contents: string,
  nowMillis: number,
): Promise<void> {
  return invokePersistence('restore_readable_backup', { contents, nowMillis });
}

export const appDb = {
  exportReadableBackup,
  previewReadableBackup,
  restoreReadableBackup,
  init,
  load,
  importLegacy,
  saveTask,
  savePlan,
  deletePlan,
  setTaskActive,
  deleteTask,
  setCompletion,
  saveTimeEntries,
  saveTaskDailyMemo,
  getReadingDue,
  saveReadingItem,
  archiveReadingItem,
  reorderReadingItems,
  setReadingAcknowledgement,
  saveJournalEntry,
  deleteJournalEntry,
  saveReminderSchedule,
  cancelReminderSchedule,
  snoozeReminderOccurrence,
  completeReminderNotification,
  claimTimerTargetNotification,
  reconcileTodayReminders,
  listRemindersForDate,
  getSetting,
  setSetting,
  getMigrationMarker,
  setMigrationMarker,
};
