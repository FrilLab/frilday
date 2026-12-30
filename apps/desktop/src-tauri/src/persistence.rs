use serde_json::Value;
use sqlx::{FromRow, Sqlite, SqliteConnection, SqlitePool, Transaction};
use tauri::{AppHandle, State};

use crate::{desktop_shell, session_authority::SessionAuthorityState};
pub use frilday_contract::records::*;
use frilday_core::{
    JournalEntryId, LocalDate, ReadingAcknowledgement, ReadingItemId, ReminderDueState, ReminderId,
    ReminderOccurrenceState, Timestamp,
};

const LEGACY_STORAGE_MIGRATION_KEY: &str = "legacy_storage_migrated_v1";

#[derive(Debug, FromRow)]
struct TaskRow {
    id: String,
    title: String,
    description: String,
    category: String,
    days_of_week: String,
    duration_minutes: Option<i64>,
    scheduled_minute: Option<i64>,
    start_ymd: Option<String>,
    auto_archive_after: Option<i64>,
    repeat_count: Option<i64>,
    is_active: i64,
    created_at: String,
}

#[derive(Debug, FromRow)]
struct CompletionRow {
    task_id: String,
    plan_id: Option<String>,
    date: String,
}

#[derive(Debug, FromRow)]
struct PlanRow {
    id: String,
    routine_id: Option<String>,
    title: Option<String>,
    date: String,
    baseline_duration_minutes: Option<i64>,
    duration_override_minutes: Option<i64>,
    scheduled_minute: Option<i64>,
    status: String,
    moved_to_ymd: Option<String>,
    source_kind: String,
    source_provider_id: Option<String>,
    source_calendar_id: Option<String>,
    source_event_id: Option<String>,
    source_occurrence_id: Option<String>,
    source_availability: String,
}

#[derive(Debug, FromRow)]
struct TimeEntryRow {
    id: String,
    task_id: String,
    plan_id: Option<String>,
    date: String,
    started_at: String,
    ended_at: Option<String>,
    paused_at: Option<String>,
    active_started_at: Option<String>,
    accumulated_millis: i64,
    minutes: i64,
}

#[derive(Debug, FromRow)]
struct TaskDailyMemoRow {
    id: String,
    task_id: String,
    date: String,
    text: String,
    updated_at: String,
}

#[derive(Debug, FromRow)]
struct ReadingItemRow {
    id: String,
    title: Option<String>,
    source: Option<String>,
    original_text: String,
    translation: Option<String>,
    schedule_kind: String,
    days_of_week: String,
    scheduled_minutes_after_midnight: Option<i64>,
    position: i64,
    is_archived: i64,
    created_at_millis: i64,
    updated_at_millis: i64,
}

#[derive(Debug, FromRow)]
struct ReadingAcknowledgementRow {
    item_id: String,
    occurrence_date: String,
    read_at_millis: Option<i64>,
}

#[derive(Debug, FromRow)]
struct JournalEntryRow {
    id: String,
    date: String,
    text: String,
    routine_id: Option<String>,
    plan_id: Option<String>,
    session_id: Option<String>,
    created_at_millis: i64,
    updated_at_millis: i64,
}

#[derive(Debug, FromRow)]
struct ReminderScheduleRow {
    id: String,
    target_kind: String,
    target_id: Option<String>,
    label: Option<String>,
    start_date: String,
    minute_of_day: i64,
    rule_kind: String,
    days_of_week: String,
    is_enabled: i64,
    created_at_millis: i64,
    updated_at_millis: i64,
}

#[derive(Debug, FromRow)]
struct ReminderOccurrenceRow {
    schedule_id: String,
    occurrence_date: String,
    status: String,
    snoozed_until_millis: Option<i64>,
    delivered_at_millis: Option<i64>,
    updated_at_millis: i64,
}

#[derive(Debug, FromRow)]
struct MetaRow {
    value: String,
}

#[derive(Debug, FromRow)]
struct SettingRow {
    value: String,
}

pub async fn initialize_schema(pool: &SqlitePool) -> Result<(), String> {
    let statements = [
        "CREATE TABLE IF NOT EXISTS settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            category TEXT NOT NULL,
            days_of_week TEXT NOT NULL,
            duration_minutes INTEGER,
            scheduled_minute INTEGER,
            start_ymd TEXT,
            auto_archive_after INTEGER,
            repeat_count INTEGER,
            is_active INTEGER NOT NULL,
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS completions (
            task_id TEXT NOT NULL,
            plan_id TEXT,
            date TEXT NOT NULL,
            PRIMARY KEY (task_id, date)
        )",
        "CREATE TABLE IF NOT EXISTS plans (
            id TEXT PRIMARY KEY,
            routine_id TEXT,
            title TEXT,
            date TEXT NOT NULL,
            baseline_duration_minutes INTEGER,
            duration_override_minutes INTEGER,
            scheduled_minute INTEGER,
            status TEXT NOT NULL,
            moved_to_ymd TEXT,
            source_kind TEXT NOT NULL DEFAULT 'local',
            source_provider_id TEXT,
            source_calendar_id TEXT,
            source_event_id TEXT,
            source_occurrence_id TEXT,
            source_availability TEXT NOT NULL DEFAULT 'present',
            UNIQUE (routine_id, date)
        )",
        "CREATE TABLE IF NOT EXISTS time_entries (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL,
            plan_id TEXT,
            date TEXT NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT,
            paused_at TEXT,
            active_started_at TEXT,
            accumulated_millis INTEGER NOT NULL DEFAULT 0,
            minutes INTEGER NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS task_daily_memos (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL,
            date TEXT NOT NULL,
            text TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE (task_id, date)
        )",
        "CREATE TABLE IF NOT EXISTS reading_items (
            id TEXT PRIMARY KEY,
            title TEXT,
            source TEXT,
            original_text TEXT NOT NULL,
            translation TEXT,
            schedule_kind TEXT NOT NULL,
            days_of_week TEXT NOT NULL,
            scheduled_minutes_after_midnight INTEGER,
            position INTEGER NOT NULL,
            is_archived INTEGER NOT NULL DEFAULT 0,
            created_at_millis INTEGER NOT NULL,
            updated_at_millis INTEGER NOT NULL
        )",
        "CREATE INDEX IF NOT EXISTS idx_reading_items_active_position
            ON reading_items (is_archived, position, id)",
        "CREATE TABLE IF NOT EXISTS reading_acknowledgements (
            item_id TEXT NOT NULL,
            occurrence_date TEXT NOT NULL,
            read_at_millis INTEGER,
            PRIMARY KEY (item_id, occurrence_date)
        )",
        "CREATE TABLE IF NOT EXISTS journal_entries (
            id TEXT PRIMARY KEY,
            date TEXT NOT NULL,
            text TEXT NOT NULL,
            routine_id TEXT,
            plan_id TEXT,
            session_id TEXT,
            created_at_millis INTEGER NOT NULL,
            updated_at_millis INTEGER NOT NULL
        )",
        "CREATE INDEX IF NOT EXISTS idx_journal_entries_date
            ON journal_entries (date DESC, created_at_millis DESC, id ASC)",
        "CREATE TABLE IF NOT EXISTS reminder_schedules (
            id TEXT PRIMARY KEY,
            target_kind TEXT NOT NULL,
            target_id TEXT,
            label TEXT,
            start_date TEXT NOT NULL,
            minute_of_day INTEGER NOT NULL,
            rule_kind TEXT NOT NULL,
            days_of_week TEXT NOT NULL,
            is_enabled INTEGER NOT NULL DEFAULT 1,
            created_at_millis INTEGER NOT NULL,
            updated_at_millis INTEGER NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS reminder_occurrences (
            schedule_id TEXT NOT NULL,
            occurrence_date TEXT NOT NULL,
            status TEXT NOT NULL,
            snoozed_until_millis INTEGER,
            delivered_at_millis INTEGER,
            updated_at_millis INTEGER NOT NULL,
            PRIMARY KEY (schedule_id, occurrence_date)
        )",
        "CREATE INDEX IF NOT EXISTS idx_reminder_occurrences_date
            ON reminder_occurrences (occurrence_date DESC, status)",
        "CREATE TABLE IF NOT EXISTS timer_target_notifications (
            session_id TEXT PRIMARY KEY,
            notified_at_millis INTEGER NOT NULL
        )",
    ];

    for statement in statements {
        sqlx::query(statement)
            .execute(pool)
            .await
            .map_err(|error| format!("Failed to initialize app database: {error}"))?;
    }

    let completion_columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('completions')")
            .fetch_all(pool)
            .await
            .map_err(|error| format!("Failed to inspect completion schema: {error}"))?;
    if !completion_columns.iter().any(|column| column == "plan_id") {
        sqlx::query("ALTER TABLE completions ADD COLUMN plan_id TEXT")
            .execute(pool)
            .await
            .map_err(|error| format!("Failed to migrate completion schema: {error}"))?;
    }

    let task_columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('tasks')")
            .fetch_all(pool)
            .await
            .map_err(|error| format!("Failed to inspect task schema: {error}"))?;
    if !task_columns
        .iter()
        .any(|column| column == "scheduled_minute")
    {
        sqlx::query("ALTER TABLE tasks ADD COLUMN scheduled_minute INTEGER")
            .execute(pool)
            .await
            .map_err(|error| format!("Failed to migrate task schema: {error}"))?;
    }

    let plan_columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('plans')")
            .fetch_all(pool)
            .await
            .map_err(|error| format!("Failed to inspect Plan schema: {error}"))?;
    for (name, statement) in [
        ("title", "ALTER TABLE plans ADD COLUMN title TEXT"),
        (
            "scheduled_minute",
            "ALTER TABLE plans ADD COLUMN scheduled_minute INTEGER",
        ),
        (
            "source_kind",
            "ALTER TABLE plans ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'local'",
        ),
        (
            "source_provider_id",
            "ALTER TABLE plans ADD COLUMN source_provider_id TEXT",
        ),
        (
            "source_calendar_id",
            "ALTER TABLE plans ADD COLUMN source_calendar_id TEXT",
        ),
        (
            "source_event_id",
            "ALTER TABLE plans ADD COLUMN source_event_id TEXT",
        ),
        (
            "source_occurrence_id",
            "ALTER TABLE plans ADD COLUMN source_occurrence_id TEXT",
        ),
        (
            "source_availability",
            "ALTER TABLE plans ADD COLUMN source_availability TEXT NOT NULL DEFAULT 'present'",
        ),
    ] {
        if !plan_columns.iter().any(|column| column == name) {
            sqlx::query(statement)
                .execute(pool)
                .await
                .map_err(|error| format!("Failed to migrate Plan schema: {error}"))?;
        }
    }

    // Existing installations have the original six-column time_entries table.
    // Add lifecycle columns in place so the persisted database filename and
    // legacy records remain usable.
    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('time_entries')")
            .fetch_all(pool)
            .await
            .map_err(|error| format!("Failed to inspect time entry schema: {error}"))?;
    for (name, statement) in [
        (
            "paused_at",
            "ALTER TABLE time_entries ADD COLUMN paused_at TEXT",
        ),
        (
            "active_started_at",
            "ALTER TABLE time_entries ADD COLUMN active_started_at TEXT",
        ),
        (
            "accumulated_millis",
            "ALTER TABLE time_entries ADD COLUMN accumulated_millis INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "plan_id",
            "ALTER TABLE time_entries ADD COLUMN plan_id TEXT",
        ),
    ] {
        if !columns.iter().any(|column| column == name) {
            sqlx::query(statement)
                .execute(pool)
                .await
                .map_err(|error| format!("Failed to migrate time entry schema: {error}"))?;
        }
    }

    migrate_optional_duration_columns(pool).await?;
    backfill_historical_plans(pool).await?;

    Ok(())
}

/// Relax legacy NOT NULL constraints on `tasks.duration_minutes` and
/// `plans.baseline_duration_minutes` transactionally so absent targets are
/// stored as SQL NULL rather than fabricated zero/placeholder values.
async fn migrate_optional_duration_columns(pool: &SqlitePool) -> Result<(), String> {
    let task_duration_notnull: Option<i64> = sqlx::query_scalar(
        "SELECT \"notnull\" FROM pragma_table_info('tasks') WHERE name = 'duration_minutes'",
    )
    .fetch_optional(pool)
    .await
    .map_err(|error| format!("Failed to inspect tasks duration constraint: {error}"))?;

    if task_duration_notnull == Some(1) {
        let mut tx = pool
            .begin()
            .await
            .map_err(|error| format!("Failed to start tasks migration transaction: {error}"))?;
        for statement in [
            "CREATE TABLE tasks_optional_duration (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                category TEXT NOT NULL,
                days_of_week TEXT NOT NULL,
                duration_minutes INTEGER,
                scheduled_minute INTEGER,
                start_ymd TEXT,
                auto_archive_after INTEGER,
                repeat_count INTEGER,
                is_active INTEGER NOT NULL,
                created_at TEXT NOT NULL
            )",
            "INSERT INTO tasks_optional_duration (
                id, title, description, category, days_of_week, duration_minutes,
                scheduled_minute, start_ymd, auto_archive_after, repeat_count,
                is_active, created_at
             )
             SELECT
                id, title, description, category, days_of_week, duration_minutes,
                scheduled_minute, start_ymd, auto_archive_after, repeat_count,
                is_active, created_at
             FROM tasks",
            "DROP TABLE tasks",
            "ALTER TABLE tasks_optional_duration RENAME TO tasks",
        ] {
            sqlx::query(statement)
                .execute(&mut *tx)
                .await
                .map_err(|error| format!("Failed to migrate tasks duration column: {error}"))?;
        }
        tx.commit()
            .await
            .map_err(|error| format!("Failed to commit tasks duration migration: {error}"))?;
    }

    let plan_duration_notnull: Option<i64> = sqlx::query_scalar(
        "SELECT \"notnull\" FROM pragma_table_info('plans') WHERE name = 'baseline_duration_minutes'",
    )
    .fetch_optional(pool)
    .await
    .map_err(|error| format!("Failed to inspect plans duration constraint: {error}"))?;

    if plan_duration_notnull == Some(1) {
        let mut tx = pool
            .begin()
            .await
            .map_err(|error| format!("Failed to start plans migration transaction: {error}"))?;
        for statement in [
            "CREATE TABLE plans_optional_duration (
                id TEXT PRIMARY KEY,
                routine_id TEXT,
                title TEXT,
                date TEXT NOT NULL,
                baseline_duration_minutes INTEGER,
                duration_override_minutes INTEGER,
                scheduled_minute INTEGER,
                status TEXT NOT NULL,
                moved_to_ymd TEXT,
                source_kind TEXT NOT NULL DEFAULT 'local',
                source_provider_id TEXT,
                source_calendar_id TEXT,
                source_event_id TEXT,
                source_occurrence_id TEXT,
                source_availability TEXT NOT NULL DEFAULT 'present',
                UNIQUE (routine_id, date)
            )",
            "INSERT INTO plans_optional_duration (
                id, routine_id, title, date, baseline_duration_minutes,
                duration_override_minutes, scheduled_minute, status, moved_to_ymd,
                source_kind, source_provider_id, source_calendar_id,
                source_event_id, source_occurrence_id, source_availability
             )
             SELECT
                id, routine_id, title, date, baseline_duration_minutes,
                duration_override_minutes, scheduled_minute, status, moved_to_ymd,
                source_kind, source_provider_id, source_calendar_id,
                source_event_id, source_occurrence_id, source_availability
             FROM plans",
            "DROP TABLE plans",
            "ALTER TABLE plans_optional_duration RENAME TO plans",
        ] {
            sqlx::query(statement)
                .execute(&mut *tx)
                .await
                .map_err(|error| format!("Failed to migrate plans duration column: {error}"))?;
        }
        tx.commit()
            .await
            .map_err(|error| format!("Failed to commit plans duration migration: {error}"))?;
    }

    Ok(())
}

/// Give pre-Plan completions and time entries a stable date-specific identity
/// without rewriting their existing rows. The Routine default is the only
/// historical baseline available to the legacy schema, so it is snapshotted
/// once and never replaced on later Routine edits.
async fn backfill_historical_plans(pool: &SqlitePool) -> Result<(), String> {
    let routines: Vec<(String, Option<i64>)> =
        sqlx::query_as("SELECT id, duration_minutes FROM tasks")
            .fetch_all(pool)
            .await
            .map_err(|error| format!("Failed to read routines for Plan migration: {error}"))?;

    let historical_dates: Vec<(String, String)> = sqlx::query_as(
        "SELECT task_id, date FROM completions
         UNION
         SELECT task_id, date FROM time_entries",
    )
    .fetch_all(pool)
    .await
    .map_err(|error| format!("Failed to read history for Plan migration: {error}"))?;

    for (routine_id, date) in historical_dates {
        let Some((_, duration_minutes)) = routines
            .iter()
            .find(|(candidate, _)| candidate == &routine_id)
        else {
            continue;
        };
        let duration_minutes = match duration_minutes {
            Some(value) => {
                let Ok(parsed) = u32::try_from(*value) else {
                    continue;
                };
                if parsed == 0 {
                    continue;
                }
                Some(i64::from(parsed))
            }
            None => None,
        };
        let plan_id = format!("routine-plan:{}:{}:{}", routine_id.len(), routine_id, date);
        sqlx::query(
            "INSERT INTO plans (
                id, routine_id, date, baseline_duration_minutes,
                duration_override_minutes, status, moved_to_ymd
             ) VALUES (?, ?, ?, ?, NULL, 'planned', NULL)
             ON CONFLICT DO NOTHING",
        )
        .bind(&plan_id)
        .bind(&routine_id)
        .bind(&date)
        .bind(duration_minutes)
        .execute(pool)
        .await
        .map_err(|error| format!("Failed to migrate historical Plan: {error}"))?;

        sqlx::query(
            "UPDATE time_entries SET plan_id = ?
             WHERE task_id = ? AND date = ? AND plan_id IS NULL",
        )
        .bind(&plan_id)
        .bind(&routine_id)
        .bind(&date)
        .execute(pool)
        .await
        .map_err(|error| format!("Failed to link historical Session to Plan: {error}"))?;

        sqlx::query(
            "UPDATE completions SET plan_id = ?
             WHERE task_id = ? AND date = ? AND plan_id IS NULL",
        )
        .bind(&plan_id)
        .bind(&routine_id)
        .bind(&date)
        .execute(pool)
        .await
        .map_err(|error| format!("Failed to link historical Completion to Plan: {error}"))?;
    }

    Ok(())
}

