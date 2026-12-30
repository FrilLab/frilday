//! Desktop adapter for the readable backup format in `frilday-contract`.

use std::{
    collections::BTreeMap,
    io::Write,
    path::{Path, PathBuf},
};

use frilday_contract::backup::{self, Backup, BackupSummary, EXPORTED_SETTING_KEYS};
use serde::Serialize;
use serde_json::Value;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    SqliteConnection, SqlitePool,
};
use tauri::{AppHandle, Manager, State};

use crate::{
    desktop_shell, external_calendar,
    persistence::{load_app_data_from_connection, replace_app_data, AppData},
    session_authority::SessionAuthorityState,
    system_open,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupExportOutput {
    path: String,
    summary: BackupSummary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRestoreOutput {
    safety_copy_path: String,
    summary: BackupSummary,
}

#[tauri::command]
pub async fn export_readable_backup(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    file_name: String,
    now_millis: i64,
) -> Result<BackupExportOutput, String> {
    let pool = database.inner().clone();
    let contents = {
        let _guard = authority.lock().await;
        backup_contents(&pool, now_millis).await?
    };
    let directory = app
        .path()
        .download_dir()
        .map_err(|error| format!("Failed to find the Downloads folder: {error}"))?;
    let path = write_new_file(&directory, &file_name, &contents)?;
    // Showing the file is a convenience; the export already succeeded.
    let _ = system_open::reveal(&path);
    Ok(BackupExportOutput {
        path: path.display().to_string(),
        summary: backup::summarize(&backup::parse(&contents)?),
    })
}

#[tauri::command]
pub fn preview_readable_backup(contents: String) -> Result<BackupSummary, String> {
    Ok(backup::summarize(&backup::parse(&contents)?))
}

#[tauri::command]
pub async fn restore_readable_backup(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    contents: String,
    now_millis: i64,
) -> Result<BackupRestoreOutput, String> {
    let backup = backup::parse(&contents)?;
    let pool = database.inner().clone();
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Failed to find the FrilDay data folder: {error}"))?;
    let safety_copy = directory.join(format!("daily_check.before-restore-{now_millis}.db"));
    {
        // Timer commands share this lock, so none can start mid-restore.
        let _guard = authority.lock().await;
        restore(&pool, &backup, &safety_copy).await?;
    }
    desktop_shell::sync_session_snapshot_from_db(&app, &pool).await;
    Ok(BackupRestoreOutput {
        safety_copy_path: safety_copy.display().to_string(),
        summary: backup::summarize(&backup),
    })
}

// Compare all records the restore may replace, including portable settings.
// Preserve the raw setting values for comparison even if a value is damaged.
type StoredDay = (AppData, BTreeMap<String, String>);

async fn read_day(connection: &mut SqliteConnection) -> Result<StoredDay, String> {
    let data = load_app_data_from_connection(connection).await?;
    let mut settings = BTreeMap::new();
    for key in EXPORTED_SETTING_KEYS {
        let encoded: Option<String> =
            sqlx::query_scalar("SELECT value FROM settings_kv WHERE key = ?")
                .bind(key)
                .fetch_optional(&mut *connection)
                .await
                .map_err(|e| e.to_string())?;
        if let Some(value) = encoded {
            settings.insert(key.to_owned(), value);
        }
    }
    Ok((data, settings))
}

async fn stored_day(pool: &SqlitePool) -> Result<StoredDay, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let day = read_day(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(day)
}

async fn backup_contents(pool: &SqlitePool, now_millis: i64) -> Result<String, String> {
    let (data, encoded) = stored_day(pool).await?;
    let settings = encoded
        .into_iter()
        .map(|(key, value)| serde_json::from_str::<Value>(&value).map(|v| (key, v)))
        .collect::<Result<_, _>>()
        .map_err(|error| error.to_string())?;
    backup::export(data, settings, now_millis)
}

// The caller holds the session lock through installation. A readable file lets
// the owner use the existing restore flow even after a schema change.
pub(crate) async fn before_update(
    pool: &SqlitePool,
    directory: &Path,
    now: i64,
) -> Result<PathBuf, &'static str> {
    let contents = backup_contents(pool, now).await.map_err(|_| "backup")?;
    let saved = backup::parse(&contents).map_err(|_| "backup")?;
    if backup::has_unfinished_session(&saved.data) {
        return Err("active");
    }
    let name = format!("frilday-before-update-{now}.json");
    let file = write_new_file(directory, &name, &contents).map_err(|_| "backup")?;
    if std::fs::read(&file).map_err(|_| "backup")? != contents.as_bytes() {
        return Err("backup");
    }
    Ok(file)
}

async fn restore(pool: &SqlitePool, backup: &Backup, safety_copy: &Path) -> Result<(), String> {
    let current = stored_day(pool).await?;
    if backup::has_unfinished_session(&current.0) {
        return Err("Finish the current timer before restoring a backup".to_owned());
    }
    {
        let mut connection = pool.acquire().await.map_err(|e| e.to_string())?;
        crate::migration::snapshot(&mut connection, safety_copy)
            .await
            .map_err(|error| {
                format!("Failed to make a safety copy; nothing was changed: {error}")
            })?;
    }
    // SQLite can report success without writing a file, so read the copy back.
    if read_copy(safety_copy).await? != current {
        return Err("The safety copy is incomplete; nothing was changed".to_owned());
    }

    // Reserve the writer before the final comparison. Upgrading a deferred
    // read transaction races background writes and may fail with SQLITE_BUSY.
    let mut transaction = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| format!("Failed to begin restore: {error}"))?;
    // If another window wrote after the snapshot, do not erase its work.
    if read_day(&mut transaction).await? != current {
        return Err("Data changed during restore. Try again.".to_owned());
    }
    replace_app_data(&mut transaction, &backup.data).await?;
    for key in EXPORTED_SETTING_KEYS {
        if !backup.settings.contains_key(key) {
            sqlx::query("DELETE FROM settings_kv WHERE key = ?")
                .bind(key)
                .execute(&mut *transaction)
                .await
                .map_err(|error| format!("Failed to restore default setting: {error}"))?;
        }
    }
    for (key, value) in &backup.settings {
        sqlx::query(
            "INSERT INTO settings_kv (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(key)
        .bind(value.to_string())
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to restore settings: {error}"))?;
    }
    external_calendar::forget_sync_positions(&mut transaction).await?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit restore: {error}"))
}

async fn read_copy(path: &Path) -> Result<StoredDay, String> {
    let copy = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(SqliteConnectOptions::new().filename(path).read_only(true))
        .await
        .map_err(|error| format!("Failed to open the safety copy; nothing was changed: {error}"))?;
    let data = stored_day(&copy).await;
    copy.close().await;
    data
}

fn write_new_file(directory: &Path, file_name: &str, contents: &str) -> Result<PathBuf, String> {
    let is_plain_name = Path::new(file_name)
        .file_name()
        .and_then(|name| name.to_str())
        == Some(file_name)
        && file_name.ends_with(".json");
    if !is_plain_name {
        return Err("The backup file name is invalid".to_owned());
    }
    let path = directory.join(file_name);
    // Publish only a fully written private file. A failed open or a collision
    // must never remove a file we did not create.
    let failed = |error| format!("Failed to write the backup file: {error}");
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(failed)?;
    file.write_all(contents.as_bytes()).map_err(failed)?;
    file.as_file().sync_all().map_err(failed)?;
    file.persist_noclobber(&path)
        .map_err(|error| failed(error.error))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::{
        get_setting_value, initialize_schema, load_app_data_from_pool, set_setting_value,
        TimeEntryRecord,
    };

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let nonce = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "frilday-backup-{name}-{}-{nonce}",
                std::process::id()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    async fn pool(directory: &TempDir, name: &str) -> SqlitePool {
        let options = SqliteConnectOptions::new()
            .filename(directory.0.join(name))
            .create_if_missing(true);
        let pool = SqlitePoolOptions::new()
            .connect_with(options)
            .await
            .unwrap();
        initialize_schema(&pool).await.unwrap();
        pool
    }

    fn data(title: &str) -> AppData {
        serde_json::from_value(serde_json::json!({
            "tasks": [{
                "id": "routine-1", "title": title, "description": "", "category": "custom",
                "daysOfWeek": ["Thu"], "durationMinutes": 60, "scheduledMinute": 1140,
                "startYmd": null, "completionLimit": null, "occurrenceLimit": null,
                "isActive": true, "createdAt": "2026-12-01T00:00:00.000Z"
            }],
            "plans": [{
                "id": "one-off:1", "routineId": null, "title": "Check schedule",
                "date": "2026-12-24", "baselineDurationMinutes": 20,
                "durationOverrideMinutes": null, "scheduledMinute": 540,
                "status": "planned", "movedToYmd": null
            }],
            "completions": [{ "taskId": "one-off:1", "planId": "one-off:1", "date": "2026-12-24" }],
            "timeEntries": [{
                "id": "session-1", "taskId": "one-off:1", "planId": "one-off:1",
                "date": "2026-12-24", "startedAt": "2026-12-24T00:00:00.000Z",
                "endedAt": "2026-12-24T00:20:00.000Z", "accumulatedMillis": 1200000, "minutes": 20
            }],
            "taskDailyMemos": [{
                "id": "memo-1", "taskId": "routine-1", "date": "2026-12-24",
                "text": "note", "updatedAt": "2026-12-24T00:00:00.000Z"
            }],
            "readingItems": [{
                "id": "reading-1", "title": null, "source": null, "originalText": "Hello",
                "translation": null, "scheduleKind": "daily", "daysOfWeek": [],
                "scheduledMinutesAfterMidnight": null, "position": 0, "isArchived": false,
                "createdAtMillis": 0, "updatedAtMillis": 0
            }],
            "readingAcknowledgements": [
                { "itemId": "reading-1", "date": "2026-12-24", "readAtMillis": 1 }
            ],
            "journalEntries": [{
                "id": "journal-1", "date": "2026-12-24", "text": "entry", "routineId": null,
                "planId": null, "sessionId": null, "createdAtMillis": 0, "updatedAtMillis": 0
            }],
            "reminderSchedules": [{
                "id": "plan-reminder:one-off:1", "targetKind": "plan", "targetId": "one-off:1",
                "label": null, "startDate": "2026-12-24", "minuteOfDay": 540, "ruleKind": "once",
                "daysOfWeek": [], "isEnabled": true, "createdAtMillis": 0, "updatedAtMillis": 0
            }],
            "reminderOccurrences": [{
                "scheduleId": "plan-reminder:one-off:1", "date": "2026-12-24",
                "status": "delivered", "snoozedUntilMillis": null, "deliveredAtMillis": 1,
                "updatedAtMillis": 1
            }]
        }))
        .unwrap()
    }

    async fn seed(pool: &SqlitePool, data: &AppData) {
        let mut transaction = pool.begin().await.unwrap();
        replace_app_data(&mut transaction, data).await.unwrap();
        transaction.commit().await.unwrap();
    }

    #[test]
    fn restore_replaces_everything_and_keeps_a_safety_copy() {
        tauri::async_runtime::block_on(async {
            let directory = TempDir::new("replace");
            let source = pool(&directory, "source.db").await;
            seed(&source, &data("Exported")).await;
            set_setting_value(&source, "locale", &Value::from("ko"))
                .await
                .unwrap();
            let contents = backup_contents(&source, 7).await.unwrap();

            let target = pool(&directory, "target.db").await;
            set_setting_value(&target, backup::DAILY_CAPACITY_KEY, &Value::from(365))
                .await
                .unwrap();
            let mut previous = data("Previous");
            previous.tasks[0].id = "routine-old".to_owned();
            seed(&target, &previous).await;
            const PROVIDERS: [&str; 4] =
                ["googleCalendar", "microsoftCalendar", "caldav", "future"];
            for provider in PROVIDERS {
                set_setting_value(
                    &target,
                    &format!("integration.{provider}.config.v1"),
                    &serde_json::json!({
                        "selectedCalendarIds": ["primary"],
                        "syncStates": { "primary": { "nextSyncToken": "token" } }
                    }),
                )
                .await
                .unwrap();
            }
            let safety = directory.0.join("safety.db");
            restore(&target, &backup::parse(&contents).unwrap(), &safety)
                .await
                .unwrap();

            assert_eq!(
                load_app_data_from_pool(&target).await.unwrap(),
                data("Exported")
            );
            assert_eq!(
                get_setting_value(&target, "locale").await.unwrap(),
                Some(Value::from("ko"))
            );
            for provider in PROVIDERS {
                let key = format!("integration.{provider}.config.v1");
                let calendar = get_setting_value(&target, &key).await.unwrap().unwrap();
                assert_eq!(calendar["selectedCalendarIds"][0], "primary");
                assert!(calendar.get("syncStates").is_none(), "{provider}");
            }

            let (old_data, old_settings) = read_copy(&safety).await.unwrap();
            assert_eq!(old_data, previous);
            assert_eq!(old_settings[backup::DAILY_CAPACITY_KEY], "365");
            assert_eq!(
                get_setting_value(&target, backup::DAILY_CAPACITY_KEY)
                    .await
                    .unwrap(),
                None
            );

            // The restored database exports the same records again.
            let again = backup_contents(&target, 7).await.unwrap();
            assert_eq!(again, contents);
        });
    }

    #[test]
    fn a_file_from_the_iphone_client_restores_and_exports_back_unchanged() {
        const FROM_IPHONE: [&str; 2] = [
            include_str!(
                "../../../../crates/frilday-contract/tests/fixtures/readable-backup-v1.json"
            ),
            include_str!(
                "../../../../crates/frilday-contract/tests/fixtures/readable-backup-v1-open-ended.json"
            ),
        ];
        tauri::async_runtime::block_on(async {
            for (index, contents) in FROM_IPHONE.into_iter().enumerate() {
                let directory = TempDir::new(&format!("iphone-{index}"));
                let target = pool(&directory, "target.db").await;
                let backup = backup::parse(contents).unwrap();
                restore(&target, &backup, &directory.0.join("safety.db"))
                    .await
                    .unwrap();
                // Restart: the schema step must not alter restored records.
                initialize_schema(&target).await.unwrap();
                let exported = backup_contents(&target, backup.exported_at_millis)
                    .await
                    .unwrap();
                assert_eq!(exported, contents);
            }
        });
    }

    #[test]
    fn a_failed_restore_changes_nothing() {
        tauri::async_runtime::block_on(async {
            let directory = TempDir::new("rollback");
            let source = pool(&directory, "source.db").await;
            seed(&source, &data("Exported")).await;
            let backup = backup::parse(&backup_contents(&source, 0).await.unwrap()).unwrap();

            let target = pool(&directory, "target.db").await;
            seed(&target, &data("Previous")).await;
            // Fail on the last collection written, after everything was deleted.
            sqlx::query(
                "CREATE TRIGGER fail_restore BEFORE INSERT ON reminder_occurrences
                 BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
            )
            .execute(&target)
            .await
            .unwrap();
            let error = restore(&target, &backup, &directory.0.join("safety.db"))
                .await
                .unwrap_err();
            assert!(error.contains("interrupted"), "{error}");
            assert_eq!(
                load_app_data_from_pool(&target).await.unwrap(),
                data("Previous")
            );
        });
    }

    #[test]
    fn an_unfinished_local_session_blocks_restore() {
        tauri::async_runtime::block_on(async {
            let directory = TempDir::new("active");
            let source = pool(&directory, "source.db").await;
            seed(&source, &data("Exported")).await;
            let backup = backup::parse(&backup_contents(&source, 0).await.unwrap()).unwrap();

            let mut active = data("Active");
            active.time_entries.push(TimeEntryRecord {
                id: "session-active".to_owned(),
                ended_at: None,
                paused_at: Some("2026-12-24T00:10:00.000Z".to_owned()),
                ..active.time_entries[0].clone()
            });
            let target = pool(&directory, "target.db").await;
            seed(&target, &active).await;
            let safety = directory.0.join("safety.db");
            assert!(restore(&target, &backup, &safety).await.is_err());
            assert!(!safety.exists());
            assert_eq!(before_update(&target, &directory.0, 1).await, Err("active"));
            assert!(!directory.0.join("frilday-before-update-1.json").exists());
            assert_eq!(
                load_app_data_from_pool(&target).await.unwrap().tasks[0].title,
                "Active"
            );
        });
    }

    #[test]
    fn update_requires_a_new_restorable_copy() {
        tauri::async_runtime::block_on(async {
            let directory = TempDir::new("update");
            let source = pool(&directory, "source.db").await;
            seed(&source, &data("Previous")).await;
            let file = before_update(&source, &directory.0, 7).await.unwrap();
            assert_eq!(before_update(&source, &directory.0, 7).await, Err("backup"));
            let contents = std::fs::read_to_string(file).unwrap();
            assert_eq!(backup::parse(&contents).unwrap().data, data("Previous"));
        });
    }

    #[test]
    fn export_never_overwrites_or_leaves_the_chosen_folder() {
        let directory = TempDir::new("file");
        write_new_file(&directory.0, "backup.json", "{}").unwrap();
        assert!(write_new_file(&directory.0, "backup.json", "x").is_err());
        assert_eq!(
            std::fs::read_to_string(directory.0.join("backup.json")).unwrap(),
            "{}"
        );
        for name in ["../backup.json", "/tmp/backup.json", "backup.txt", ""] {
            assert!(write_new_file(&directory.0, name, "x").is_err(), "{name}");
        }
    }
}
