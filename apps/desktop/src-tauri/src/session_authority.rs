use std::time::{SystemTime, UNIX_EPOCH};

pub use frilday_contract::sessions::{
    build_session_snapshot, parse_iso_millis, DesktopSessionControlRequest,
    DesktopSessionMutationOutput, DesktopSessionSnapshot, DesktopShortenSessionRequest,
    DesktopStartSessionRequest,
};
use frilday_contract::sessions::{control, shorten, start, SessionAction};
use sqlx::SqlitePool;
use tauri::{AppHandle, State};
use time::{macros::format_description, OffsetDateTime};

use crate::{
    desktop_shell,
    persistence::{initialize_schema, load_app_data_from_pool, save_time_entry_records},
};

/// Serializes all persisted Session mutations across Main Window, Mini Timer,
/// and System Tray so rapid or concurrent actions can never observe stale
/// SQLite rows or create duplicate active Sessions.
pub struct SessionAuthorityState {
    mutation_lock: tauri::async_runtime::Mutex<()>,
}

impl Default for SessionAuthorityState {
    fn default() -> Self {
        Self {
            mutation_lock: tauri::async_runtime::Mutex::new(()),
        }
    }
}

impl SessionAuthorityState {
    pub async fn lock(&self) -> impl Drop + '_ {
        self.mutation_lock.lock().await
    }
}

pub fn now_utc_millis_and_iso() -> (i64, String) {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0);
    let iso = OffsetDateTime::from_unix_timestamp_nanos(i128::from(millis) * 1_000_000)
        .ok()
        .and_then(|dt| {
            dt.format(&format_description!(
                "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
            ))
            .ok()
        })
        .unwrap_or_else(|| "1970-01-01T00:00:00.000Z".to_owned());
    (millis, iso)
}

pub async fn get_session_snapshot_from_pool(
    pool: &SqlitePool,
    now_millis: i64,
) -> Result<DesktopSessionSnapshot, String> {
    initialize_schema(pool).await?;
    let data = load_app_data_from_pool(pool).await?;
    build_session_snapshot(&data, now_millis)
}

pub async fn start_session_authoritative(
    pool: &SqlitePool,
    authority: &SessionAuthorityState,
    request: DesktopStartSessionRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    let _guard = authority.lock().await;
    initialize_schema(pool).await?;
    let data = load_app_data_from_pool(pool).await?;
    store_change(pool, start(data, &request)?).await
}

pub async fn pause_session_authoritative(
    pool: &SqlitePool,
    authority: &SessionAuthorityState,
    request: DesktopSessionControlRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    control_session(pool, authority, SessionAction::Pause, request).await
}

pub async fn resume_session_authoritative(
    pool: &SqlitePool,
    authority: &SessionAuthorityState,
    request: DesktopSessionControlRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    control_session(pool, authority, SessionAction::Resume, request).await
}

pub async fn finish_session_authoritative(
    pool: &SqlitePool,
    authority: &SessionAuthorityState,
    request: DesktopSessionControlRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    control_session(pool, authority, SessionAction::Finish, request).await
}

pub async fn shorten_session_authoritative(
    pool: &SqlitePool,
    authority: &SessionAuthorityState,
    request: DesktopShortenSessionRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    let _guard = authority.lock().await;
    initialize_schema(pool).await?;
    let data = load_app_data_from_pool(pool).await?;
    let now_iso = request
        .timestamp_iso
        .clone()
        .unwrap_or_else(|| now_utc_millis_and_iso().1);
    store_change(pool, shorten(data, &request, &now_iso)?).await
}

async fn control_session(
    pool: &SqlitePool,
    authority: &SessionAuthorityState,
    action: SessionAction,
    mut request: DesktopSessionControlRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    let _guard = authority.lock().await;
    initialize_schema(pool).await?;
    let data = load_app_data_from_pool(pool).await?;
    // Native surfaces send no time; stamp them once the lock is held.
    let sent = request.timestamp_iso.take();
    let now_iso = sent
        .filter(|iso| !iso.trim().is_empty())
        .unwrap_or_else(|| now_utc_millis_and_iso().1);
    store_change(pool, control(data, action, &request, &now_iso)?).await
}