#[tauri::command]
pub async fn initialize_app_database(database: State<'_, SqlitePool>) -> Result<(), String> {
    let pool = database.inner().clone();
    initialize_schema(&pool).await
}

pub async fn load_app_data_from_pool(pool: &SqlitePool) -> Result<AppData, String> {
    let mut connection = pool
        .acquire()
        .await
        .map_err(|error| format!("Failed to open the database: {error}"))?;
    load_app_data_from_connection(&mut connection).await
}

/// Read through one connection, so a write transaction can base its changes on
/// rows nobody else can modify meanwhile.
pub(crate) async fn load_app_data_from_connection(
    connection: &mut SqliteConnection,
) -> Result<AppData, String> {
    let task_rows = sqlx::query_as::<_, TaskRow>(
        "SELECT id, title, description, category, days_of_week, duration_minutes,
                scheduled_minute, start_ymd, auto_archive_after, repeat_count, is_active, created_at
         FROM tasks ORDER BY created_at DESC",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(|error| format!("Failed to load tasks: {error}"))?;

    let completion_rows = sqlx::query_as::<_, CompletionRow>(
        "SELECT task_id, plan_id, date FROM completions ORDER BY date DESC, task_id ASC",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(|error| format!("Failed to load completions: {error}"))?;

    let time_entry_rows = sqlx::query_as::<_, TimeEntryRow>(
        "SELECT id, task_id, plan_id, date, started_at, ended_at, paused_at,
                active_started_at, accumulated_millis, minutes
         FROM time_entries ORDER BY started_at DESC",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(|error| format!("Failed to load time entries: {error}"))?;

    let memo_rows = sqlx::query_as::<_, TaskDailyMemoRow>(
        "SELECT id, task_id, date, text, updated_at
         FROM task_daily_memos ORDER BY updated_at DESC",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(|error| format!("Failed to load daily memos: {error}"))?;

    let reading_rows = sqlx::query_as::<_, ReadingItemRow>(
        "SELECT id, title, source, original_text, translation, schedule_kind,
                days_of_week, scheduled_minutes_after_midnight, position,
                is_archived, created_at_millis, updated_at_millis
         FROM reading_items ORDER BY is_archived ASC, position ASC, id ASC",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(|error| format!("Failed to load reading items: {error}"))?;

    let reading_acknowledgement_rows = sqlx::query_as::<_, ReadingAcknowledgementRow>(
        "SELECT item_id, occurrence_date, read_at_millis
         FROM reading_acknowledgements ORDER BY occurrence_date DESC, item_id ASC",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(|error| format!("Failed to load reading history: {error}"))?;

    let journal_rows = sqlx::query_as::<_, JournalEntryRow>(
        "SELECT id, date, text, routine_id, plan_id, session_id,
                created_at_millis, updated_at_millis
         FROM journal_entries ORDER BY date DESC, created_at_millis DESC, id ASC",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(|error| format!("Failed to load journal entries: {error}"))?;

    let reminder_schedule_rows = sqlx::query_as::<_, ReminderScheduleRow>(
        "SELECT id, target_kind, target_id, label, start_date, minute_of_day,
                rule_kind, days_of_week, is_enabled, created_at_millis, updated_at_millis
         FROM reminder_schedules ORDER BY start_date ASC, minute_of_day ASC, id ASC",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(|error| format!("Failed to load reminder schedules: {error}"))?;

    let reminder_occurrence_rows = sqlx::query_as::<_, ReminderOccurrenceRow>(
        "SELECT schedule_id, occurrence_date, status, snoozed_until_millis,
                delivered_at_millis, updated_at_millis
         FROM reminder_occurrences ORDER BY occurrence_date DESC, schedule_id ASC",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(|error| format!("Failed to load reminder states: {error}"))?;

    let tasks = task_rows
        .into_iter()
        .map(task_from_row)
        .collect::<Result<Vec<_>, _>>()?;
    let time_entries = time_entry_rows
        .into_iter()
        .map(time_entry_from_row)
        .collect::<Result<Vec<_>, _>>()?;

    Ok(AppData {
        tasks,
        completions: completion_rows
            .into_iter()
            .map(|row| CompletionRecord {
                task_id: row.task_id,
                plan_id: row.plan_id,
                date: row.date,
            })
            .collect(),
        plans: sqlx::query_as::<_, PlanRow>(
            "SELECT id, routine_id, title, date, baseline_duration_minutes,
                    duration_override_minutes, scheduled_minute, status, moved_to_ymd,
                    source_kind, source_provider_id, source_calendar_id,
                    source_event_id, source_occurrence_id, source_availability
             FROM plans ORDER BY date ASC, id ASC",
        )
        .fetch_all(&mut *connection)
        .await
        .map_err(|error| format!("Failed to load plans: {error}"))?
        .into_iter()
        .map(plan_from_row)
        .collect::<Result<Vec<_>, _>>()?,
        time_entries,
        task_daily_memos: memo_rows
            .into_iter()
            .map(|row| TaskDailyMemoRecord {
                id: row.id,
                task_id: row.task_id,
                date: row.date,
                text: row.text,
                updated_at: row.updated_at,
            })
            .collect(),
        reading_items: reading_rows
            .into_iter()
            .map(reading_item_from_row)
            .collect::<Result<Vec<_>, _>>()?,
        reading_acknowledgements: reading_acknowledgement_rows
            .into_iter()
            .map(reading_acknowledgement_from_row)
            .collect::<Result<Vec<_>, _>>()?,
        journal_entries: journal_rows
            .into_iter()
            .map(journal_entry_from_row)
            .collect::<Result<Vec<_>, _>>()?,
        reminder_schedules: reminder_schedule_rows
            .into_iter()
            .map(reminder_schedule_from_row)
            .collect::<Result<Vec<_>, _>>()?,
        reminder_occurrences: reminder_occurrence_rows
            .into_iter()
            .map(reminder_occurrence_from_row)
            .collect::<Result<Vec<_>, _>>()?,
    })
}

fn scheduled_minute_from_row(value: Option<i64>) -> Result<Option<u16>, String> {
    value
        .map(|minute| {
            u16::try_from(minute)
                .ok()
                .filter(|minute| *minute < 24 * 60)
                .ok_or_else(|| "Scheduled time is outside the supported range".to_owned())
        })
        .transpose()
}

fn task_from_row(row: TaskRow) -> Result<TaskRecord, String> {
    let days_of_week = serde_json::from_str(&row.days_of_week)
        .map_err(|error| format!("Failed to decode task schedule: {error}"))?;
    Ok(TaskRecord {
        id: row.id,
        title: row.title,
        description: row.description,
        category: row.category,
        days_of_week,
        duration_minutes: row
            .duration_minutes
            .map(u32::try_from)
            .transpose()
            .map_err(|_| "Task duration is outside the supported range".to_owned())?,
        scheduled_minute: scheduled_minute_from_row(row.scheduled_minute)?,
        start_ymd: row.start_ymd,
        completion_limit: row
            .auto_archive_after
            .map(u32::try_from)
            .transpose()
            .map_err(|_| "Task archive threshold is invalid".to_owned())?,
        occurrence_limit: row
            .repeat_count
            .map(u32::try_from)
            .transpose()
            .map_err(|_| "Task repeat count is invalid".to_owned())?,
        is_active: row.is_active != 0,
        created_at: row.created_at,
    })
}

fn reading_item_from_row(row: ReadingItemRow) -> Result<ReadingItemRecord, String> {
    let days_of_week = serde_json::from_str::<Vec<String>>(&row.days_of_week)
        .map_err(|error| format!("Failed to decode reading recurrence: {error}"))?;
    Ok(ReadingItemRecord {
        id: row.id,
        title: row.title,
        source: row.source,
        original_text: row.original_text,
        translation: row.translation,
        schedule_kind: row.schedule_kind,
        days_of_week,
        scheduled_minutes_after_midnight: row
            .scheduled_minutes_after_midnight
            .map(u16::try_from)
            .transpose()
            .map_err(|_| "Reading time is outside the supported range".to_owned())?,
        position: u32::try_from(row.position)
            .map_err(|_| "Reading item position is invalid".to_owned())?,
        is_archived: row.is_archived != 0,
        created_at_millis: row.created_at_millis,
        updated_at_millis: row.updated_at_millis,
    })
}

fn reading_acknowledgement_from_row(
    row: ReadingAcknowledgementRow,
) -> Result<ReadingAcknowledgementRecord, String> {
    LocalDate::parse(&row.occurrence_date).map_err(|error| error.to_string())?;
    Ok(ReadingAcknowledgementRecord {
        item_id: row.item_id,
        date: row.occurrence_date,
        read_at_millis: row.read_at_millis,
    })
}

fn journal_entry_from_row(row: JournalEntryRow) -> Result<JournalEntryRecord, String> {
    let record = JournalEntryRecord {
        id: row.id,
        date: row.date,
        text: row.text,
        routine_id: row.routine_id,
        plan_id: row.plan_id,
        session_id: row.session_id,
        created_at_millis: row.created_at_millis,
        updated_at_millis: row.updated_at_millis,
    };
    journal_entry_from_record(&record)?;
    Ok(record)
}

fn reminder_schedule_from_row(row: ReminderScheduleRow) -> Result<ReminderScheduleRecord, String> {
    let days_of_week = serde_json::from_str::<Vec<String>>(&row.days_of_week)
        .map_err(|error| format!("Failed to decode reminder recurrence: {error}"))?;
    let record = ReminderScheduleRecord {
        id: row.id,
        target_kind: row.target_kind,
        target_id: row.target_id,
        label: row.label,
        start_date: row.start_date,
        minute_of_day: u16::try_from(row.minute_of_day)
            .map_err(|_| "Reminder time is outside the supported range".to_owned())?,
        rule_kind: row.rule_kind,
        days_of_week,
        is_enabled: row.is_enabled != 0,
        created_at_millis: row.created_at_millis,
        updated_at_millis: row.updated_at_millis,
    };
    reminder_schedule_from_record(&record)?;
    Ok(record)
}

fn reminder_occurrence_from_row(
    row: ReminderOccurrenceRow,
) -> Result<ReminderOccurrenceRecord, String> {
    ReminderId::new(row.schedule_id.clone()).map_err(|error| error.to_string())?;
    LocalDate::parse(&row.occurrence_date).map_err(|error| error.to_string())?;
    reminder_occurrence_state(&row.status)?;
    Ok(ReminderOccurrenceRecord {
        schedule_id: row.schedule_id,
        date: row.occurrence_date,
        status: row.status,
        snoozed_until_millis: row.snoozed_until_millis,
        delivered_at_millis: row.delivered_at_millis,
        updated_at_millis: row.updated_at_millis,
    })
}

fn time_entry_from_row(row: TimeEntryRow) -> Result<TimeEntryRecord, String> {
    Ok(TimeEntryRecord {
        id: row.id,
        task_id: row.task_id,
        plan_id: row.plan_id,
        date: row.date,
        started_at: row.started_at,
        ended_at: row.ended_at,
        paused_at: row.paused_at,
        active_started_at: row.active_started_at,
        accumulated_millis: u64::try_from(row.accumulated_millis)
            .map_err(|_| "Time entry accumulated duration is invalid".to_owned())?,
        minutes: u32::try_from(row.minutes)
            .map_err(|_| "Time entry duration is outside the supported range".to_owned())?,
    })
}

fn plan_from_row(row: PlanRow) -> Result<PlanRecord, String> {
    Ok(PlanRecord {
        id: row.id,
        routine_id: row.routine_id,
        title: row.title,
        date: row.date,
        baseline_duration_minutes: row
            .baseline_duration_minutes
            .map(u32::try_from)
            .transpose()
            .map_err(|_| "Plan baseline duration is invalid".to_owned())?,
        duration_override_minutes: row
            .duration_override_minutes
            .map(u32::try_from)
            .transpose()
            .map_err(|_| "Plan duration override is invalid".to_owned())?,
        scheduled_minute: scheduled_minute_from_row(row.scheduled_minute)?,
        status: row.status,
        moved_to_ymd: row.moved_to_ymd,
        source: PlanSourceRecord {
            kind: row.source_kind,
            provider_id: row.source_provider_id,
            calendar_id: row.source_calendar_id,
            event_id: row.source_event_id,
            occurrence_id: row.source_occurrence_id,
            availability: row.source_availability,
        },
    })
}

#[tauri::command]
pub async fn load_app_data(database: State<'_, SqlitePool>) -> Result<AppData, String> {
    let pool = database.inner().clone();
    initialize_schema(&pool).await?;
    load_app_data_from_pool(&pool).await
}

#[tauri::command]
pub async fn get_reading_due(
    database: State<'_, SqlitePool>,
    date: String,
) -> Result<Vec<ReadingDueRecord>, String> {
    let pool = database.inner().clone();
    let date = LocalDate::parse(&date).map_err(|error| error.to_string())?;
    let data = load_app_data_from_pool(&pool).await?;
    let items = data
        .reading_items
        .iter()
        .map(reading_item_from_record)
        .collect::<Result<Vec<_>, _>>()?;
    let acknowledgements = data
        .reading_acknowledgements
        .iter()
        .map(|record| {
            let item_id =
                ReadingItemId::new(record.item_id.clone()).map_err(|error| error.to_string())?;
            let date = LocalDate::parse(&record.date).map_err(|error| error.to_string())?;
            Ok(ReadingAcknowledgement::new(
                item_id,
                date,
                record.read_at_millis.map(Timestamp::from_unix_millis),
            ))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(
        frilday_core::reading_due_on_date(&items, &acknowledgements, date)
            .into_iter()
            .map(|due| ReadingDueRecord {
                item: reading_item_to_record(due.item),
                is_read: due.is_read,
            })
            .collect(),
    )
}

async fn set_meta(
    executor: &mut Transaction<'_, Sqlite>,
    key: &str,
    value: &str,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO app_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save app metadata: {error}"))
}

async fn migration_marker(pool: &SqlitePool) -> Result<Option<String>, String> {
    migration_marker_for_key(pool, LEGACY_STORAGE_MIGRATION_KEY).await
}

#[tauri::command]
pub async fn get_migration_marker(
    database: State<'_, SqlitePool>,
    key: String,
) -> Result<Option<String>, String> {
    let pool = database.inner().clone();
    migration_marker_for_key(&pool, &key).await
}

async fn migration_marker_for_key(pool: &SqlitePool, key: &str) -> Result<Option<String>, String> {
    sqlx::query_as::<_, MetaRow>("SELECT value FROM app_meta WHERE key = ? LIMIT 1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .map(|row| row.map(|row| row.value))
        .map_err(|error| format!("Failed to read app metadata: {error}"))
}

#[tauri::command]
pub async fn set_migration_marker(
    database: State<'_, SqlitePool>,
    request: MetadataRequest,
) -> Result<(), String> {
    let pool = database.inner().clone();
    sqlx::query(
        "INSERT INTO app_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(request.key)
    .bind(request.value)
    .execute(&pool)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save app metadata: {error}"))
}

async fn has_existing_data(pool: &SqlitePool) -> Result<bool, String> {
    for statement in [
        "SELECT EXISTS(SELECT 1 FROM tasks LIMIT 1)",
        "SELECT EXISTS(SELECT 1 FROM completions LIMIT 1)",
        "SELECT EXISTS(SELECT 1 FROM plans LIMIT 1)",
        "SELECT EXISTS(SELECT 1 FROM time_entries LIMIT 1)",
        "SELECT EXISTS(SELECT 1 FROM task_daily_memos LIMIT 1)",
        "SELECT EXISTS(SELECT 1 FROM reading_items LIMIT 1)",
        "SELECT EXISTS(SELECT 1 FROM reading_acknowledgements LIMIT 1)",
        "SELECT EXISTS(SELECT 1 FROM journal_entries LIMIT 1)",
        "SELECT EXISTS(SELECT 1 FROM reminder_schedules LIMIT 1)",
        "SELECT EXISTS(SELECT 1 FROM reminder_occurrences LIMIT 1)",
    ] {
        let has_rows: i64 = sqlx::query_scalar(statement)
            .fetch_one(pool)
            .await
            .map_err(|error| format!("Failed to inspect existing app data: {error}"))?;
        if has_rows != 0 {
            return Ok(true);
        }
    }
    Ok(false)
}

async fn insert_task(
    executor: &mut Transaction<'_, Sqlite>,
    task: &TaskRecord,
) -> Result<(), String> {
    let days_of_week = serde_json::to_string(&task.days_of_week)
        .map_err(|error| format!("Failed to encode task schedule: {error}"))?;
    sqlx::query(
        "INSERT INTO tasks (
            id, title, description, category, days_of_week, duration_minutes,
            scheduled_minute, start_ymd, auto_archive_after, repeat_count,
            is_active, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            description = excluded.description,
            category = excluded.category,
            days_of_week = excluded.days_of_week,
            duration_minutes = excluded.duration_minutes,
            scheduled_minute = excluded.scheduled_minute,
            start_ymd = excluded.start_ymd,
            auto_archive_after = excluded.auto_archive_after,
            repeat_count = excluded.repeat_count,
            is_active = excluded.is_active,
            created_at = excluded.created_at",
    )
    .bind(&task.id)
    .bind(&task.title)
    .bind(&task.description)
    .bind(&task.category)
    .bind(days_of_week)
    .bind(task.duration_minutes.map(i64::from))
    .bind(task.scheduled_minute.map(i64::from))
    .bind(&task.start_ymd)
    .bind(task.completion_limit.map(i64::from))
    .bind(task.occurrence_limit.map(i64::from))
    .bind(if task.is_active { 1_i64 } else { 0_i64 })
    .bind(&task.created_at)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save task: {error}"))
}

async fn insert_task_if_absent(
    executor: &mut Transaction<'_, Sqlite>,
    task: &TaskRecord,
) -> Result<(), String> {
    let days_of_week = serde_json::to_string(&task.days_of_week)
        .map_err(|error| format!("Failed to encode task schedule: {error}"))?;
    sqlx::query(
        "INSERT INTO tasks (
            id, title, description, category, days_of_week, duration_minutes,
            scheduled_minute, start_ymd, auto_archive_after, repeat_count,
            is_active, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING",
    )
    .bind(&task.id)
    .bind(&task.title)
    .bind(&task.description)
    .bind(&task.category)
    .bind(days_of_week)
    .bind(task.duration_minutes.map(i64::from))
    .bind(task.scheduled_minute.map(i64::from))
    .bind(&task.start_ymd)
    .bind(task.completion_limit.map(i64::from))
    .bind(task.occurrence_limit.map(i64::from))
    .bind(if task.is_active { 1_i64 } else { 0_i64 })
    .bind(&task.created_at)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to import task: {error}"))
}

async fn insert_completion(
    executor: &mut Transaction<'_, Sqlite>,
    completion: &CompletionRecord,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO completions (task_id, plan_id, date) VALUES (?, ?, ?)
         ON CONFLICT DO NOTHING",
    )
    .bind(&completion.task_id)
    .bind(&completion.plan_id)
    .bind(&completion.date)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save completion: {error}"))
}

pub(crate) async fn insert_plan(
    executor: &mut Transaction<'_, Sqlite>,
    plan: &PlanRecord,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO plans (
            id, routine_id, title, date, baseline_duration_minutes,
            duration_override_minutes, scheduled_minute, status, moved_to_ymd,
            source_kind, source_provider_id, source_calendar_id,
            source_event_id, source_occurrence_id, source_availability
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
            routine_id = excluded.routine_id,
            title = excluded.title,
            date = excluded.date,
            baseline_duration_minutes = excluded.baseline_duration_minutes,
            duration_override_minutes = excluded.duration_override_minutes,
            scheduled_minute = excluded.scheduled_minute,
            status = excluded.status,
            moved_to_ymd = excluded.moved_to_ymd,
            source_kind = excluded.source_kind,
            source_provider_id = excluded.source_provider_id,
            source_calendar_id = excluded.source_calendar_id,
            source_event_id = excluded.source_event_id,
            source_occurrence_id = excluded.source_occurrence_id,
            source_availability = excluded.source_availability",
    )
    .bind(&plan.id)
    .bind(&plan.routine_id)
    .bind(&plan.title)
    .bind(&plan.date)
    .bind(plan.baseline_duration_minutes.map(i64::from))
    .bind(plan.duration_override_minutes.map(i64::from))
    .bind(plan.scheduled_minute.map(i64::from))
    .bind(&plan.status)
    .bind(&plan.moved_to_ymd)
    .bind(&plan.source.kind)
    .bind(&plan.source.provider_id)
    .bind(&plan.source.calendar_id)
    .bind(&plan.source.event_id)
    .bind(&plan.source.occurrence_id)
    .bind(&plan.source.availability)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save plan: {error}"))
}

async fn insert_plan_if_absent(
    executor: &mut Transaction<'_, Sqlite>,
    plan: &PlanRecord,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO plans (
            id, routine_id, title, date, baseline_duration_minutes,
            duration_override_minutes, scheduled_minute, status, moved_to_ymd,
            source_kind, source_provider_id, source_calendar_id,
            source_event_id, source_occurrence_id, source_availability
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING",
    )
    .bind(&plan.id)
    .bind(&plan.routine_id)
    .bind(&plan.title)
    .bind(&plan.date)
    .bind(plan.baseline_duration_minutes.map(i64::from))
    .bind(plan.duration_override_minutes.map(i64::from))
    .bind(plan.scheduled_minute.map(i64::from))
    .bind(&plan.status)
    .bind(&plan.moved_to_ymd)
    .bind(&plan.source.kind)
    .bind(&plan.source.provider_id)
    .bind(&plan.source.calendar_id)
    .bind(&plan.source.event_id)
    .bind(&plan.source.occurrence_id)
    .bind(&plan.source.availability)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to import plan: {error}"))
}

pub(crate) async fn save_plan_records(
    pool: &SqlitePool,
    plans: &[PlanRecord],
) -> Result<(), String> {
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin Plan import transaction: {error}"))?;
    for plan in plans {
        insert_plan(&mut transaction, plan).await?;
    }
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit Plan import transaction: {error}"))
}

async fn insert_time_entry(
    executor: &mut Transaction<'_, Sqlite>,
    entry: &TimeEntryRecord,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO time_entries (
            id, task_id, plan_id, date, started_at, ended_at, paused_at,
            active_started_at, accumulated_millis, minutes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
            task_id = excluded.task_id,
            plan_id = excluded.plan_id,
            date = excluded.date,
            started_at = excluded.started_at,
            ended_at = excluded.ended_at,
            paused_at = excluded.paused_at,
            active_started_at = excluded.active_started_at,
            accumulated_millis = excluded.accumulated_millis,
            minutes = excluded.minutes",
    )
    .bind(&entry.id)
    .bind(&entry.task_id)
    .bind(&entry.plan_id)
    .bind(&entry.date)
    .bind(&entry.started_at)
    .bind(&entry.ended_at)
    .bind(&entry.paused_at)
    .bind(&entry.active_started_at)
    .bind(
        i64::try_from(entry.accumulated_millis).map_err(|_| {
            "Time entry accumulated duration is outside the supported range".to_owned()
        })?,
    )
    .bind(i64::from(entry.minutes))
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save time entry: {error}"))
}

async fn insert_time_entry_if_absent(
    executor: &mut Transaction<'_, Sqlite>,
    entry: &TimeEntryRecord,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO time_entries (
            id, task_id, plan_id, date, started_at, ended_at, paused_at,
            active_started_at, accumulated_millis, minutes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING",
    )
    .bind(&entry.id)
    .bind(&entry.task_id)
    .bind(&entry.plan_id)
    .bind(&entry.date)
    .bind(&entry.started_at)
    .bind(&entry.ended_at)
    .bind(&entry.paused_at)
    .bind(&entry.active_started_at)
    .bind(
        i64::try_from(entry.accumulated_millis).map_err(|_| {
            "Time entry accumulated duration is outside the supported range".to_owned()
        })?,
    )
    .bind(i64::from(entry.minutes))
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to import time entry: {error}"))
}

async fn insert_memo(
    executor: &mut Transaction<'_, Sqlite>,
    memo: &TaskDailyMemoRecord,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO task_daily_memos (id, task_id, date, text, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(task_id, date) DO UPDATE SET
            text = excluded.text,
            updated_at = excluded.updated_at",
    )
    .bind(&memo.id)
    .bind(&memo.task_id)
    .bind(&memo.date)
    .bind(&memo.text)
    .bind(&memo.updated_at)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save daily memo: {error}"))
}

async fn insert_memo_if_absent(
    executor: &mut Transaction<'_, Sqlite>,
    memo: &TaskDailyMemoRecord,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO task_daily_memos (id, task_id, date, text, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(task_id, date) DO NOTHING",
    )
    .bind(&memo.id)
    .bind(&memo.task_id)
    .bind(&memo.date)
    .bind(&memo.text)
    .bind(&memo.updated_at)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to import daily memo: {error}"))
}

async fn insert_reading_item(
    executor: &mut Transaction<'_, Sqlite>,
    item: &ReadingItemRecord,
) -> Result<(), String> {
    let normalized = reading_item_to_record(&reading_item_from_record(item)?);
    let days_of_week = serde_json::to_string(&normalized.days_of_week)
        .map_err(|error| format!("Failed to encode reading recurrence: {error}"))?;
    sqlx::query(
        "INSERT INTO reading_items (
            id, title, source, original_text, translation, schedule_kind, days_of_week,
            scheduled_minutes_after_midnight, position, is_archived,
            created_at_millis, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            source = excluded.source,
            original_text = excluded.original_text,
            translation = excluded.translation,
            schedule_kind = excluded.schedule_kind,
            days_of_week = excluded.days_of_week,
            scheduled_minutes_after_midnight = excluded.scheduled_minutes_after_midnight,
            position = excluded.position,
            is_archived = excluded.is_archived,
            updated_at_millis = excluded.updated_at_millis",
    )
    .bind(&normalized.id)
    .bind(&normalized.title)
    .bind(&normalized.source)
    .bind(&normalized.original_text)
    .bind(&normalized.translation)
    .bind(&normalized.schedule_kind)
    .bind(days_of_week)
    .bind(normalized.scheduled_minutes_after_midnight.map(i64::from))
    .bind(i64::from(normalized.position))
    .bind(if normalized.is_archived { 1_i64 } else { 0_i64 })
    .bind(normalized.created_at_millis)
    .bind(normalized.updated_at_millis)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save reading item: {error}"))
}

async fn insert_reading_item_if_absent(
    executor: &mut Transaction<'_, Sqlite>,
    item: &ReadingItemRecord,
) -> Result<(), String> {
    let normalized = reading_item_to_record(&reading_item_from_record(item)?);
    let days_of_week = serde_json::to_string(&normalized.days_of_week)
        .map_err(|error| format!("Failed to encode reading recurrence: {error}"))?;
    sqlx::query(
        "INSERT INTO reading_items (
            id, title, source, original_text, translation, schedule_kind, days_of_week,
            scheduled_minutes_after_midnight, position, is_archived,
            created_at_millis, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING",
    )
    .bind(&normalized.id)
    .bind(&normalized.title)
    .bind(&normalized.source)
    .bind(&normalized.original_text)
    .bind(&normalized.translation)
    .bind(&normalized.schedule_kind)
    .bind(days_of_week)
    .bind(normalized.scheduled_minutes_after_midnight.map(i64::from))
    .bind(i64::from(normalized.position))
    .bind(if normalized.is_archived { 1_i64 } else { 0_i64 })
    .bind(normalized.created_at_millis)
    .bind(normalized.updated_at_millis)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to import reading item: {error}"))
}

async fn insert_reading_acknowledgement_if_absent(
    executor: &mut Transaction<'_, Sqlite>,
    acknowledgement: &ReadingAcknowledgementRecord,
) -> Result<(), String> {
    ReadingItemId::new(acknowledgement.item_id.clone()).map_err(|error| error.to_string())?;
    LocalDate::parse(&acknowledgement.date).map_err(|error| error.to_string())?;
    sqlx::query(
        "INSERT INTO reading_acknowledgements (item_id, occurrence_date, read_at_millis)
         VALUES (?, ?, ?) ON CONFLICT(item_id, occurrence_date) DO NOTHING",
    )
    .bind(&acknowledgement.item_id)
    .bind(&acknowledgement.date)
    .bind(acknowledgement.read_at_millis)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to import reading history: {error}"))
}

async fn insert_journal_entry(
    executor: &mut Transaction<'_, Sqlite>,
    entry: &JournalEntryRecord,
) -> Result<(), String> {
    let normalized = journal_entry_to_record(&journal_entry_from_record(entry)?);
    sqlx::query(
        "INSERT INTO journal_entries (
            id, date, text, routine_id, plan_id, session_id,
            created_at_millis, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
            date = excluded.date,
            text = excluded.text,
            routine_id = excluded.routine_id,
            plan_id = excluded.plan_id,
            session_id = excluded.session_id,
            updated_at_millis = excluded.updated_at_millis",
    )
    .bind(&normalized.id)
    .bind(&normalized.date)
    .bind(&normalized.text)
    .bind(&normalized.routine_id)
    .bind(&normalized.plan_id)
    .bind(&normalized.session_id)
    .bind(normalized.created_at_millis)
    .bind(normalized.updated_at_millis)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save journal entry: {error}"))
}

async fn insert_journal_entry_if_absent(
    executor: &mut Transaction<'_, Sqlite>,
    entry: &JournalEntryRecord,
) -> Result<(), String> {
    let normalized = journal_entry_to_record(&journal_entry_from_record(entry)?);
    sqlx::query(
        "INSERT INTO journal_entries (
            id, date, text, routine_id, plan_id, session_id,
            created_at_millis, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    )
    .bind(&normalized.id)
    .bind(&normalized.date)
    .bind(&normalized.text)
    .bind(&normalized.routine_id)
    .bind(&normalized.plan_id)
    .bind(&normalized.session_id)
    .bind(normalized.created_at_millis)
    .bind(normalized.updated_at_millis)
    .execute(&mut **executor)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to import journal entry: {error}"))
}

async fn insert_reminder_schedule(
    executor: &mut Transaction<'_, Sqlite>,
    schedule: &ReminderScheduleRecord,
    import_only: bool,
) -> Result<(), String> {
    let normalized = reminder_schedule_to_record(&reminder_schedule_from_record(schedule)?);
    let days_of_week = serde_json::to_string(&normalized.days_of_week)
        .map_err(|error| format!("Failed to encode reminder recurrence: {error}"))?;
    let query = if import_only {
        "INSERT INTO reminder_schedules (
            id, target_kind, target_id, label, start_date, minute_of_day,
            rule_kind, days_of_week, is_enabled, created_at_millis, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING"
    } else {
        "INSERT INTO reminder_schedules (
            id, target_kind, target_id, label, start_date, minute_of_day,
            rule_kind, days_of_week, is_enabled, created_at_millis, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
            target_kind = excluded.target_kind,
            target_id = excluded.target_id,
            label = excluded.label,
            start_date = excluded.start_date,
            minute_of_day = excluded.minute_of_day,
            rule_kind = excluded.rule_kind,
            days_of_week = excluded.days_of_week,
            is_enabled = excluded.is_enabled,
            updated_at_millis = excluded.updated_at_millis"
    };
    sqlx::query(query)
        .bind(&normalized.id)
        .bind(&normalized.target_kind)
        .bind(&normalized.target_id)
        .bind(&normalized.label)
        .bind(&normalized.start_date)
        .bind(i64::from(normalized.minute_of_day))
        .bind(&normalized.rule_kind)
        .bind(days_of_week)
        .bind(if normalized.is_enabled { 1_i64 } else { 0_i64 })
        .bind(normalized.created_at_millis)
        .bind(normalized.updated_at_millis)
        .execute(&mut **executor)
        .await
        .map(|_| ())
        .map_err(|error| format!("Failed to save reminder schedule: {error}"))
}

async fn insert_reminder_schedule_if_absent(
    executor: &mut Transaction<'_, Sqlite>,
    schedule: &ReminderScheduleRecord,
) -> Result<(), String> {
    insert_reminder_schedule(executor, schedule, true).await
}

async fn insert_reminder_occurrence(
    executor: &mut Transaction<'_, Sqlite>,
    occurrence: &ReminderOccurrenceRecord,
    import_only: bool,
) -> Result<(), String> {
    ReminderId::new(occurrence.schedule_id.clone()).map_err(|error| error.to_string())?;
    LocalDate::parse(&occurrence.date).map_err(|error| error.to_string())?;
    reminder_occurrence_state(&occurrence.status)?;
    let query = if import_only {
        "INSERT INTO reminder_occurrences (
            schedule_id, occurrence_date, status, snoozed_until_millis,
            delivered_at_millis, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(schedule_id, occurrence_date) DO NOTHING"
    } else {
        "INSERT INTO reminder_occurrences (
            schedule_id, occurrence_date, status, snoozed_until_millis,
            delivered_at_millis, updated_at_millis
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(schedule_id, occurrence_date) DO UPDATE SET
            status = excluded.status,
            snoozed_until_millis = excluded.snoozed_until_millis,
            delivered_at_millis = excluded.delivered_at_millis,
            updated_at_millis = excluded.updated_at_millis"
    };
    sqlx::query(query)
        .bind(&occurrence.schedule_id)
        .bind(&occurrence.date)
        .bind(&occurrence.status)
        .bind(occurrence.snoozed_until_millis)
        .bind(occurrence.delivered_at_millis)
        .bind(occurrence.updated_at_millis)
        .execute(&mut **executor)
        .await
        .map(|_| ())
        .map_err(|error| format!("Failed to save reminder state: {error}"))
}

async fn insert_reminder_occurrence_if_absent(
    executor: &mut Transaction<'_, Sqlite>,
    occurrence: &ReminderOccurrenceRecord,
) -> Result<(), String> {
    insert_reminder_occurrence(executor, occurrence, true).await
}

/// Replace every user-owned record inside the caller's transaction. Device
/// settings and metadata are left alone.
pub(crate) async fn replace_app_data(
    transaction: &mut Transaction<'_, Sqlite>,
    data: &AppData,
) -> Result<(), String> {
    let collections = [
        (
            "DELETE FROM completions",
            "SELECT COUNT(*) FROM completions",
            data.completions.len(),
        ),
        (
            "DELETE FROM time_entries",
            "SELECT COUNT(*) FROM time_entries",
            data.time_entries.len(),
        ),
        (
            "DELETE FROM plans",
            "SELECT COUNT(*) FROM plans",
            data.plans.len(),
        ),
        (
            "DELETE FROM task_daily_memos",
            "SELECT COUNT(*) FROM task_daily_memos",
            data.task_daily_memos.len(),
        ),
        (
            "DELETE FROM tasks",
            "SELECT COUNT(*) FROM tasks",
            data.tasks.len(),
        ),
        (
            "DELETE FROM reading_acknowledgements",
            "SELECT COUNT(*) FROM reading_acknowledgements",
            data.reading_acknowledgements.len(),
        ),
        (
            "DELETE FROM reading_items",
            "SELECT COUNT(*) FROM reading_items",
            data.reading_items.len(),
        ),
        (
            "DELETE FROM journal_entries",
            "SELECT COUNT(*) FROM journal_entries",
            data.journal_entries.len(),
        ),
        (
            "DELETE FROM reminder_occurrences",
            "SELECT COUNT(*) FROM reminder_occurrences",
            data.reminder_occurrences.len(),
        ),
        (
            "DELETE FROM reminder_schedules",
            "SELECT COUNT(*) FROM reminder_schedules",
            data.reminder_schedules.len(),
        ),
    ];
    for (delete, _, _) in collections {
        sqlx::query(delete)
            .execute(&mut **transaction)
            .await
            .map_err(|error| format!("Failed to clear existing data: {error}"))?;
    }
    for task in &data.tasks {
        insert_task(transaction, task).await?;
    }
    for plan in &data.plans {
        insert_plan(transaction, plan).await?;
    }
    for completion in &data.completions {
        insert_completion(transaction, completion).await?;
    }
    for entry in &data.time_entries {
        insert_time_entry(transaction, entry).await?;
    }
    for memo in &data.task_daily_memos {
        insert_memo(transaction, memo).await?;
    }
    for item in &data.reading_items {
        insert_reading_item(transaction, item).await?;
    }
    for acknowledgement in &data.reading_acknowledgements {
        insert_reading_acknowledgement_if_absent(transaction, acknowledgement).await?;
    }
    for entry in &data.journal_entries {
        insert_journal_entry(transaction, entry).await?;
    }
    for schedule in &data.reminder_schedules {
        insert_reminder_schedule(transaction, schedule, false).await?;
    }
    for occurrence in &data.reminder_occurrences {
        insert_reminder_occurrence(transaction, occurrence, false).await?;
    }
    // A record dropped by a uniqueness rule must fail the whole replacement.
    for (_, count, expected) in collections {
        let stored: i64 = sqlx::query_scalar(count)
            .fetch_one(&mut **transaction)
            .await
            .map_err(|error| format!("Failed to verify replaced data: {error}"))?;
        if usize::try_from(stored) != Ok(expected) {
            return Err("Some records could not be stored; nothing was changed".to_owned());
        }
    }
    Ok(())
}

async fn import_app_data(
    pool: &SqlitePool,
    data: &AppData,
) -> Result<LegacyMigrationOutput, String> {
    if migration_marker(pool).await?.as_deref() == Some("1") {
        return Ok(LegacyMigrationOutput {
            imported: false,
            skipped_existing_data: false,
        });
    }

    let skipped_existing_data = has_existing_data(pool).await?;

    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin migration transaction: {error}"))?;

    for task in &data.tasks {
        insert_task_if_absent(&mut transaction, task).await?;
    }
    for completion in &data.completions {
        insert_completion(&mut transaction, completion).await?;
    }
    for plan in &data.plans {
        insert_plan_if_absent(&mut transaction, plan).await?;
    }
    for entry in &data.time_entries {
        insert_time_entry_if_absent(&mut transaction, entry).await?;
    }
    for memo in &data.task_daily_memos {
        insert_memo_if_absent(&mut transaction, memo).await?;
    }
    for item in &data.reading_items {
        insert_reading_item_if_absent(&mut transaction, item).await?;
    }
    for acknowledgement in &data.reading_acknowledgements {
        insert_reading_acknowledgement_if_absent(&mut transaction, acknowledgement).await?;
    }
    for entry in &data.journal_entries {
        insert_journal_entry_if_absent(&mut transaction, entry).await?;
    }
    for schedule in &data.reminder_schedules {
        insert_reminder_schedule_if_absent(&mut transaction, schedule).await?;
    }
    for occurrence in &data.reminder_occurrences {
        insert_reminder_occurrence_if_absent(&mut transaction, occurrence).await?;
    }
    set_meta(&mut transaction, LEGACY_STORAGE_MIGRATION_KEY, "1").await?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit data migration: {error}"))?;

    backfill_historical_plans(pool).await?;

    Ok(LegacyMigrationOutput {
        imported: !data.tasks.is_empty()
            || !data.completions.is_empty()
            || !data.time_entries.is_empty()
            || !data.task_daily_memos.is_empty()
            || !data.reading_items.is_empty()
            || !data.reading_acknowledgements.is_empty()
            || !data.journal_entries.is_empty()
            || !data.reminder_schedules.is_empty()
            || !data.reminder_occurrences.is_empty(),
        skipped_existing_data,
    })
}

#[tauri::command]
pub async fn import_legacy_app_data(
    database: State<'_, SqlitePool>,
    data: AppData,
) -> Result<LegacyMigrationOutput, String> {
    let pool = database.inner().clone();
    initialize_schema(&pool).await?;
    import_app_data(&pool, &data).await
}

pub(crate) async fn save_time_entry_records(
    pool: &SqlitePool,
    entries: &[TimeEntryRecord],
) -> Result<(), String> {
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin app data transaction: {error}"))?;
    for entry in entries {
        insert_time_entry(&mut transaction, entry).await?;
    }
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit app data transaction: {error}"))
}

pub(crate) async fn get_setting_value(
    pool: &SqlitePool,
    key: &str,
) -> Result<Option<Value>, String> {
    let row =
        sqlx::query_as::<_, SettingRow>("SELECT value FROM settings_kv WHERE key = ? LIMIT 1")
            .bind(key)
            .fetch_optional(pool)
            .await
            .map_err(|error| format!("Failed to load setting: {error}"))?;

    match row {
        Some(row) => Ok(serde_json::from_str(&row.value).ok()),
        None => Ok(None),
    }
}

pub(crate) async fn set_setting_value(
    pool: &SqlitePool,
    key: &str,
    value: &Value,
) -> Result<(), String> {
    let encoded = serde_json::to_string(value)
        .map_err(|error| format!("Failed to encode setting: {error}"))?;
    sqlx::query(
        "INSERT INTO settings_kv (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(encoded)
    .execute(pool)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to save setting: {error}"))
}

#[tauri::command]
pub async fn save_task(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    task: TaskRecord,
) -> Result<(), String> {
    let pool = database.inner().clone();
    save_task_in_pool(&pool, &task).await?;
    desktop_shell::sync_session_snapshot_from_db(&app, &pool).await;
    Ok(())
}

async fn save_task_in_pool(pool: &SqlitePool, task: &TaskRecord) -> Result<(), String> {
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin app data transaction: {error}"))?;
    insert_task(&mut transaction, task).await?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit app data transaction: {error}"))
}

#[tauri::command]
pub async fn save_plan(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    plan: PlanRecord,
    reminder: Option<PlanReminderRequest>,
) -> Result<(), String> {
    let pool = database.inner().clone();
    save_plan_in_pool(&pool, &plan, reminder.as_ref()).await?;
    desktop_shell::sync_session_snapshot_from_db(&app, &pool).await;
    Ok(())
}

// An editor may have opened before a timer or completion arrived in another
// window. Check again while holding the write transaction.
async fn ensure_editable_plan(
    transaction: &mut Transaction<'_, Sqlite>,
    plan_id: &str,
) -> Result<(), String> {
    let history = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(
            SELECT 1 FROM plans p WHERE p.id = ? AND (
                EXISTS (SELECT 1 FROM time_entries t WHERE t.plan_id = p.id
                    OR (t.plan_id IS NULL AND t.task_id = p.routine_id AND t.date IN (p.date, p.moved_to_ymd)))
                OR EXISTS (SELECT 1 FROM completions c WHERE c.plan_id = p.id
                    OR (c.plan_id IS NULL AND c.task_id = p.routine_id AND c.date IN (p.date, p.moved_to_ymd)))
            )
        )",
    )
    .bind(plan_id)
    .fetch_one(&mut **transaction)
    .await
    .map_err(|error| format!("Failed to check plan history: {error}"))?;
    if history {
        return Err("Cannot edit a plan with recorded activity".to_owned());
    }
    Ok(())
}

async fn save_plan_in_pool(
    pool: &SqlitePool,
    plan: &PlanRecord,
    reminder: Option<&PlanReminderRequest>,
) -> Result<(), String> {
    frilday_contract::commands::validate_plan_record(plan)?;
    let mut transaction = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| format!("Failed to begin app data transaction: {error}"))?;
    ensure_editable_plan(&mut transaction, &plan.id).await?;
    insert_plan(&mut transaction, plan).await?;
    if let Some(request) = reminder {
        let id = plan_reminder_id(&plan.id);
        let enabled_label = if request.enabled.is_none() {
            sqlx::query_scalar::<_, String>(
                "SELECT COALESCE(label, '') FROM reminder_schedules WHERE id = ? AND is_enabled = 1",
            )
            .bind(&id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|error| format!("Failed to load the plan reminder: {error}"))?
        } else {
            None
        };
        if let Some(schedule) = request.for_plan(plan, enabled_label)? {
            reschedule_reminder(
                &mut transaction,
                &schedule,
                &request.date,
                request.current_minute_of_day,
            )
            .await?;
        } else {
            disable_reminder(&mut transaction, &id, None).await?;
        }
    }
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit app data transaction: {error}"))
}

#[tauri::command]
pub async fn delete_plan(database: State<'_, SqlitePool>, plan_id: String) -> Result<(), String> {
    let mut transaction = database
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| format!("Failed to begin plan deletion: {error}"))?;
    ensure_editable_plan(&mut transaction, &plan_id).await?;
    disable_reminder(&mut transaction, &plan_reminder_id(&plan_id), None).await?;
    sqlx::query("DELETE FROM plans WHERE id = ?")
        .bind(plan_id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to remove plan: {error}"))?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit plan deletion: {error}"))
}

async fn update_task_activity(
    connection: &mut SqliteConnection,
    task_id: &str,
    active: bool,
) -> Result<(), String> {
    let result = sqlx::query(
        "UPDATE tasks SET is_active = ? WHERE id = ? AND
            (? OR NOT EXISTS (SELECT 1 FROM time_entries WHERE task_id = ? AND ended_at IS NULL))",
    )
    .bind(active)
    .bind(task_id)
    .bind(active)
    .bind(task_id)
    .execute(connection)
    .await
    .map_err(|error| format!("Failed to update task state: {error}"))?;
    if result.rows_affected() == 0 {
        return Err("Routine is missing or still has an open timer".to_owned());
    }
    Ok(())
}

#[tauri::command]
pub async fn set_task_active(
    database: State<'_, SqlitePool>,
    request: TaskActiveRequest,
) -> Result<(), String> {
    let mut connection = database
        .acquire()
        .await
        .map_err(|error| error.to_string())?;
    update_task_activity(&mut connection, &request.task_id, request.is_active).await
}

#[tauri::command]
pub async fn delete_task(database: State<'_, SqlitePool>, task_id: String) -> Result<(), String> {
    let pool = database.inner().clone();
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin app data transaction: {error}"))?;
    for statement in [
        "DELETE FROM completions WHERE task_id = ?",
        "DELETE FROM time_entries WHERE task_id = ?",
    ] {
        sqlx::query(statement)
            .bind(&task_id)
            .execute(&mut *transaction)
            .await
            .map_err(|error| format!("Failed to delete task data: {error}"))?;
    }
    sqlx::query("DELETE FROM plans WHERE routine_id = ?")
        .bind(&task_id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to delete task plans: {error}"))?;
    sqlx::query("DELETE FROM tasks WHERE id = ?")
        .bind(task_id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to delete task: {error}"))?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit app data transaction: {error}"))
}

#[tauri::command]
pub async fn set_completion(
    database: State<'_, SqlitePool>,
    request: CompletionStateRequest,
) -> Result<(), String> {
    request.validate()?;
    let mut transaction = database
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| format!("Failed to begin completion update: {error}"))?;
    if request.completed {
        if let Some(plan) = &request.materialized_plan {
            insert_plan_if_absent(&mut transaction, plan).await?;
        }
        if let Some(id) = &request.plan_id {
            let row = sqlx::query_as::<_, PlanRow>("SELECT * FROM plans WHERE id = ?")
                .bind(id)
                .fetch_optional(&mut *transaction)
                .await
                .map_err(|error| format!("Failed to read completion plan: {error}"))?
                .ok_or("The plan no longer exists")?;
            request.validate_plan(&plan_from_row(row)?)?;
        }
        sqlx::query(
            "INSERT INTO completions (task_id, plan_id, date) VALUES (?, ?, ?)
             ON CONFLICT(task_id, date) DO UPDATE SET plan_id = excluded.plan_id",
        )
        .bind(&request.task_id)
        .bind(&request.plan_id)
        .bind(&request.date)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to save completion: {error}"))?;
        if request.auto_archive {
            update_task_activity(&mut transaction, &request.task_id, false).await?;
        }
    } else {
        sqlx::query("DELETE FROM completions WHERE task_id = ? AND date = ?")
            .bind(request.task_id)
            .bind(request.date)
            .execute(&mut *transaction)
            .await
            .map_err(|error| format!("Failed to remove completion: {error}"))?;
    }
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit completion: {error}"))
}

#[tauri::command]
pub async fn save_time_entries(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    entries: Vec<TimeEntryRecord>,
) -> Result<(), String> {
    let pool = database.inner().clone();
    {
        let _guard = authority.lock().await;
        save_time_entry_records(&pool, &entries).await?;
    }
    desktop_shell::sync_session_snapshot_from_db(&app, &pool).await;
    Ok(())
}

#[tauri::command]
pub async fn save_task_daily_memo(
    database: State<'_, SqlitePool>,
    memo: TaskDailyMemoRecord,
) -> Result<(), String> {
    let pool = database.inner().clone();
    if memo.text.trim().is_empty() {
        sqlx::query("DELETE FROM task_daily_memos WHERE task_id = ? AND date = ?")
            .bind(memo.task_id)
            .bind(memo.date)
            .execute(&pool)
            .await
            .map(|_| ())
            .map_err(|error| format!("Failed to remove daily memo: {error}"))
    } else {
        let mut transaction = pool
            .begin()
            .await
            .map_err(|error| format!("Failed to begin app data transaction: {error}"))?;
        insert_memo(&mut transaction, &memo).await?;
        transaction
            .commit()
            .await
            .map_err(|error| format!("Failed to commit app data transaction: {error}"))
    }
}

#[tauri::command]
pub async fn save_journal_entry(
    database: State<'_, SqlitePool>,
    entry: JournalEntryRecord,
) -> Result<(), String> {
    let pool = database.inner().clone();
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin journal transaction: {error}"))?;
    insert_journal_entry(&mut transaction, &entry).await?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to save journal transaction: {error}"))
}

#[tauri::command]
pub async fn delete_journal_entry(
    database: State<'_, SqlitePool>,
    request: JournalEntryDeleteRequest,
) -> Result<(), String> {
    let pool = database.inner().clone();
    let entry_id = JournalEntryId::new(request.entry_id).map_err(|error| error.to_string())?;
    sqlx::query("DELETE FROM journal_entries WHERE id = ?")
        .bind(entry_id.as_str())
        .execute(&pool)
        .await
        .map(|_| ())
        .map_err(|error| format!("Failed to delete journal entry: {error}"))
}

#[tauri::command]
pub async fn save_reminder_schedule(
    database: State<'_, SqlitePool>,
    schedule: ReminderScheduleRecord,
    date: String,
    current_minute_of_day: u16,
) -> Result<(), String> {
    let pool = database.inner().clone();
    save_reminder_schedule_in_pool(&pool, &schedule, &date, current_minute_of_day).await
}

/// `date` and `current_minute_of_day` are the local time of the change.
async fn save_reminder_schedule_in_pool(
    pool: &SqlitePool,
    schedule: &ReminderScheduleRecord,
    date: &str,
    current_minute_of_day: u16,
) -> Result<(), String> {
    LocalDate::parse(date).map_err(|error| error.to_string())?;
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin reminder transaction: {error}"))?;
    reschedule_reminder(&mut transaction, schedule, date, current_minute_of_day).await?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to save reminder schedule: {error}"))
}

async fn reschedule_reminder(
    transaction: &mut Transaction<'_, Sqlite>,
    schedule: &ReminderScheduleRecord,
    date: &str,
    current_minute_of_day: u16,
) -> Result<(), String> {
    insert_reminder_schedule(transaction, schedule, false).await?;
    // While its time is still ahead today, an occurrence that was cancelled or
    // already delivered must not silence it. Other days keep their history.
    let reopened =
        (schedule.is_enabled && schedule.minute_of_day > current_minute_of_day).then_some(date);
    sqlx::query(
        "DELETE FROM reminder_occurrences
         WHERE schedule_id = ?
           AND (status IN ('scheduled', 'claimed') OR occurrence_date = ?)",
    )
    .bind(&schedule.id)
    .bind(reopened)
    .execute(&mut **transaction)
    .await
    .map_err(|error| format!("Failed to reschedule reminder occurrences: {error}"))?;
    Ok(())
}

#[tauri::command]
pub async fn cancel_reminder_schedule(
    database: State<'_, SqlitePool>,
    request: ReminderOccurrenceRequest,
) -> Result<(), String> {
    let pool = database.inner().clone();
    cancel_reminder_schedule_in_pool(&pool, &request).await
}

async fn cancel_reminder_schedule_in_pool(
    pool: &SqlitePool,
    request: &ReminderOccurrenceRequest,
) -> Result<(), String> {
    let schedule_id =
        ReminderId::new(request.schedule_id.clone()).map_err(|error| error.to_string())?;
    LocalDate::parse(&request.date).map_err(|error| error.to_string())?;
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin reminder cancellation: {error}"))?;
    let stored_schedule =
        sqlx::query_scalar::<_, i64>("SELECT 1 FROM reminder_schedules WHERE id = ?")
            .bind(schedule_id.as_str())
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|error| format!("Failed to inspect reminder schedule: {error}"))?;
    if stored_schedule.is_none() {
        if let Some(target_id) = reading_target_id_from_reminder_id(schedule_id.as_str()) {
            if let Some(row) = sqlx::query_as::<_, ReadingItemRow>(
                "SELECT id, title, source, original_text, translation, schedule_kind,
                        days_of_week, scheduled_minutes_after_midnight, position,
                        is_archived, created_at_millis, updated_at_millis
                 FROM reading_items WHERE id = ?",
            )
            .bind(target_id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|error| format!("Failed to load reading reminder source: {error}"))?
            {
                let item = reading_item_from_record(&reading_item_from_row(row)?)?;
                let mut disabled = reading_reminder_schedule_record(
                    &item,
                    LocalDate::parse(&request.date).map_err(|error| error.to_string())?,
                    false,
                )?;
                if disabled.id == request.schedule_id {
                    disabled.updated_at_millis = item.updated_at().unix_millis();
                    insert_reminder_schedule(&mut transaction, &disabled, false).await?;
                }
            }
        }
    }
    disable_reminder(&mut transaction, schedule_id.as_str(), Some(&request.date)).await?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit reminder cancellation: {error}"))
}

async fn disable_reminder(
    transaction: &mut Transaction<'_, Sqlite>,
    schedule_id: &str,
    date: Option<&str>,
) -> Result<(), String> {
    sqlx::query("UPDATE reminder_schedules SET is_enabled = 0 WHERE id = ?")
        .bind(schedule_id)
        .execute(&mut **transaction)
        .await
        .map_err(|error| format!("Failed to cancel reminder schedule: {error}"))?;
    sqlx::query(
        "UPDATE reminder_occurrences SET status = 'cancelled'
         WHERE schedule_id = ? AND (? IS NULL OR occurrence_date = ?) AND status IN ('scheduled', 'claimed')",
    )
    .bind(schedule_id)
    .bind(date)
    .bind(date)
    .execute(&mut **transaction)
    .await
    .map_err(|error| format!("Failed to cancel reminder occurrence: {error}"))?;
    Ok(())
}

#[tauri::command]
pub async fn snooze_reminder_occurrence(
    database: State<'_, SqlitePool>,
    request: ReminderSnoozeRequest,
) -> Result<(), String> {
    let pool = database.inner().clone();
    snooze_reminder_occurrence_in_pool(&pool, request).await
}

async fn snooze_reminder_occurrence_in_pool(
    pool: &SqlitePool,
    request: ReminderSnoozeRequest,
) -> Result<(), String> {
    let schedule_id = ReminderId::new(request.schedule_id).map_err(|error| error.to_string())?;
    LocalDate::parse(&request.date).map_err(|error| error.to_string())?;
    let result = sqlx::query(
        "UPDATE reminder_occurrences
         SET status = 'scheduled', snoozed_until_millis = ?, delivered_at_millis = NULL,
             updated_at_millis = ?
         WHERE schedule_id = ? AND occurrence_date = ? AND status != 'cancelled'",
    )
    .bind(request.snoozed_until_millis)
    .bind(request.snoozed_until_millis)
    .bind(schedule_id.as_str())
    .bind(&request.date)
    .execute(pool)
    .await
    .map_err(|error| format!("Failed to snooze reminder: {error}"))?;
    if result.rows_affected() == 0 {
        return Err("Reminder occurrence was not found or was cancelled".to_owned());
    }
    Ok(())
}

#[tauri::command]
pub async fn complete_reminder_notification(
    database: State<'_, SqlitePool>,
    request: ReminderOccurrenceRequest,
    permission_granted: bool,
    delayed: bool,
    now_millis: i64,
) -> Result<(), String> {
    let pool = database.inner().clone();
    complete_reminder_notification_in_pool(&pool, &request, permission_granted, delayed, now_millis)
        .await
}

#[tauri::command]
pub async fn claim_timer_target_notification(
    database: State<'_, SqlitePool>,
    session_id: String,
    now_millis: i64,
) -> Result<bool, String> {
    let pool = database.inner().clone();
    claim_timer_target_notification_in_pool(&pool, &session_id, now_millis).await
}

async fn claim_timer_target_notification_in_pool(
    pool: &SqlitePool,
    session_id: &str,
    now_millis: i64,
) -> Result<bool, String> {
    let session_id = session_id.trim();
    if session_id.is_empty() || session_id.chars().count() > 160 {
        return Err("Timer session identity is invalid".to_owned());
    }
    let result = sqlx::query(
        "INSERT OR IGNORE INTO timer_target_notifications (session_id, notified_at_millis)
         VALUES (?, ?)",
    )
    .bind(session_id)
    .bind(now_millis)
    .execute(pool)
    .await
    .map_err(|error| format!("Failed to record timer target notification: {error}"))?;
    Ok(result.rows_affected() == 1)
}

async fn complete_reminder_notification_in_pool(
    pool: &SqlitePool,
    request: &ReminderOccurrenceRequest,
    permission_granted: bool,
    delayed: bool,
    now_millis: i64,
) -> Result<(), String> {
    let schedule_id =
        ReminderId::new(request.schedule_id.clone()).map_err(|error| error.to_string())?;
    LocalDate::parse(&request.date).map_err(|error| error.to_string())?;
    let status = if permission_granted {
        if delayed {
            "delayed"
        } else {
            "delivered"
        }
    } else {
        "permissionDenied"
    };
    let result = sqlx::query(
        "UPDATE reminder_occurrences
         SET status = ?, delivered_at_millis = ?, updated_at_millis = ?
         WHERE schedule_id = ? AND occurrence_date = ? AND status = 'claimed'",
    )
    .bind(status)
    .bind(if permission_granted {
        Some(now_millis)
    } else {
        None
    })
    .bind(now_millis)
    .bind(schedule_id.as_str())
    .bind(&request.date)
    .execute(pool)
    .await
    .map_err(|error| format!("Failed to record reminder delivery: {error}"))?;
    if result.rows_affected() == 0 {
        return Err("Reminder was no longer awaiting notification".to_owned());
    }
    Ok(())
}

async fn reminder_schedules_for_date(
    pool: &SqlitePool,
    date: &str,
) -> Result<Vec<ReminderScheduleRecord>, String> {
    let rows = sqlx::query_as::<_, ReminderScheduleRow>(
        "SELECT id, target_kind, target_id, label, start_date, minute_of_day,
                rule_kind, days_of_week, is_enabled, created_at_millis, updated_at_millis
         FROM reminder_schedules ORDER BY start_date ASC, minute_of_day ASC, id ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|error| format!("Failed to load reminder schedules: {error}"))?;
    let mut schedules = rows
        .into_iter()
        .map(reminder_schedule_from_row)
        .collect::<Result<Vec<_>, _>>()?;
    let date = LocalDate::parse(date).map_err(|error| error.to_string())?;
    let data = load_app_data_from_pool(pool).await?;
    let items = data
        .reading_items
        .iter()
        .map(reading_item_from_record)
        .collect::<Result<Vec<_>, _>>()?;
    let acknowledgements = data
        .reading_acknowledgements
        .iter()
        .map(|record| {
            Ok(ReadingAcknowledgement::new(
                ReadingItemId::new(record.item_id.clone()).map_err(|error| error.to_string())?,
                LocalDate::parse(&record.date).map_err(|error| error.to_string())?,
                record.read_at_millis.map(Timestamp::from_unix_millis),
            ))
        })
        .collect::<Result<Vec<_>, String>>()?;
    for due in frilday_core::reading_due_on_date(&items, &acknowledgements, date) {
        if due.is_read {
            continue;
        }
        if due.item.scheduled_minutes_after_midnight().is_none() {
            continue;
        }
        let target_id = due.item.id().to_string();
        if schedules.iter().any(|schedule| {
            schedule.target_kind == "reading" && schedule.target_id.as_deref() == Some(&target_id)
        }) {
            continue;
        }
        schedules.push(reading_reminder_schedule_record(due.item, date, true)?);
    }
    Ok(schedules)
}

#[tauri::command]
pub async fn reconcile_today_reminders(
    database: State<'_, SqlitePool>,
    date: String,
    now_millis: i64,
    current_minute_of_day: u16,
) -> Result<Vec<ReminderViewRecord>, String> {
    let pool = database.inner().clone();
    reconcile_today_reminders_in_pool(&pool, &date, now_millis, current_minute_of_day).await
}

async fn reconcile_today_reminders_in_pool(
    pool: &SqlitePool,
    date: &str,
    now_millis: i64,
    current_minute_of_day: u16,
) -> Result<Vec<ReminderViewRecord>, String> {
    let current_date = LocalDate::parse(date).map_err(|error| error.to_string())?;
    if current_minute_of_day >= 24 * 60 {
        return Err("Current local time is outside the supported day".to_owned());
    }
    let now = Timestamp::from_unix_millis(now_millis);
    let schedule_records = reminder_schedules_for_date(pool, date).await?;
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin reminder reconciliation: {error}"))?;
    let mut views = Vec::new();
    for schedule_record in schedule_records {
        let schedule = reminder_schedule_from_record(&schedule_record)?;
        let occurrence_row = sqlx::query_as::<_, ReminderOccurrenceRow>(
            "SELECT schedule_id, occurrence_date, status, snoozed_until_millis,
                    delivered_at_millis, updated_at_millis
             FROM reminder_occurrences WHERE schedule_id = ? AND occurrence_date = ?",
        )
        .bind(&schedule_record.id)
        .bind(date)
        .fetch_optional(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to load reminder occurrence: {error}"))?;
        let existing = occurrence_row
            .map(reminder_occurrence_from_row)
            .transpose()?;
        if !schedule.is_scheduled_on(current_date) {
            if !schedule.is_enabled() {
                if let Some(occurrence) = existing {
                    views.push(ReminderViewRecord {
                        schedule: schedule_record,
                        occurrence,
                        delayed: false,
                        should_notify: false,
                    });
                }
            }
            continue;
        }
        let is_new = existing.is_none();
        let occurrence = existing.unwrap_or(ReminderOccurrenceRecord {
            schedule_id: schedule_record.id.clone(),
            date: date.to_owned(),
            status: "scheduled".to_owned(),
            snoozed_until_millis: None,
            delivered_at_millis: None,
            updated_at_millis: now_millis,
        });
        if is_new {
            insert_reminder_occurrence(&mut transaction, &occurrence, false).await?;
        }
        let state = reminder_occurrence_state(&occurrence.status)?;
        let due_state = frilday_core::reminder_due_state(
            &schedule,
            current_date,
            state,
            occurrence
                .snoozed_until_millis
                .map(Timestamp::from_unix_millis),
            frilday_core::ReminderClock {
                date: current_date,
                minute_of_day: current_minute_of_day,
                now,
            },
            5,
        );
        let mut next = occurrence.clone();
        let mut delayed = false;
        let mut should_notify = false;
        match due_state {
            ReminderDueState::Due {
                delayed: is_delayed,
            } if state == ReminderOccurrenceState::Scheduled => {
                let result = sqlx::query(
                    "UPDATE reminder_occurrences SET status = 'claimed', updated_at_millis = ?
                     WHERE schedule_id = ? AND occurrence_date = ? AND status = 'scheduled'",
                )
                .bind(now_millis)
                .bind(&schedule_record.id)
                .bind(date)
                .execute(&mut *transaction)
                .await
                .map_err(|error| format!("Failed to claim due reminder: {error}"))?;
                if result.rows_affected() == 1 {
                    next.status = "claimed".to_owned();
                    next.updated_at_millis = now_millis;
                    delayed = is_delayed;
                    should_notify = true;
                }
            }
            ReminderDueState::Missed if state == ReminderOccurrenceState::Scheduled => {
                sqlx::query(
                    "UPDATE reminder_occurrences SET status = 'missed', updated_at_millis = ?
                     WHERE schedule_id = ? AND occurrence_date = ? AND status = 'scheduled'",
                )
                .bind(now_millis)
                .bind(&schedule_record.id)
                .bind(date)
                .execute(&mut *transaction)
                .await
                .map_err(|error| format!("Failed to mark reminder missed: {error}"))?;
                next.status = "missed".to_owned();
                next.updated_at_millis = now_millis;
            }
            ReminderDueState::Resolved
                if state == ReminderOccurrenceState::Claimed
                    && now_millis.saturating_sub(occurrence.updated_at_millis) > 60_000 =>
            {
                sqlx::query(
                    "UPDATE reminder_occurrences SET status = 'missed', updated_at_millis = ?
                     WHERE schedule_id = ? AND occurrence_date = ? AND status = 'claimed'",
                )
                .bind(now_millis)
                .bind(&schedule_record.id)
                .bind(date)
                .execute(&mut *transaction)
                .await
                .map_err(|error| format!("Failed to recover interrupted reminder: {error}"))?;
                next.status = "missed".to_owned();
                next.updated_at_millis = now_millis;
            }
            _ => {}
        }
        views.push(ReminderViewRecord {
            schedule: reminder_schedule_to_record(&schedule),
            occurrence: next,
            delayed,
            should_notify,
        });
    }
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit reminder reconciliation: {error}"))?;
    Ok(views)
}

#[tauri::command]
pub async fn list_reminders_for_date(
    database: State<'_, SqlitePool>,
    date: String,
    now_millis: i64,
    current_minute_of_day: u16,
) -> Result<Vec<ReminderViewRecord>, String> {
    let pool = database.inner().clone();
    list_reminders_for_date_in_pool(&pool, &date, now_millis, current_minute_of_day).await
}

async fn list_reminders_for_date_in_pool(
    pool: &SqlitePool,
    date: &str,
    now_millis: i64,
    current_minute_of_day: u16,
) -> Result<Vec<ReminderViewRecord>, String> {
    let current_date = LocalDate::parse(date).map_err(|error| error.to_string())?;
    if current_minute_of_day >= 24 * 60 {
        return Err("Current local time is outside the supported day".to_owned());
    }
    let now = Timestamp::from_unix_millis(now_millis);
    let schedule_records = reminder_schedules_for_date(pool, date).await?;
    let mut views = Vec::new();
    for schedule_record in schedule_records {
        let schedule = reminder_schedule_from_record(&schedule_record)?;
        let row = sqlx::query_as::<_, ReminderOccurrenceRow>(
            "SELECT schedule_id, occurrence_date, status, snoozed_until_millis,
                    delivered_at_millis, updated_at_millis
             FROM reminder_occurrences WHERE schedule_id = ? AND occurrence_date = ?",
        )
        .bind(&schedule_record.id)
        .bind(date)
        .fetch_optional(pool)
        .await
        .map_err(|error| format!("Failed to load reminder occurrence: {error}"))?;
        let existing = row.map(reminder_occurrence_from_row).transpose()?;
        if !schedule.is_scheduled_on(current_date) && existing.is_none() {
            continue;
        }
        let occurrence = existing.unwrap_or(ReminderOccurrenceRecord {
            schedule_id: schedule_record.id.clone(),
            date: date.to_owned(),
            status: "scheduled".to_owned(),
            snoozed_until_millis: None,
            delivered_at_millis: None,
            updated_at_millis: now_millis,
        });
        let state = reminder_occurrence_state(&occurrence.status)?;
        let due_state = frilday_core::reminder_due_state(
            &schedule,
            current_date,
            state,
            occurrence
                .snoozed_until_millis
                .map(Timestamp::from_unix_millis),
            frilday_core::ReminderClock {
                date: current_date,
                minute_of_day: current_minute_of_day,
                now,
            },
            5,
        );
        let mut display_occurrence = occurrence;
        if due_state == ReminderDueState::Missed && state == ReminderOccurrenceState::Scheduled {
            display_occurrence.status = "missed".to_owned();
        }
        views.push(ReminderViewRecord {
            schedule: schedule_record,
            occurrence: display_occurrence,
            delayed: matches!(due_state, ReminderDueState::Due { delayed: true }),
            should_notify: false,
        });
    }
    Ok(views)
}

#[tauri::command]
pub async fn save_reading_item(
    database: State<'_, SqlitePool>,
    item: ReadingItemRecord,
) -> Result<(), String> {
    let pool = database.inner().clone();
    save_reading_item_record(&pool, &item).await
}

async fn save_reading_item_record(
    pool: &SqlitePool,
    item: &ReadingItemRecord,
) -> Result<(), String> {
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin reading item transaction: {error}"))?;
    let existing_archived =
        sqlx::query_scalar::<_, i64>("SELECT is_archived FROM reading_items WHERE id = ?")
            .bind(&item.id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|error| format!("Failed to inspect reading item position: {error}"))?;
    let mut item = item.clone();
    if !item.is_archived && existing_archived != Some(0) {
        let maximum_position = sqlx::query_scalar::<_, Option<i64>>(
            "SELECT MAX(position) FROM reading_items WHERE is_archived = 0",
        )
        .fetch_one(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to find reading item position: {error}"))?;
        let next_position = maximum_position
            .unwrap_or(-1)
            .checked_add(1)
            .and_then(|position| u32::try_from(position).ok())
            .ok_or_else(|| "Reading order exceeds the supported item count".to_owned())?;
        item.position = next_position;
    }
    insert_reading_item(&mut transaction, &item).await?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to save reading item transaction: {error}"))
}

#[tauri::command]
pub async fn archive_reading_item(
    database: State<'_, SqlitePool>,
    request: ReadingArchiveRequest,
) -> Result<(), String> {
    let pool = database.inner().clone();
    let item_id = ReadingItemId::new(request.item_id).map_err(|error| error.to_string())?;
    let row = sqlx::query_as::<_, ReadingItemRow>(
        "SELECT id, title, source, original_text, translation, schedule_kind,
                days_of_week, scheduled_minutes_after_midnight, position,
                is_archived, created_at_millis, updated_at_millis
         FROM reading_items WHERE id = ?",
    )
    .bind(item_id.as_str())
    .fetch_optional(&pool)
    .await
    .map_err(|error| format!("Failed to find reading item: {error}"))?
    .ok_or_else(|| "Reading item was not found".to_owned())?;
    let existing = reading_item_from_row(row)?;
    let item = reading_item_from_record(&existing)?;
    let updated = item.with_archive_state(
        request.is_archived,
        Timestamp::from_unix_millis(request.updated_at_millis),
    );
    let mut record = reading_item_to_record(&updated);
    record.id = item_id.into_inner();
    save_reading_item_record(&pool, &record).await
}

#[tauri::command]
pub async fn reorder_reading_items(
    database: State<'_, SqlitePool>,
    request: ReadingOrderRequest,
) -> Result<(), String> {
    let pool = database.inner().clone();
    let item_ids = request
        .item_ids
        .iter()
        .map(|item_id| ReadingItemId::new(item_id.clone()).map_err(|error| error.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    let positions =
        frilday_core::reindex_reading_items(&item_ids).map_err(|error| error.to_string())?;
    let mut existing_ids = sqlx::query_scalar::<_, String>(
        "SELECT id FROM reading_items WHERE is_archived = 0 ORDER BY position ASC, id ASC",
    )
    .fetch_all(&pool)
    .await
    .map_err(|error| format!("Failed to load reading order: {error}"))?;
    let mut requested_ids = request.item_ids;
    existing_ids.sort();
    requested_ids.sort();
    if existing_ids != requested_ids {
        return Err("Reading order must contain each active item exactly once".to_owned());
    }

    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin reading order transaction: {error}"))?;
    for (item_id, position) in positions {
        sqlx::query("UPDATE reading_items SET position = ? WHERE id = ? AND is_archived = 0")
            .bind(i64::from(position))
            .bind(item_id.as_str())
            .execute(&mut *transaction)
            .await
            .map_err(|error| format!("Failed to update reading order: {error}"))?;
    }
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to save reading order: {error}"))
}

#[tauri::command]
pub async fn set_reading_acknowledgement(
    database: State<'_, SqlitePool>,
    request: ReadingAcknowledgementRequest,
) -> Result<(), String> {
    set_reading_acknowledgement_in_pool(&database, &request).await
}

async fn set_reading_acknowledgement_in_pool(
    pool: &SqlitePool,
    request: &ReadingAcknowledgementRequest,
) -> Result<(), String> {
    let item_id = ReadingItemId::new(request.item_id.clone()).map_err(|error| error.to_string())?;
    let date = LocalDate::parse(&request.date).map_err(|error| error.to_string())?;
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin reading acknowledgement transaction: {error}"))?;
    let row = sqlx::query_as::<_, ReadingItemRow>(
        "SELECT id, title, source, original_text, translation, schedule_kind,
                days_of_week, scheduled_minutes_after_midnight, position,
                is_archived, created_at_millis, updated_at_millis
         FROM reading_items WHERE id = ?",
    )
    .bind(item_id.as_str())
    .fetch_optional(&mut *transaction)
    .await
    .map_err(|error| format!("Failed to find reading item: {error}"))?
    .ok_or_else(|| "Reading item was not found".to_owned())?;
    let item_record = reading_item_from_row(row)?;
    let item = reading_item_from_record(&item_record)?;
    let existing_row = sqlx::query_as::<_, ReadingAcknowledgementRow>(
        "SELECT item_id, occurrence_date, read_at_millis
         FROM reading_acknowledgements WHERE item_id = ? AND occurrence_date = ?",
    )
    .bind(item_id.as_str())
    .bind(&request.date)
    .fetch_optional(&mut *transaction)
    .await
    .map_err(|error| format!("Failed to load reading history: {error}"))?;
    let existing = existing_row
        .map(reading_acknowledgement_from_row)
        .transpose()?
        .map(|record| {
            ReadingAcknowledgement::new(
                item_id.clone(),
                date,
                record.read_at_millis.map(Timestamp::from_unix_millis),
            )
        });
    let next = frilday_core::set_reading_status(
        &item,
        existing.as_ref(),
        date,
        request.is_read,
        Timestamp::from_unix_millis(request.read_at_millis),
    )
    .map_err(|error| error.to_string())?;
    if let Some(acknowledgement) = next {
        sqlx::query(
            "INSERT INTO reading_acknowledgements (item_id, occurrence_date, read_at_millis)
             VALUES (?, ?, ?)
             ON CONFLICT(item_id, occurrence_date) DO UPDATE SET
                read_at_millis = excluded.read_at_millis",
        )
        .bind(acknowledgement.item_id().as_str())
        .bind(acknowledgement.date().to_string())
        .bind(acknowledgement.read_at().map(Timestamp::unix_millis))
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to save reading history: {error}"))?;
    } else if !request.is_read {
        sqlx::query(
            "DELETE FROM reading_acknowledgements WHERE item_id = ? AND occurrence_date = ?",
        )
        .bind(item_id.as_str())
        .bind(&request.date)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to clear reading history: {error}"))?;
    }
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit reading history: {error}"))
}

#[tauri::command]
pub async fn get_setting(
    database: State<'_, SqlitePool>,
    key: String,
) -> Result<Option<Value>, String> {
    let pool = database.inner().clone();
    get_setting_value(&pool, &key).await
}

#[tauri::command]
pub async fn set_setting(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    request: SettingRequest,
) -> Result<(), String> {
    let pool = database.inner().clone();
    set_setting_value(&pool, &request.key, &request.value).await?;
    desktop_shell::notify_setting_changed(&app, &request.key, &request.value);
    Ok(())
}

#[cfg(test)]
mod parity_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    fn sample_data() -> AppData {
        AppData {
            tasks: vec![TaskRecord {
                id: "task-1".to_owned(),
                title: "Focus".to_owned(),
                description: "".to_owned(),
                category: "weekday".to_owned(),
                days_of_week: vec!["Mon".to_owned(), "Wed".to_owned()],
                duration_minutes: Some(30),
                scheduled_minute: None,
                start_ymd: None,
                completion_limit: None,
                occurrence_limit: None,
                is_active: true,
                created_at: "2026-01-01T00:00:00.000Z".to_owned(),
            }],
            completions: vec![CompletionRecord {
                task_id: "task-1".to_owned(),
                plan_id: Some("routine-plan:6:task-1:2026-01-05".to_owned()),
                date: "2026-01-05".to_owned(),
            }],
            plans: vec![PlanRecord {
                id: "routine-plan:6:task-1:2026-01-05".to_owned(),
                routine_id: Some("task-1".to_owned()),
                title: None,
                date: "2026-01-05".to_owned(),
                baseline_duration_minutes: Some(30),
                duration_override_minutes: None,
                scheduled_minute: None,
                status: "planned".to_owned(),
                moved_to_ymd: None,
                source: PlanSourceRecord::default(),
            }],
            time_entries: vec![TimeEntryRecord {
                id: "entry-1".to_owned(),
                task_id: "task-1".to_owned(),
                plan_id: Some("routine-plan:6:task-1:2026-01-05".to_owned()),
                date: "2026-01-05".to_owned(),
                started_at: "2026-01-05T09:00:00.000Z".to_owned(),
                ended_at: None,
                paused_at: Some("2026-01-05T09:30:00.000Z".to_owned()),
                active_started_at: None,
                accumulated_millis: 1_800_000,
                minutes: 30,
            }],
            task_daily_memos: vec![TaskDailyMemoRecord {
                id: "task-1_2026-01-05".to_owned(),
                task_id: "task-1".to_owned(),
                date: "2026-01-05".to_owned(),
                text: "Good focus".to_owned(),
                updated_at: "2026-01-05T09:30:00.000Z".to_owned(),
            }],
            reading_items: vec![],
            reading_acknowledgements: vec![],
            journal_entries: vec![JournalEntryRecord {
                id: "journal-1".to_owned(),
                date: "2026-01-05".to_owned(),
                text: "A useful focus note".to_owned(),
                routine_id: Some("task-1".to_owned()),
                plan_id: Some("routine-plan:6:task-1:2026-01-05".to_owned()),
                session_id: Some("entry-1".to_owned()),
                created_at_millis: 1_000,
                updated_at_millis: 1_500,
            }],
            reminder_schedules: vec![ReminderScheduleRecord {
                id: "reminder-sample".to_owned(),
                target_kind: "custom".to_owned(),
                target_id: None,
                label: Some("Review notes".to_owned()),
                start_date: "2026-01-05".to_owned(),
                minute_of_day: 600,
                rule_kind: "once".to_owned(),
                days_of_week: vec![],
                is_enabled: true,
                created_at_millis: 1_000,
                updated_at_millis: 1_500,
            }],
            reminder_occurrences: vec![ReminderOccurrenceRecord {
                schedule_id: "reminder-sample".to_owned(),
                date: "2026-01-05".to_owned(),
                status: "delivered".to_owned(),
                snoozed_until_millis: None,
                delivered_at_millis: Some(2_000),
                updated_at_millis: 2_000,
            }],
        }
    }

    fn representative_legacy_data() -> AppData {
        AppData {
            tasks: vec![
                TaskRecord {
                    id: "active-weekday".to_owned(),
                    title: "English study".to_owned(),
                    description: "Review vocabulary".to_owned(),
                    category: "weekday".to_owned(),
                    days_of_week: vec![
                        "Mon".to_owned(),
                        "Tue".to_owned(),
                        "Wed".to_owned(),
                        "Thu".to_owned(),
                        "Fri".to_owned(),
                    ],
                    duration_minutes: Some(45),
                    scheduled_minute: None,
                    start_ymd: Some("2026-01-05".to_owned()),
                    completion_limit: Some(3),
                    occurrence_limit: Some(5),
                    is_active: true,
                    created_at: "2026-01-01T08:00:00.000Z".to_owned(),
                },
                TaskRecord {
                    id: "archived-weekend".to_owned(),
                    title: "Weekend planning".to_owned(),
                    description: "Historical routine".to_owned(),
                    category: "weekend".to_owned(),
                    days_of_week: vec!["Sat".to_owned(), "Sun".to_owned()],
                    duration_minutes: Some(20),
                    scheduled_minute: None,
                    start_ymd: None,
                    completion_limit: Some(2),
                    occurrence_limit: None,
                    is_active: false,
                    created_at: "2025-12-01T08:00:00.000Z".to_owned(),
                },
                TaskRecord {
                    id: "active-custom".to_owned(),
                    title: "Project writing".to_owned(),
                    description: "Draft the next section".to_owned(),
                    category: "custom".to_owned(),
                    days_of_week: vec!["Tue".to_owned(), "Thu".to_owned()],
                    duration_minutes: Some(60),
                    scheduled_minute: None,
                    start_ymd: Some("2026-01-06".to_owned()),
                    completion_limit: Some(4),
                    occurrence_limit: None,
                    is_active: true,
                    created_at: "2026-01-02T08:00:00.000Z".to_owned(),
                },
            ],
            completions: vec![
                CompletionRecord {
                    task_id: "active-weekday".to_owned(),
                    plan_id: None,
                    date: "2026-01-05".to_owned(),
                },
                CompletionRecord {
                    task_id: "active-weekday".to_owned(),
                    plan_id: None,
                    date: "2026-01-12".to_owned(),
                },
                CompletionRecord {
                    task_id: "archived-weekend".to_owned(),
                    plan_id: None,
                    date: "2025-12-20".to_owned(),
                },
                CompletionRecord {
                    task_id: "active-custom".to_owned(),
                    plan_id: None,
                    date: "2026-01-06".to_owned(),
                },
            ],
            plans: vec![],
            time_entries: vec![
                TimeEntryRecord {
                    id: "entry-active-history".to_owned(),
                    task_id: "active-weekday".to_owned(),
                    plan_id: None,
                    date: "2025-12-29".to_owned(),
                    started_at: "2025-12-29T09:00:00.000Z".to_owned(),
                    ended_at: Some("2025-12-29T09:40:00.000Z".to_owned()),
                    paused_at: None,
                    active_started_at: None,
                    accumulated_millis: 0,
                    minutes: 40,
                },
                TimeEntryRecord {
                    id: "entry-active-running".to_owned(),
                    task_id: "active-weekday".to_owned(),
                    plan_id: None,
                    date: "2026-01-05".to_owned(),
                    started_at: "2026-01-05T10:00:00.000Z".to_owned(),
                    ended_at: None,
                    paused_at: None,
                    active_started_at: None,
                    accumulated_millis: 0,
                    minutes: 0,
                },
                TimeEntryRecord {
                    id: "entry-archived-history".to_owned(),
                    task_id: "archived-weekend".to_owned(),
                    plan_id: None,
                    date: "2025-12-20".to_owned(),
                    started_at: "2025-12-20T11:00:00.000Z".to_owned(),
                    ended_at: Some("2025-12-20T11:25:00.000Z".to_owned()),
                    paused_at: None,
                    active_started_at: None,
                    accumulated_millis: 0,
                    minutes: 25,
                },
                TimeEntryRecord {
                    id: "entry-custom".to_owned(),
                    task_id: "active-custom".to_owned(),
                    plan_id: None,
                    date: "2026-01-06".to_owned(),
                    started_at: "2026-01-06T14:00:00.000Z".to_owned(),
                    ended_at: Some("2026-01-06T15:10:00.000Z".to_owned()),
                    paused_at: None,
                    active_started_at: None,
                    accumulated_millis: 0,
                    minutes: 70,
                },
            ],
            task_daily_memos: vec![
                TaskDailyMemoRecord {
                    id: "active-weekday_2025-12-29".to_owned(),
                    task_id: "active-weekday".to_owned(),
                    date: "2025-12-29".to_owned(),
                    text: "Historical note".to_owned(),
                    updated_at: "2025-12-29T10:00:00.000Z".to_owned(),
                },
                TaskDailyMemoRecord {
                    id: "active-custom_2026-01-06".to_owned(),
                    task_id: "active-custom".to_owned(),
                    date: "2026-01-06".to_owned(),
                    text: "Draft is progressing".to_owned(),
                    updated_at: "2026-01-06T15:15:00.000Z".to_owned(),
                },
            ],
            reading_items: vec![],
            reading_acknowledgements: vec![],
            journal_entries: vec![],
            reminder_schedules: vec![],
            reminder_occurrences: vec![],
        }
    }

    fn normalize_loaded_order(data: &mut AppData) {
        data.tasks
            .sort_by(|left, right| right.created_at.cmp(&left.created_at));
        data.completions.sort_by(|left, right| {
            right
                .date
                .cmp(&left.date)
                .then_with(|| left.task_id.cmp(&right.task_id))
        });
        data.time_entries
            .sort_by(|left, right| right.started_at.cmp(&left.started_at));
        data.task_daily_memos
            .sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
        data.plans.sort_by(|left, right| {
            left.date
                .cmp(&right.date)
                .then_with(|| left.id.cmp(&right.id))
        });
        data.journal_entries.sort_by(|left, right| {
            right
                .date
                .cmp(&left.date)
                .then_with(|| right.created_at_millis.cmp(&left.created_at_millis))
                .then_with(|| left.id.cmp(&right.id))
        });
    }

    async fn test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        initialize_schema(&pool).await.unwrap();
        pool
    }

    #[test]
    fn upgrades_the_original_time_entry_schema_in_place() {
        tauri::async_runtime::block_on(async {
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect("sqlite::memory:")
                .await
                .unwrap();
            sqlx::query(
                "CREATE TABLE time_entries (
                    id TEXT PRIMARY KEY,
                    task_id TEXT NOT NULL,
                    date TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    ended_at TEXT,
                    minutes INTEGER NOT NULL
                )",
            )
            .execute(&pool)
            .await
            .unwrap();

            initialize_schema(&pool).await.unwrap();

            let columns: Vec<String> =
                sqlx::query_scalar("SELECT name FROM pragma_table_info('time_entries')")
                    .fetch_all(&pool)
                    .await
                    .unwrap();
            assert!(columns.iter().any(|column| column == "paused_at"));
            assert!(columns.iter().any(|column| column == "active_started_at"));
            assert!(columns.iter().any(|column| column == "accumulated_millis"));

            sqlx::query(
                "INSERT INTO time_entries
                 (id, task_id, date, started_at, ended_at, minutes)
                 VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind("legacy-entry")
            .bind("task-1")
            .bind("2026-01-05")
            .bind("2026-01-05T09:00:00.000Z")
            .bind(Option::<String>::None)
            .bind(0_i64)
            .execute(&pool)
            .await
            .unwrap();

            let loaded = load_app_data_from_pool(&pool).await.unwrap();
            let entry = &loaded.time_entries[0];
            assert_eq!(entry.id, "legacy-entry");
            assert_eq!(entry.paused_at, None);
            assert_eq!(entry.active_started_at, None);
            assert_eq!(entry.accumulated_millis, 0);
        });
    }

    #[test]
    fn backfills_plan_identity_for_an_existing_legacy_database() {
        tauri::async_runtime::block_on(async {
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect("sqlite::memory:")
                .await
                .unwrap();
            sqlx::query(
                "CREATE TABLE tasks (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL,
                    category TEXT NOT NULL,
                    days_of_week TEXT NOT NULL,
                    duration_minutes INTEGER NOT NULL,
                    start_ymd TEXT,
                    auto_archive_after INTEGER,
                    repeat_count INTEGER,
                    is_active INTEGER NOT NULL,
                    created_at TEXT NOT NULL
                )",
            )
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query(
                "CREATE TABLE completions (
                    task_id TEXT NOT NULL,
                    date TEXT NOT NULL,
                    PRIMARY KEY (task_id, date)
                )",
            )
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query(
                "CREATE TABLE time_entries (
                    id TEXT PRIMARY KEY,
                    task_id TEXT NOT NULL,
                    date TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    ended_at TEXT,
                    minutes INTEGER NOT NULL
                )",
            )
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO tasks (
                    id, title, description, category, days_of_week,
                    duration_minutes, start_ymd, auto_archive_after,
                    repeat_count, is_active, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind("legacy-task")
            .bind("Focus")
            .bind("")
            .bind("weekday")
            .bind("[\"Mon\"]")
            .bind(30_i64)
            .bind(Option::<String>::None)
            .bind(Option::<i64>::None)
            .bind(Option::<i64>::None)
            .bind(1_i64)
            .bind("2026-01-01T00:00:00.000Z")
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query("INSERT INTO completions (task_id, date) VALUES (?, ?)")
                .bind("legacy-task")
                .bind("2026-01-05")
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query(
                "INSERT INTO time_entries
                 (id, task_id, date, started_at, ended_at, minutes)
                 VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind("legacy-entry")
            .bind("legacy-task")
            .bind("2026-01-05")
            .bind("2026-01-05T09:00:00.000Z")
            .bind("2026-01-05T09:30:00.000Z")
            .bind(30_i64)
            .execute(&pool)
            .await
            .unwrap();

            initialize_schema(&pool).await.unwrap();

            let expected_id = "routine-plan:11:legacy-task:2026-01-05";
            let loaded = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(loaded.plans.len(), 1);
            assert_eq!(loaded.plans[0].id, expected_id);
            assert_eq!(loaded.plans[0].baseline_duration_minutes, Some(30));
            assert_eq!(loaded.completions[0].plan_id.as_deref(), Some(expected_id));
            assert_eq!(loaded.time_entries[0].plan_id.as_deref(), Some(expected_id));

            initialize_schema(&pool).await.unwrap();
            let plan_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM plans")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(plan_count, 1);
        });
    }

    #[test]
    fn imports_and_loads_all_desktop_records() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let data = sample_data();

            let result = import_app_data(&pool, &data).await.unwrap();
            assert!(result.imported);
            assert_eq!(load_app_data_from_pool(&pool).await.unwrap(), data);
        });
    }

    #[test]
    fn app_data_reads_pre_reading_snapshots_with_empty_reading_collections() {
        let legacy = serde_json::json!({
            "tasks": [],
            "completions": [],
            "timeEntries": [],
            "taskDailyMemos": [],
        });
        let decoded: AppData = serde_json::from_value(legacy).unwrap();
        assert!(decoded.reading_items.is_empty());
        assert!(decoded.reading_acknowledgements.is_empty());
        assert!(decoded.journal_entries.is_empty());
    }

    #[test]
    fn reading_acknowledgements_persist_idempotently_without_creating_sessions() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let item = ReadingItemRecord {
                id: "reading-one".to_owned(),
                title: Some("A steady breath".to_owned()),
                source: None,
                original_text: "Pause and take one steady breath.".to_owned(),
                translation: None,
                schedule_kind: "weekdays".to_owned(),
                days_of_week: vec!["Mon".to_owned()],
                scheduled_minutes_after_midnight: Some(540),
                position: 0,
                is_archived: false,
                created_at_millis: 100,
                updated_at_millis: 100,
            };
            save_reading_item_record(&pool, &item).await.unwrap();

            let request = |is_read, read_at_millis| ReadingAcknowledgementRequest {
                item_id: item.id.clone(),
                date: "2026-01-05".to_owned(),
                is_read,
                read_at_millis,
            };
            set_reading_acknowledgement_in_pool(&pool, &request(true, 1_000))
                .await
                .unwrap();
            set_reading_acknowledgement_in_pool(&pool, &request(true, 2_000))
                .await
                .unwrap();

            let after_repeat = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(after_repeat.reading_acknowledgements.len(), 1);
            assert_eq!(
                after_repeat.reading_acknowledgements[0].read_at_millis,
                Some(1_000)
            );
            assert!(after_repeat.time_entries.is_empty());

            set_reading_acknowledgement_in_pool(&pool, &request(false, 3_000))
                .await
                .unwrap();
            let after_unread = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(after_unread.reading_acknowledgements.len(), 1);
            assert_eq!(
                after_unread.reading_acknowledgements[0].read_at_millis,
                None
            );
            assert!(
                !frilday_core::reading_due_on_date(
                    &[reading_item_from_record(&item).unwrap()],
                    &[ReadingAcknowledgement::new(
                        ReadingItemId::new(item.id.clone()).unwrap(),
                        LocalDate::parse("2026-01-05").unwrap(),
                        None,
                    )],
                    LocalDate::parse("2026-01-05").unwrap(),
                )[0]
                .is_read
            );
            assert!(after_unread.time_entries.is_empty());

            set_reading_acknowledgement_in_pool(&pool, &request(true, 4_000))
                .await
                .unwrap();
            let after_reread = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(
                after_reread.reading_acknowledgements[0].read_at_millis,
                Some(4_000)
            );
            assert!(after_reread.time_entries.is_empty());
        });
    }

    #[test]
    fn new_reading_item_appends_after_max_position_when_an_earlier_item_is_archived() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let item = |id: &str, position, is_archived| ReadingItemRecord {
                id: id.to_owned(),
                title: None,
                source: None,
                original_text: format!("Passage {id}"),
                translation: None,
                schedule_kind: "daily".to_owned(),
                days_of_week: vec![],
                scheduled_minutes_after_midnight: None,
                position,
                is_archived,
                created_at_millis: 100,
                updated_at_millis: 100,
            };
            save_reading_item_record(&pool, &item("reading-first", 0, false))
                .await
                .unwrap();
            save_reading_item_record(&pool, &item("reading-last", 1, false))
                .await
                .unwrap();
            save_reading_item_record(&pool, &item("reading-first", 0, true))
                .await
                .unwrap();

            // The UI's active item count is one, but the remaining item is still at position 1.
            save_reading_item_record(&pool, &item("reading-new", 1, false))
                .await
                .unwrap();

            let active_positions = sqlx::query_as::<_, (String, i64)>(
                "SELECT id, position FROM reading_items WHERE is_archived = 0
                 ORDER BY position ASC, id ASC",
            )
            .fetch_all(&pool)
            .await
            .unwrap();
            assert_eq!(
                active_positions,
                vec![
                    ("reading-last".to_owned(), 1),
                    ("reading-new".to_owned(), 2)
                ]
            );
        });
    }

    #[test]
    fn journal_entries_allow_multiple_dates_and_edits_without_changing_legacy_memos() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let legacy = representative_legacy_data();
            import_app_data(&pool, &legacy).await.unwrap();
            let legacy_memos = load_app_data_from_pool(&pool)
                .await
                .unwrap()
                .task_daily_memos;
            let first = JournalEntryRecord {
                id: "journal-first".to_owned(),
                date: "2026-01-05".to_owned(),
                text: "First note".to_owned(),
                routine_id: Some("active-weekday".to_owned()),
                plan_id: Some("routine-plan:14:active-weekday:2026-01-05".to_owned()),
                session_id: Some("entry-active-running".to_owned()),
                created_at_millis: 1_000,
                updated_at_millis: 1_000,
            };
            let second = JournalEntryRecord {
                id: "journal-second".to_owned(),
                date: first.date.clone(),
                text: "A separate quick memo".to_owned(),
                routine_id: None,
                plan_id: None,
                session_id: None,
                created_at_millis: 2_000,
                updated_at_millis: 2_000,
            };
            {
                let mut transaction = pool.begin().await.unwrap();
                insert_journal_entry(&mut transaction, &first)
                    .await
                    .unwrap();
                insert_journal_entry(&mut transaction, &second)
                    .await
                    .unwrap();
                transaction.commit().await.unwrap();
            }
            let loaded = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(loaded.journal_entries.len(), 2);
            assert_eq!(loaded.task_daily_memos, legacy_memos);
            assert!(!loaded.time_entries.is_empty());

            let mut edited = first.clone();
            edited.text = "Edited reflection".to_owned();
            edited.updated_at_millis = 3_000;
            {
                let mut transaction = pool.begin().await.unwrap();
                insert_journal_entry(&mut transaction, &edited)
                    .await
                    .unwrap();
                transaction.commit().await.unwrap();
            }
            let loaded_after_edit = load_app_data_from_pool(&pool).await.unwrap();
            let edited_entry = loaded_after_edit
                .journal_entries
                .iter()
                .find(|entry| entry.id == first.id)
                .unwrap();
            assert_eq!(edited_entry.text, "Edited reflection");
            assert_eq!(edited_entry.created_at_millis, first.created_at_millis);
            assert_eq!(loaded_after_edit.task_daily_memos, legacy_memos);
            assert_eq!(loaded_after_edit.time_entries, loaded.time_entries);
        });
    }

    #[test]
    fn reminder_reconciliation_claims_once_and_recovers_an_interrupted_claim_as_missed() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let schedule = ReminderScheduleRecord {
                id: "reminder-daily-review".to_owned(),
                target_kind: "review".to_owned(),
                target_id: None,
                label: Some("Private review label".to_owned()),
                start_date: "2026-01-05".to_owned(),
                minute_of_day: 18 * 60,
                rule_kind: "daily".to_owned(),
                days_of_week: vec![],
                is_enabled: true,
                created_at_millis: 1_000,
                updated_at_millis: 1_000,
            };
            {
                let mut transaction = pool.begin().await.unwrap();
                insert_reminder_schedule(&mut transaction, &schedule, false)
                    .await
                    .unwrap();
                transaction.commit().await.unwrap();
            }
            let first =
                reconcile_today_reminders_in_pool(&pool, "2026-01-05", 1_767_622_000_000, 18 * 60)
                    .await
                    .unwrap();
            assert_eq!(first.len(), 1);
            assert!(first[0].should_notify);
            assert_eq!(first[0].occurrence.status, "claimed");

            let duplicate_check =
                reconcile_today_reminders_in_pool(&pool, "2026-01-05", 1_767_622_010_000, 18 * 60)
                    .await
                    .unwrap();
            assert!(!duplicate_check[0].should_notify);
            assert_eq!(duplicate_check[0].occurrence.status, "claimed");

            let recovered =
                reconcile_today_reminders_in_pool(&pool, "2026-01-05", 1_767_622_071_000, 18 * 60)
                    .await
                    .unwrap();
            assert_eq!(recovered[0].occurrence.status, "missed");
            assert!(!recovered[0].should_notify);
        });
    }

    #[test]
    fn reminder_snooze_and_cancellation_survive_reconciliation() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let snoozed_schedule = ReminderScheduleRecord {
                id: "reminder-snoozed".to_owned(),
                target_kind: "custom".to_owned(),
                target_id: None,
                label: Some("Private obligation".to_owned()),
                start_date: "2026-01-05".to_owned(),
                minute_of_day: 12 * 60,
                rule_kind: "daily".to_owned(),
                days_of_week: vec![],
                is_enabled: true,
                created_at_millis: 1_000,
                updated_at_millis: 1_000,
            };
            let cancelled_schedule = ReminderScheduleRecord {
                id: "reminder-cancelled".to_owned(),
                target_kind: "custom".to_owned(),
                target_id: None,
                label: Some("Another obligation".to_owned()),
                start_date: "2026-01-05".to_owned(),
                minute_of_day: 13 * 60,
                rule_kind: "once".to_owned(),
                days_of_week: vec![],
                is_enabled: true,
                created_at_millis: 1_000,
                updated_at_millis: 1_000,
            };
            {
                let mut transaction = pool.begin().await.unwrap();
                insert_reminder_schedule(&mut transaction, &snoozed_schedule, false)
                    .await
                    .unwrap();
                insert_reminder_schedule(&mut transaction, &cancelled_schedule, false)
                    .await
                    .unwrap();
                transaction.commit().await.unwrap();
            }

            let now = 1_767_600_000_000;
            let initial = reconcile_today_reminders_in_pool(&pool, "2026-01-05", now, 12 * 60)
                .await
                .unwrap();
            assert!(
                initial
                    .iter()
                    .find(|view| view.schedule.id == snoozed_schedule.id)
                    .unwrap()
                    .should_notify
            );

            complete_reminder_notification_in_pool(
                &pool,
                &ReminderOccurrenceRequest {
                    schedule_id: snoozed_schedule.id.clone(),
                    date: "2026-01-05".to_owned(),
                },
                true,
                false,
                now + 1_000,
            )
            .await
            .unwrap();
            snooze_reminder_occurrence_in_pool(
                &pool,
                ReminderSnoozeRequest {
                    schedule_id: snoozed_schedule.id.clone(),
                    date: "2026-01-05".to_owned(),
                    snoozed_until_millis: now + 300_000,
                },
            )
            .await
            .unwrap();
            let before_snooze =
                reconcile_today_reminders_in_pool(&pool, "2026-01-05", now + 240_000, 12 * 60 + 4)
                    .await
                    .unwrap();
            assert!(
                !before_snooze
                    .iter()
                    .find(|view| view.schedule.id == snoozed_schedule.id)
                    .unwrap()
                    .should_notify
            );
            let after_snooze =
                reconcile_today_reminders_in_pool(&pool, "2026-01-05", now + 300_000, 12 * 60 + 5)
                    .await
                    .unwrap();
            assert!(
                after_snooze
                    .iter()
                    .find(|view| view.schedule.id == snoozed_schedule.id)
                    .unwrap()
                    .should_notify
            );

            cancel_reminder_schedule_in_pool(
                &pool,
                &ReminderOccurrenceRequest {
                    schedule_id: cancelled_schedule.id.clone(),
                    date: "2026-01-05".to_owned(),
                },
            )
            .await
            .unwrap();
            let after_cancel =
                reconcile_today_reminders_in_pool(&pool, "2026-01-05", now + 60 * 60_000, 13 * 60)
                    .await
                    .unwrap();
            let cancelled = after_cancel
                .iter()
                .find(|view| view.schedule.id == cancelled_schedule.id)
                .unwrap();
            assert_eq!(cancelled.occurrence.status, "cancelled");
            assert!(!cancelled.should_notify);
        });
    }

    #[test]
    fn scheduled_reading_creates_a_private_local_reminder_and_persists_late_delivery() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let item = ReadingItemRecord {
                id: "reading-daily".to_owned(),
                title: Some("Morning passage".to_owned()),
                source: None,
                original_text: "Private reading text".to_owned(),
                translation: None,
                schedule_kind: "daily".to_owned(),
                days_of_week: vec![],
                scheduled_minutes_after_midnight: Some(9 * 60),
                position: 0,
                is_archived: false,
                created_at_millis: 1_000,
                updated_at_millis: 1_000,
            };
            save_reading_item_record(&pool, &item).await.unwrap();

            let due = reconcile_today_reminders_in_pool(
                &pool,
                "2026-01-05",
                1_767_589_440_000,
                9 * 60 + 4,
            )
            .await
            .unwrap();
            assert_eq!(due.len(), 1);
            assert!(due[0].should_notify);
            assert!(due[0].delayed);
            assert_eq!(due[0].schedule.target_kind, "reading");
            assert!(due[0].schedule.label.is_none());

            complete_reminder_notification_in_pool(
                &pool,
                &ReminderOccurrenceRequest {
                    schedule_id: due[0].schedule.id.clone(),
                    date: "2026-01-05".to_owned(),
                },
                true,
                true,
                1_767_589_441_000,
            )
            .await
            .unwrap();
            let listed =
                list_reminders_for_date_in_pool(&pool, "2026-01-05", 1_767_589_442_000, 9 * 60 + 4)
                    .await
                    .unwrap();
            assert_eq!(listed[0].occurrence.status, "delayed");
        });
    }

    #[test]
    fn a_reminder_turned_back_on_before_its_time_fires_again() {
        tauri::async_runtime::block_on(async {
            const TODAY: &str = "2026-01-05";
            let pool = test_pool().await;
            let mut schedule = ReminderScheduleRecord {
                id: "plan-reminder:one-off:1".to_owned(),
                target_kind: "plan".to_owned(),
                target_id: Some("one-off:1".to_owned()),
                label: None,
                start_date: TODAY.to_owned(),
                minute_of_day: 14 * 60,
                rule_kind: "once".to_owned(),
                days_of_week: vec![],
                is_enabled: true,
                created_at_millis: 1_000,
                updated_at_millis: 1_000,
            };
            let request = ReminderOccurrenceRequest {
                schedule_id: schedule.id.clone(),
                date: TODAY.to_owned(),
            };
            let status_at = |minute: u16| {
                let pool = pool.clone();
                async move {
                    let views = reconcile_today_reminders_in_pool(
                        &pool,
                        TODAY,
                        i64::from(minute) * 60_000,
                        minute,
                    )
                    .await
                    .unwrap();
                    (views[0].occurrence.status.clone(), views[0].should_notify)
                }
            };

            save_reminder_schedule_in_pool(&pool, &schedule, TODAY, 9 * 60)
                .await
                .unwrap();
            assert_eq!(status_at(9 * 60).await, ("scheduled".to_owned(), false));
            cancel_reminder_schedule_in_pool(&pool, &request)
                .await
                .unwrap();
            save_reminder_schedule_in_pool(&pool, &schedule, TODAY, 10 * 60)
                .await
                .unwrap();
            assert_eq!(status_at(14 * 60).await, ("claimed".to_owned(), true));
            complete_reminder_notification_in_pool(&pool, &request, true, false, 1)
                .await
                .unwrap();

            // Saving again after its time keeps the delivery on record.
            save_reminder_schedule_in_pool(&pool, &schedule, TODAY, 14 * 60 + 1)
                .await
                .unwrap();
            assert_eq!(
                status_at(14 * 60 + 1).await,
                ("delivered".to_owned(), false)
            );
            // Moving it to a later time today makes it due again.
            schedule.minute_of_day = 16 * 60;
            save_reminder_schedule_in_pool(&pool, &schedule, TODAY, 14 * 60 + 2)
                .await
                .unwrap();
            assert_eq!(status_at(16 * 60).await, ("claimed".to_owned(), true));
        });
    }

    #[test]
    fn cancelling_a_generated_reading_reminder_persists_an_disabled_override() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let item = ReadingItemRecord {
                id: "reading-cancelled".to_owned(),
                title: None,
                source: None,
                original_text: "A scheduled passage".to_owned(),
                translation: None,
                schedule_kind: "daily".to_owned(),
                days_of_week: vec![],
                scheduled_minutes_after_midnight: Some(9 * 60),
                position: 0,
                is_archived: false,
                created_at_millis: 1_000,
                updated_at_millis: 1_000,
            };
            save_reading_item_record(&pool, &item).await.unwrap();
            let generated = reminder_schedules_for_date(&pool, "2026-01-05")
                .await
                .unwrap()
                .into_iter()
                .find(|schedule| schedule.target_id.as_deref() == Some(item.id.as_str()))
                .unwrap();

            cancel_reminder_schedule_in_pool(
                &pool,
                &ReminderOccurrenceRequest {
                    schedule_id: generated.id.clone(),
                    date: "2026-01-05".to_owned(),
                },
            )
            .await
            .unwrap();

            let stored_enabled = sqlx::query_scalar::<_, i64>(
                "SELECT is_enabled FROM reminder_schedules WHERE id = ?",
            )
            .bind(&generated.id)
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(stored_enabled, 0);
            let next_day = reminder_schedules_for_date(&pool, "2026-01-06")
                .await
                .unwrap();
            assert!(!next_day
                .iter()
                .any(|schedule| { schedule.id == generated.id && schedule.is_enabled }));
        });
    }

    #[test]
    fn timer_target_notification_is_claimed_once_across_restart_checks() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            assert!(
                claim_timer_target_notification_in_pool(&pool, "session-1", 1_000)
                    .await
                    .unwrap()
            );
            assert!(
                !claim_timer_target_notification_in_pool(&pool, "session-1", 2_000)
                    .await
                    .unwrap()
            );
            assert!(
                claim_timer_target_notification_in_pool(&pool, "session-2", 2_000)
                    .await
                    .unwrap()
            );
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM timer_target_notifications")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(count, 2);
        });
    }

    #[test]
    fn denied_notification_permission_is_recorded_without_repeated_alert_attempts() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let schedule = ReminderScheduleRecord {
                id: "reminder-permission".to_owned(),
                target_kind: "custom".to_owned(),
                target_id: None,
                label: Some("Private obligation".to_owned()),
                start_date: "2026-01-05".to_owned(),
                minute_of_day: 12 * 60,
                rule_kind: "once".to_owned(),
                days_of_week: vec![],
                is_enabled: true,
                created_at_millis: 1_000,
                updated_at_millis: 1_000,
            };
            {
                let mut transaction = pool.begin().await.unwrap();
                insert_reminder_schedule(&mut transaction, &schedule, false)
                    .await
                    .unwrap();
                transaction.commit().await.unwrap();
            }
            let claimed =
                reconcile_today_reminders_in_pool(&pool, "2026-01-05", 1_767_600_000_000, 12 * 60)
                    .await
                    .unwrap();
            assert!(claimed[0].should_notify);
            complete_reminder_notification_in_pool(
                &pool,
                &ReminderOccurrenceRequest {
                    schedule_id: schedule.id.clone(),
                    date: "2026-01-05".to_owned(),
                },
                false,
                false,
                1_767_600_001_000,
            )
            .await
            .unwrap();
            let reloaded =
                reconcile_today_reminders_in_pool(&pool, "2026-01-05", 1_767_600_005_000, 12 * 60)
                    .await
                    .unwrap();
            assert_eq!(reloaded[0].occurrence.status, "permissionDenied");
            assert!(!reloaded[0].should_notify);
        });
    }

    #[test]
    fn persists_provider_neutral_external_plan_source_identity() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let plan = PlanRecord {
                id: "external-plan:calendar-provider-event-1".to_owned(),
                routine_id: None,
                title: Some("Rust study".to_owned()),
                date: "2026-01-05".to_owned(),
                baseline_duration_minutes: Some(45),
                duration_override_minutes: None,
                scheduled_minute: None,
                status: "planned".to_owned(),
                moved_to_ymd: None,
                source: PlanSourceRecord {
                    kind: "externalCalendar".to_owned(),
                    provider_id: Some("calendar-provider".to_owned()),
                    calendar_id: Some("calendar-1".to_owned()),
                    event_id: Some("event-1".to_owned()),
                    occurrence_id: Some("occurrence-1".to_owned()),
                    availability: "unavailable".to_owned(),
                },
            };
            let mut transaction = pool.begin().await.unwrap();
            insert_plan(&mut transaction, &plan).await.unwrap();
            transaction.commit().await.unwrap();

            let loaded = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(loaded.plans, vec![plan]);
        });
    }

    #[test]
    fn one_off_plan_and_times_round_trip_and_survive_repeated_initialization() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let mut data = sample_data();
            data.tasks[0].scheduled_minute = Some(19 * 60);
            let plan = PlanRecord {
                id: "one-off:1".to_owned(),
                routine_id: None,
                title: Some("Check work schedule".to_owned()),
                date: "2026-12-24".to_owned(),
                baseline_duration_minutes: Some(20),
                duration_override_minutes: None,
                scheduled_minute: Some(9 * 60),
                status: "planned".to_owned(),
                moved_to_ymd: None,
                source: PlanSourceRecord::default(),
            };
            let mut transaction = pool.begin().await.unwrap();
            insert_task(&mut transaction, &data.tasks[0]).await.unwrap();
            insert_plan(&mut transaction, &plan).await.unwrap();
            transaction.commit().await.unwrap();

            initialize_schema(&pool).await.unwrap();
            let loaded = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(loaded.tasks[0].scheduled_minute, Some(19 * 60));
            assert_eq!(loaded.plans, vec![plan]);
        });
    }

    #[test]
    fn adds_time_columns_to_an_existing_database_without_changing_rows() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let data = sample_data();
            let mut transaction = pool.begin().await.unwrap();
            insert_task(&mut transaction, &data.tasks[0]).await.unwrap();
            insert_plan(&mut transaction, &data.plans[0]).await.unwrap();
            transaction.commit().await.unwrap();
            // Recreate the shape shipped before time-of-day support.
            for statement in [
                "ALTER TABLE tasks DROP COLUMN scheduled_minute",
                "ALTER TABLE plans DROP COLUMN scheduled_minute",
            ] {
                sqlx::query(statement).execute(&pool).await.unwrap();
            }

            initialize_schema(&pool).await.unwrap();
            let loaded = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(loaded.tasks, vec![data.tasks[0].clone()]);
            assert_eq!(loaded.plans, vec![data.plans[0].clone()]);
        });
    }

    #[test]
    fn updating_routine_defaults_does_not_touch_historical_records() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let data = sample_data();
            import_app_data(&pool, &data).await.unwrap();

            let mut updated_task = data.tasks[0].clone();
            updated_task.title = "Updated routine".to_owned();
            updated_task.duration_minutes = Some(60);
            updated_task.category = "daily".to_owned();
            updated_task.days_of_week = vec!["Mon".to_owned()];
            updated_task.is_active = false;

            let mut transaction = pool.begin().await.unwrap();
            insert_task(&mut transaction, &updated_task).await.unwrap();
            transaction.commit().await.unwrap();

            let loaded = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(loaded.tasks[0], updated_task);
            assert_eq!(loaded.completions, data.completions);
            assert_eq!(loaded.time_entries, data.time_entries);
            assert_eq!(loaded.task_daily_memos, data.task_daily_memos);
        });
    }

    #[test]
    fn imports_representative_legacy_history_without_resetting_the_database() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let data = representative_legacy_data();

            import_app_data(&pool, &data).await.unwrap();

            let mut loaded = load_app_data_from_pool(&pool).await.unwrap();
            let mut expected = data.clone();
            for (routine_id, date, duration) in [
                ("active-weekday", "2025-12-29", 45),
                ("active-weekday", "2026-01-05", 45),
                ("active-weekday", "2026-01-12", 45),
                ("archived-weekend", "2025-12-20", 20),
                ("active-custom", "2026-01-06", 60),
            ] {
                let plan_id = format!("routine-plan:{}:{}:{}", routine_id.len(), routine_id, date);
                expected.plans.push(PlanRecord {
                    id: plan_id.clone(),
                    routine_id: Some(routine_id.to_owned()),
                    title: None,
                    date: date.to_owned(),
                    baseline_duration_minutes: Some(duration),
                    duration_override_minutes: None,
                    scheduled_minute: None,
                    status: "planned".to_owned(),
                    moved_to_ymd: None,
                    source: PlanSourceRecord::default(),
                });
                for entry in &mut expected.time_entries {
                    if entry.task_id == routine_id && entry.date == date {
                        entry.plan_id = Some(plan_id.clone());
                    }
                }
                for completion in &mut expected.completions {
                    if completion.task_id == routine_id && completion.date == date {
                        completion.plan_id = Some(plan_id.clone());
                    }
                }
            }
            normalize_loaded_order(&mut loaded);
            normalize_loaded_order(&mut expected);
            assert_eq!(loaded, expected);
            assert_eq!(migration_marker(&pool).await.unwrap().as_deref(), Some("1"));

            let second = import_app_data(&pool, &data).await.unwrap();
            assert!(!second.imported);
            assert!(!second.skipped_existing_data);
            let mut reloaded = load_app_data_from_pool(&pool).await.unwrap();
            normalize_loaded_order(&mut reloaded);
            assert_eq!(reloaded, expected);
        });
    }

    #[test]
    fn migration_is_idempotent_and_does_not_duplicate_records() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let data = sample_data();

            import_app_data(&pool, &data).await.unwrap();
            let second = import_app_data(&pool, &data).await.unwrap();
            assert!(!second.imported);

            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tasks")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(count, 1);
        });
    }

    #[test]
    fn existing_database_wins_over_legacy_import() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            let existing = TaskRecord {
                id: "existing".to_owned(),
                title: "Existing".to_owned(),
                description: "".to_owned(),
                category: "daily".to_owned(),
                days_of_week: vec!["Mon".to_owned()],
                duration_minutes: Some(10),
                scheduled_minute: None,
                start_ymd: None,
                completion_limit: None,
                occurrence_limit: None,
                is_active: true,
                created_at: "2026-01-01T00:00:00.000Z".to_owned(),
            };
            let mut transaction = pool.begin().await.unwrap();
            insert_task(&mut transaction, &existing).await.unwrap();
            transaction.commit().await.unwrap();

            let result = import_app_data(&pool, &sample_data()).await.unwrap();
            assert!(result.skipped_existing_data);
            let loaded = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(loaded.tasks.len(), 2);
            assert!(loaded.tasks.iter().any(|task| task.id == "existing"));
            assert!(loaded.tasks.iter().any(|task| task.id == "task-1"));
        });
    }

    #[test]
    fn failed_import_rolls_back_without_marking_migration_complete() {
        tauri::async_runtime::block_on(async {
            let pool = test_pool().await;
            sqlx::query("DROP TABLE task_daily_memos")
                .execute(&pool)
                .await
                .unwrap();

            assert!(import_app_data(&pool, &sample_data()).await.is_err());
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tasks")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(count, 0);
            assert_eq!(migration_marker(&pool).await.unwrap(), None);
        });
    }

    #[test]
    fn migrates_legacy_not_null_duration_columns_and_persists_open_ended_records() {
        tauri::async_runtime::block_on(async {
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect("sqlite::memory:")
                .await
                .unwrap();
            // Simulate a pre-migration database with NOT NULL duration columns.
            sqlx::query(
                "CREATE TABLE tasks (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL,
                    category TEXT NOT NULL,
                    days_of_week TEXT NOT NULL,
                    duration_minutes INTEGER NOT NULL,
                    scheduled_minute INTEGER,
                    start_ymd TEXT,
                    auto_archive_after INTEGER,
                    repeat_count INTEGER,
                    is_active INTEGER NOT NULL,
                    created_at TEXT NOT NULL
                )",
            )
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query(
                "CREATE TABLE plans (
                    id TEXT PRIMARY KEY,
                    routine_id TEXT,
                    title TEXT,
                    date TEXT NOT NULL,
                    baseline_duration_minutes INTEGER NOT NULL,
                    duration_override_minutes INTEGER,
                    scheduled_minute INTEGER,
                    status TEXT NOT NULL,
                    moved_to_ymd TEXT,
                    source_kind TEXT NOT NULL DEFAULT 'local',
                    source_provider_id TEXT,
                    source_calendar_id TEXT,
                    source_event_id TEXT,
                    source_occurrence_id TEXT,
                    source_availability TEXT NOT NULL DEFAULT 'present',
                    UNIQUE (routine_id, date)
                )",
            )
            .execute(&pool)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO tasks (
                    id, title, description, category, days_of_week, duration_minutes,
                    is_active, created_at
                 ) VALUES ('legacy-1', 'Existing Routine', '', 'daily', '[\"Mon\"]', 30, 1, '2026-01-01T00:00:00.000Z')",
            )
            .execute(&pool)
            .await
            .unwrap();

            initialize_schema(&pool).await.unwrap();

            let open_routine = TaskRecord {
                id: "open-routine".to_owned(),
                title: "Open Reading".to_owned(),
                description: String::new(),
                category: "daily".to_owned(),
                days_of_week: vec!["Mon".to_owned(), "Tue".to_owned()],
                duration_minutes: None,
                scheduled_minute: None,
                start_ymd: None,
                completion_limit: None,
                occurrence_limit: None,
                is_active: true,
                created_at: "2026-01-02T00:00:00.000Z".to_owned(),
            };
            let open_plan = PlanRecord {
                id: "one-off:open-1".to_owned(),
                routine_id: None,
                title: Some("Free Gaming".to_owned()),
                date: "2026-01-05".to_owned(),
                baseline_duration_minutes: None,
                duration_override_minutes: None,
                scheduled_minute: None,
                status: "planned".to_owned(),
                moved_to_ymd: None,
                source: PlanSourceRecord::default(),
            };

            let mut tx = pool.begin().await.unwrap();
            insert_task(&mut tx, &open_routine).await.unwrap();
            insert_plan(&mut tx, &open_plan).await.unwrap();
            tx.commit().await.unwrap();

            let loaded = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(loaded.tasks.len(), 2);
            let legacy = loaded.tasks.iter().find(|t| t.id == "legacy-1").unwrap();
            assert_eq!(legacy.duration_minutes, Some(30));
            let open = loaded
                .tasks
                .iter()
                .find(|t| t.id == "open-routine")
                .unwrap();
            assert_eq!(open.duration_minutes, None);
            assert_eq!(loaded.plans.len(), 1);
            assert_eq!(loaded.plans[0].baseline_duration_minutes, None);
        });
    }
}