async fn store_change(
    pool: &SqlitePool,
    output: DesktopSessionMutationOutput,
) -> Result<DesktopSessionMutationOutput, String> {
    if output.changed {
        save_time_entry_records(pool, &output.time_entries).await?;
    }
    Ok(output)
}

#[tauri::command]
pub async fn desktop_get_session_snapshot(
    database: State<'_, SqlitePool>,
) -> Result<DesktopSessionSnapshot, String> {
    let pool = database.inner().clone();
    let (now_millis, _) = now_utc_millis_and_iso();
    get_session_snapshot_from_pool(&pool, now_millis).await
}

#[tauri::command]
pub async fn desktop_session_start(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    request: DesktopStartSessionRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    let pool = database.inner().clone();
    let output = start_session_authoritative(&pool, authority.inner(), request).await?;
    desktop_shell::publish_session_change(&app, &output);
    Ok(output)
}

#[tauri::command]
pub async fn desktop_session_pause(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    request: Option<DesktopSessionControlRequest>,
) -> Result<DesktopSessionMutationOutput, String> {
    let pool = database.inner().clone();
    let output =
        pause_session_authoritative(&pool, authority.inner(), request.unwrap_or_default()).await?;
    desktop_shell::publish_session_change(&app, &output);
    Ok(output)
}

#[tauri::command]
pub async fn desktop_session_resume(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    request: Option<DesktopSessionControlRequest>,
) -> Result<DesktopSessionMutationOutput, String> {
    let pool = database.inner().clone();
    let output =
        resume_session_authoritative(&pool, authority.inner(), request.unwrap_or_default()).await?;
    desktop_shell::publish_session_change(&app, &output);
    Ok(output)
}

#[tauri::command]
pub async fn desktop_session_finish(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    request: Option<DesktopSessionControlRequest>,
) -> Result<DesktopSessionMutationOutput, String> {
    let pool = database.inner().clone();
    let output =
        finish_session_authoritative(&pool, authority.inner(), request.unwrap_or_default()).await?;
    desktop_shell::publish_session_change(&app, &output);
    Ok(output)
}

#[tauri::command]
pub async fn desktop_session_shorten(
    app: AppHandle,
    database: State<'_, SqlitePool>,
    authority: State<'_, SessionAuthorityState>,
    request: DesktopShortenSessionRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    let pool = database.inner().clone();
    let output = shorten_session_authoritative(&pool, authority.inner(), request).await?;
    desktop_shell::publish_session_change(&app, &output);
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::{save_plan_records, PlanRecord, PlanSourceRecord, TaskRecord};
    use sqlx::sqlite::SqlitePoolOptions;

    #[test]
    fn rfc3339_offsets_resolve_to_the_same_millisecond_timestamp() {
        let offset = parse_iso_millis("2026-01-05T20:00:00.125+09:00").unwrap();
        let utc = parse_iso_millis("2026-01-05T11:00:00.125Z").unwrap();

        assert_eq!(offset, utc);
        assert_eq!(parse_iso_millis("1969-12-31T23:59:59.999Z").unwrap(), -1);
    }

    #[test]
    fn current_session_timestamp_keeps_millisecond_rfc3339_format() {
        let (millis, iso) = now_utc_millis_and_iso();

        assert_eq!(parse_iso_millis(&iso).unwrap(), millis);
        assert!(iso.ends_with('Z'));
        let fractional = iso.split('.').nth(1).unwrap().trim_end_matches('Z');
        assert_eq!(fractional.len(), 3);
    }

    async fn setup_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite pool");
        initialize_schema(&pool).await.expect("schema init");

        let task = TaskRecord {
            id: "task-1".to_owned(),
            title: "Deep Work".to_owned(),
            description: String::new(),
            category: "daily".to_owned(),
            days_of_week: vec!["Mon".to_owned(), "Tue".to_owned()],
            duration_minutes: Some(30),
            scheduled_minute: None,
            start_ymd: None,
            completion_limit: None,
            occurrence_limit: None,
            is_active: true,
            created_at: "2026-01-01T00:00:00.000Z".to_owned(),
        };
        sqlx::query(
            "INSERT INTO tasks (
                id, title, description, category, days_of_week, duration_minutes,
                start_ymd, auto_archive_after, repeat_count, is_active, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, ?)",
        )
        .bind(&task.id)
        .bind(&task.title)
        .bind(&task.description)
        .bind(&task.category)
        .bind("[\"Mon\",\"Tue\"]")
        .bind(30_i64)
        .bind(&task.created_at)
        .execute(&pool)
        .await
        .expect("insert task");

        save_plan_records(
            &pool,
            &[PlanRecord {
                id: "routine-plan:6:task-1:2026-01-05".to_owned(),
                routine_id: Some("task-1".to_owned()),
                title: None,
                date: "2026-01-05".to_owned(),
                baseline_duration_minutes: Some(30),
                duration_override_minutes: Some(25),
                scheduled_minute: None,
                status: "planned".to_owned(),
                moved_to_ymd: None,
                source: PlanSourceRecord::default(),
            }],
        )
        .await
        .expect("save plan");

        pool
    }

    #[tokio::test]
    async fn concurrent_starts_never_duplicate_active_session() {
        let pool = setup_pool().await;
        let authority = SessionAuthorityState::default();

        let r1 = DesktopStartSessionRequest {
            session_id: "sess-a".to_owned(),
            task_id: "task-1".to_owned(),
            plan_id: Some("routine-plan:6:task-1:2026-01-05".to_owned()),
            date_ymd: "2026-01-05".to_owned(),
            started_at: "2026-01-05T09:00:00.000Z".to_owned(),
        };
        let r2 = DesktopStartSessionRequest {
            session_id: "sess-b".to_owned(),
            task_id: "task-1".to_owned(),
            plan_id: Some("routine-plan:6:task-1:2026-01-05".to_owned()),
            date_ymd: "2026-01-05".to_owned(),
            started_at: "2026-01-05T09:00:00.050Z".to_owned(),
        };

        let (res1, res2) = tokio::join!(
            start_session_authoritative(&pool, &authority, r1),
            start_session_authoritative(&pool, &authority, r2),
        );

        let out1 = res1.expect("first start succeeds");
        let out2 = res2.expect("second start succeeds idempotently");
        assert!(
            out1.changed ^ out2.changed,
            "exactly one start should mutate"
        );

        let persisted = load_app_data_from_pool(&pool).await.expect("load data");
        let open_count = persisted
            .time_entries
            .iter()
            .filter(|entry| entry.ended_at.is_none())
            .count();
        assert_eq!(open_count, 1);
        assert_eq!(persisted.time_entries.len(), 1);
    }

    #[tokio::test]
    async fn cross_surface_pause_resume_finish_and_sleep_recovery_share_one_session() {
        let pool = setup_pool().await;
        let authority = SessionAuthorityState::default();

        let started = start_session_authoritative(
            &pool,
            &authority,
            DesktopStartSessionRequest {
                session_id: "sess-1".to_owned(),
                task_id: "task-1".to_owned(),
                plan_id: Some("routine-plan:6:task-1:2026-01-05".to_owned()),
                date_ymd: "2026-01-05".to_owned(),
                started_at: "2026-01-05T09:00:00.000Z".to_owned(),
            },
        )
        .await
        .expect("start");
        assert!(started.changed);
        assert_eq!(started.snapshot.planned_minutes, Some(25));
        assert_eq!(started.snapshot.status, "running");

        // Simulate 10m elapsed, then pause from Mini Timer / Tray (no task_id required)
        let paused = pause_session_authoritative(
            &pool,
            &authority,
            DesktopSessionControlRequest {
                task_id: None,
                date_ymd: None,
                timestamp_iso: Some("2026-01-05T09:10:00.000Z".to_owned()),
            },
        )
        .await
        .expect("pause");
        assert!(paused.changed);
        assert_eq!(paused.snapshot.status, "paused");
        assert_eq!(paused.snapshot.elapsed_seconds, 600);
        assert_eq!(paused.snapshot.remaining_seconds, 900);

        // Repeated pause is a safe no-op
        let paused_again = pause_session_authoritative(
            &pool,
            &authority,
            DesktopSessionControlRequest {
                task_id: None,
                date_ymd: None,
                timestamp_iso: Some("2026-01-05T09:15:00.000Z".to_owned()),
            },
        )
        .await
        .expect("idempotent pause");
        assert!(!paused_again.changed);
        assert_eq!(paused_again.snapshot.elapsed_seconds, 600);

        // Resume after 20m pause (paused wall time must not be counted)
        let resumed = resume_session_authoritative(
            &pool,
            &authority,
            DesktopSessionControlRequest {
                task_id: None,
                date_ymd: None,
                timestamp_iso: Some("2026-01-05T09:30:00.000Z".to_owned()),
            },
        )
        .await
        .expect("resume");
        assert!(resumed.changed);
        assert_eq!(resumed.snapshot.status, "running");
        assert_eq!(resumed.snapshot.elapsed_seconds, 600);

        // Simulate OS sleep / app restart recovery 20m later (total 30m active vs 25m goal -> 5m overtime)
        let after_sleep_millis = parse_iso_millis("2026-01-05T09:50:00.000Z").unwrap();
        let recovered = get_session_snapshot_from_pool(&pool, after_sleep_millis)
            .await
            .expect("recover snapshot");
        assert!(recovered.has_open_session);
        assert_eq!(recovered.status, "overtime");
        assert!(recovered.target_reached);
        assert_eq!(recovered.elapsed_seconds, 1800);
        assert_eq!(recovered.remaining_seconds, 0);
        assert_eq!(recovered.overtime_seconds, 300);

        // Concurrent finish calls from Tray and Mini Timer must finish cleanly once
        let (f1, f2) = tokio::join!(
            finish_session_authoritative(
                &pool,
                &authority,
                DesktopSessionControlRequest {
                    task_id: None,
                    date_ymd: None,
                    timestamp_iso: Some("2026-01-05T09:50:00.000Z".to_owned()),
                },
            ),
            finish_session_authoritative(
                &pool,
                &authority,
                DesktopSessionControlRequest {
                    task_id: None,
                    date_ymd: None,
                    timestamp_iso: Some("2026-01-05T09:50:00.100Z".to_owned()),
                },
            ),
        );
        let f1 = f1.expect("finish 1");
        let f2 = f2.expect("finish 2");
        assert!(f1.changed ^ f2.changed);
        assert!(!f1.snapshot.has_open_session);
        assert!(!f2.snapshot.has_open_session);

        let persisted = load_app_data_from_pool(&pool).await.expect("final data");
        assert_eq!(persisted.time_entries.len(), 1);
        assert_eq!(persisted.time_entries[0].minutes, 30);
        assert!(persisted.time_entries[0].ended_at.is_some());
    }

    #[tokio::test]
    async fn legacy_running_row_normalizes_active_started_at_for_restart_recovery() {
        let pool = setup_pool().await;
        sqlx::query(
            "INSERT INTO time_entries (
                id, task_id, plan_id, date, started_at, ended_at, paused_at,
                active_started_at, accumulated_millis, minutes
             ) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, 0, 0)",
        )
        .bind("legacy-sess")
        .bind("task-1")
        .bind("routine-plan:6:task-1:2026-01-05")
        .bind("2026-01-05")
        .bind("2026-01-05T09:00:00.000Z")
        .execute(&pool)
        .await
        .expect("insert legacy running row");

        let now_millis = parse_iso_millis("2026-01-05T09:15:00.000Z").unwrap();
        let snapshot = get_session_snapshot_from_pool(&pool, now_millis)
            .await
            .expect("snapshot");
        assert!(snapshot.has_open_session);
        assert_eq!(snapshot.status, "running");
        assert_eq!(
            snapshot.active_started_at.as_deref(),
            Some("2026-01-05T09:00:00.000Z")
        );
        assert_eq!(snapshot.elapsed_seconds, 15 * 60);
        assert_eq!(snapshot.remaining_seconds, 10 * 60);
    }
}
