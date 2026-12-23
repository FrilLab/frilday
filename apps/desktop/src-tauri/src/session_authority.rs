use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

use frilday_core::{
    open_session, pause_session_for_routine, resume_session_for_routine, start_session,
    stop_session_for_routine, LocalDate, PlanId, RoutineId, Session, SessionId, Timestamp,
};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, State};
use time::{format_description::well_known::Rfc3339, macros::format_description, OffsetDateTime};

use crate::{
    desktop_shell,
    persistence::{
        initialize_schema, load_app_data_from_pool, save_time_entry_records, AppData,
        TimeEntryRecord,
    },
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

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSessionSnapshot {
    pub has_open_session: bool,
    pub session_id: Option<String>,
    pub task_id: Option<String>,
    pub plan_id: Option<String>,
    pub title: Option<String>,
    pub date: Option<String>,
    /// One of: "idle" | "running" | "paused" | "overtime"
    pub status: String,
    /// One of: "ready" | "running" | "paused"
    pub phase: String,
    pub planned_minutes: u32,
    pub elapsed_seconds: u64,
    pub remaining_seconds: u64,
    pub overtime_seconds: u64,
    pub target_reached: bool,
    pub started_at: Option<String>,
    pub paused_at: Option<String>,
    pub active_started_at: Option<String>,
    pub accumulated_millis: u64,
    pub prior_elapsed_millis: u64,
    pub now_millis: i64,
    pub clock_moved_backwards: bool,
}

impl DesktopSessionSnapshot {
    pub fn idle(now_millis: i64) -> Self {
        Self {
            has_open_session: false,
            session_id: None,
            task_id: None,
            plan_id: None,
            title: None,
            date: None,
            status: "idle".to_owned(),
            phase: "ready".to_owned(),
            planned_minutes: 0,
            elapsed_seconds: 0,
            remaining_seconds: 0,
            overtime_seconds: 0,
            target_reached: false,
            started_at: None,
            paused_at: None,
            active_started_at: None,
            accumulated_millis: 0,
            prior_elapsed_millis: 0,
            now_millis,
            clock_moved_backwards: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSessionMutationOutput {
    pub changed: bool,
    pub time_entries: Vec<TimeEntryRecord>,
    pub snapshot: DesktopSessionSnapshot,
    pub last_finished_task_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopStartSessionRequest {
    pub session_id: String,
    pub task_id: String,
    #[serde(default)]
    pub plan_id: Option<String>,
    pub date_ymd: String,
    pub started_at: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSessionControlRequest {
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub date_ymd: Option<String>,
    #[serde(default)]
    pub timestamp_iso: Option<String>,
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

pub fn parse_iso_millis(value: &str) -> Result<i64, String> {
    OffsetDateTime::parse(value, &Rfc3339)
        .map(|dt| dt.unix_timestamp_nanos().div_euclid(1_000_000) as i64)
        .map_err(|error| format!("Invalid RFC3339 timestamp '{value}': {error}"))
}

fn resolve_request_timestamp(timestamp_iso: Option<&str>) -> Result<(i64, String), String> {
    match timestamp_iso {
        Some(iso) if !iso.trim().is_empty() => Ok((parse_iso_millis(iso)?, iso.to_owned())),
        _ => Ok(now_utc_millis_and_iso()),
    }
}

fn record_to_session(record: &TimeEntryRecord) -> Result<Session, String> {
    let started_millis = parse_iso_millis(&record.started_at)?;
    let started_at = Timestamp::from_unix_millis(started_millis);
    let ended_at = record
        .ended_at
        .as_deref()
        .map(parse_iso_millis)
        .transpose()?
        .map(Timestamp::from_unix_millis);
    let paused_at = record
        .paused_at
        .as_deref()
        .map(parse_iso_millis)
        .transpose()?
        .map(Timestamp::from_unix_millis);
    let active_started_at = record
        .active_started_at
        .as_deref()
        .map(parse_iso_millis)
        .transpose()?
        .or_else(|| (ended_at.is_none() && paused_at.is_none()).then_some(started_millis))
        .map(Timestamp::from_unix_millis);
    let accumulated_millis = if record.accumulated_millis == 0 {
        ended_at
            .filter(|ended| *ended >= started_at)
            .map(|ended| started_at.elapsed_millis_until(ended))
            .unwrap_or(0)
    } else {
        record.accumulated_millis
    };

    Session::from_persisted(
        SessionId::new(record.id.clone()).map_err(|error| error.to_string())?,
        Some(RoutineId::new(record.task_id.clone()).map_err(|error| error.to_string())?),
        record
            .plan_id
            .clone()
            .map(PlanId::new)
            .transpose()
            .map_err(|error| error.to_string())?,
        LocalDate::parse(&record.date).map_err(|error| error.to_string())?,
        started_at,
        ended_at,
        accumulated_millis,
        active_started_at,
        paused_at,
    )
    .map_err(|error| error.to_string())
}

fn sessions_to_records(
    sessions: &[Session],
    existing: &[TimeEntryRecord],
    now_iso: &str,
    now_millis: i64,
) -> Vec<TimeEntryRecord> {
    let by_id: HashMap<&str, &TimeEntryRecord> = existing
        .iter()
        .map(|entry| (entry.id.as_str(), entry))
        .collect();

    sessions
        .iter()
        .filter_map(|session| {
            let prev = by_id.get(session.id().as_str()).copied();
            let task_id = session.routine_id()?.to_string();
            let started_at = prev
                .map(|entry| entry.started_at.clone())
                .unwrap_or_else(|| now_iso.to_owned());
            let ended_at = session.ended_at().map(|_| {
                prev.and_then(|entry| entry.ended_at.clone())
                    .unwrap_or_else(|| now_iso.to_owned())
            });
            let paused_at = session.paused_at().map(|_| {
                prev.and_then(|entry| entry.paused_at.clone())
                    .unwrap_or_else(|| now_iso.to_owned())
            });
            let active_started_at = session.active_started_at().map(|_| {
                prev.and_then(|entry| entry.active_started_at.clone())
                    .unwrap_or_else(|| now_iso.to_owned())
            });
            let minutes = session
                .actual_duration_at(Timestamp::from_unix_millis(now_millis))
                .minutes()
                .min(u64::from(u32::MAX)) as u32;

            Some(TimeEntryRecord {
                id: session.id().to_string(),
                task_id,
                plan_id: session.plan_id().map(ToString::to_string),
                date: session.date().to_string(),
                started_at,
                ended_at,
                paused_at,
                active_started_at,
                accumulated_millis: session.accumulated_millis(),
                minutes,
            })
        })
        .collect()
}

/// Project the current durable open Session from persisted AppData at `now_millis`.
/// Repaint ticks never own elapsed time; every surface derives elapsed,
/// remaining, and overtime directly from persisted timestamps.
pub fn build_session_snapshot(
    data: &AppData,
    now_millis: i64,
) -> Result<DesktopSessionSnapshot, String> {
    let sessions = data
        .time_entries
        .iter()
        .map(record_to_session)
        .collect::<Result<Vec<_>, _>>()?;

    let Some(open) = open_session(&sessions) else {
        return Ok(DesktopSessionSnapshot::idle(now_millis));
    };

    let open_record = data
        .time_entries
        .iter()
        .find(|entry| entry.id == open.id().as_str());
    let task_id = open.routine_id().map(ToString::to_string);
    let plan_id = open.plan_id().map(ToString::to_string);
    let open_date = open.date().to_string();

    let plan = plan_id
        .as_deref()
        .and_then(|id| data.plans.iter().find(|candidate| candidate.id == id))
        .or_else(|| {
            task_id.as_deref().and_then(|tid| {
                data.plans.iter().find(|candidate| {
                    candidate.routine_id.as_deref() == Some(tid)
                        && (candidate.moved_to_ymd.as_deref() == Some(open_date.as_str())
                            || (candidate.status != "moved" && candidate.date == open_date))
                })
            })
        });
    let task = task_id
        .as_deref()
        .and_then(|id| data.tasks.iter().find(|candidate| candidate.id == id));

    let title = task
        .map(|t| t.title.clone())
        .or_else(|| plan.and_then(|p| p.title.clone()));
    let planned_minutes = plan
        .and_then(|p| p.duration_override_minutes)
        .or_else(|| plan.map(|p| p.baseline_duration_minutes))
        .or_else(|| task.map(|t| t.duration_minutes))
        .unwrap_or(0);

    // Sum prior finished sessions for the same task on the same tracking date
    // so Main Window, Mini Timer, and System Tray agree on total elapsed time.
    let prior_elapsed_millis = sessions
        .iter()
        .filter(|session| {
            session.ended_at().is_some()
                && session.date() == open.date()
                && session.routine_id() == open.routine_id()
        })
        .fold(0_u64, |acc, session| {
            acc.saturating_add(session.accumulated_millis())
        });

    let now_ts = Timestamp::from_unix_millis(now_millis);
    let (active_delta_millis, clock_moved_backwards) = match open.active_started_at() {
        Some(active_start) => {
            if now_ts < active_start {
                (0_u64, true)
            } else {
                (active_start.elapsed_millis_until(now_ts), false)
            }
        }
        None => (0_u64, false),
    };

    let total_elapsed_millis = prior_elapsed_millis
        .saturating_add(open.accumulated_millis())
        .saturating_add(active_delta_millis);
    let elapsed_seconds = total_elapsed_millis / 1000;
    let planned_seconds = u64::from(planned_minutes).saturating_mul(60);
    let target_reached = planned_seconds > 0 && elapsed_seconds >= planned_seconds;
    let remaining_seconds = if planned_seconds > 0 {
        planned_seconds.saturating_sub(elapsed_seconds)
    } else {
        0
    };
    let overtime_seconds = if planned_seconds > 0 {
        elapsed_seconds.saturating_sub(planned_seconds)
    } else {
        0
    };

    let (phase, status) = if open.is_paused() {
        ("paused".to_owned(), "paused".to_owned())
    } else if target_reached {
        ("running".to_owned(), "overtime".to_owned())
    } else {
        ("running".to_owned(), "running".to_owned())
    };

    Ok(DesktopSessionSnapshot {
        has_open_session: true,
        session_id: Some(open.id().to_string()),
        task_id,
        plan_id,
        title,
        date: Some(open_date),
        status,
        phase,
        planned_minutes,
        elapsed_seconds,
        remaining_seconds,
        overtime_seconds,
        target_reached,
        started_at: open_record.map(|entry| entry.started_at.clone()),
        paused_at: open_record.and_then(|entry| entry.paused_at.clone()),
        active_started_at: open_record
            .and_then(|entry| entry.active_started_at.clone())
            .or_else(|| {
                open.is_running()
                    .then(|| open_record.map(|entry| entry.started_at.clone()))
                    .flatten()
            }),
        accumulated_millis: open.accumulated_millis(),
        prior_elapsed_millis,
        now_millis,
        clock_moved_backwards,
    })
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
    let mut data = load_app_data_from_pool(pool).await?;
    let started_at_millis = parse_iso_millis(&request.started_at)?;
    let date = LocalDate::parse(&request.date_ymd).map_err(|error| error.to_string())?;
    let routine_id = RoutineId::new(request.task_id.clone()).map_err(|error| error.to_string())?;

    let sessions = data
        .time_entries
        .iter()
        .map(record_to_session)
        .collect::<Result<Vec<_>, _>>()?;

    if let Some(open) = open_session(&sessions) {
        if open.routine_id() == Some(&routine_id) && open.is_running() {
            let snapshot = build_session_snapshot(&data, started_at_millis)?;
            return Ok(DesktopSessionMutationOutput {
                changed: false,
                time_entries: data.time_entries,
                snapshot,
                last_finished_task_id: None,
            });
        }
    }

    let resuming_same = open_session(&sessions)
        .is_some_and(|open| open.routine_id() == Some(&routine_id) && open.is_paused());

    let next_sessions = if resuming_same {
        resume_session_for_routine(
            &sessions,
            &routine_id,
            date,
            Timestamp::from_unix_millis(started_at_millis),
        )
        .map_err(|error| error.to_string())?
    } else {
        let new_session = Session::start(
            SessionId::new(request.session_id.clone()).map_err(|error| error.to_string())?,
            Some(routine_id),
            request
                .plan_id
                .clone()
                .map(PlanId::new)
                .transpose()
                .map_err(|error| error.to_string())?,
            date,
            Timestamp::from_unix_millis(started_at_millis),
        )
        .map_err(|error| error.to_string())?;

        start_session(
            &sessions,
            new_session,
            Timestamp::from_unix_millis(started_at_millis),
        )
        .map_err(|error| error.to_string())?
    };

    let mut next_records = sessions_to_records(
        &next_sessions,
        &data.time_entries,
        &request.started_at,
        started_at_millis,
    );
    if !resuming_same {
        if let Some(index) = next_records
            .iter()
            .position(|entry| entry.id == request.session_id)
        {
            let created = next_records.remove(index);
            next_records.insert(0, created);
        }
    }

    save_time_entry_records(pool, &next_records).await?;
    data.time_entries = next_records.clone();
    let snapshot = build_session_snapshot(&data, started_at_millis)?;

    Ok(DesktopSessionMutationOutput {
        changed: true,
        time_entries: next_records,
        snapshot,
        last_finished_task_id: None,
    })
}

pub async fn pause_session_authoritative(
    pool: &SqlitePool,
    authority: &SessionAuthorityState,
    request: DesktopSessionControlRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    let _guard = authority.lock().await;
    initialize_schema(pool).await?;
    let mut data = load_app_data_from_pool(pool).await?;
    let (now_millis, now_iso) = resolve_request_timestamp(request.timestamp_iso.as_deref())?;

    let sessions = data
        .time_entries
        .iter()
        .map(record_to_session)
        .collect::<Result<Vec<_>, _>>()?;

    let Some(open) = open_session(&sessions) else {
        let snapshot = build_session_snapshot(&data, now_millis)?;
        return Ok(DesktopSessionMutationOutput {
            changed: false,
            time_entries: data.time_entries,
            snapshot,
            last_finished_task_id: None,
        });
    };

    let Some(routine_id) = open.routine_id().cloned() else {
        return Err("Open session has no associated routine".to_owned());
    };

    if let Some(expected_task) = request.task_id.as_deref() {
        if expected_task != routine_id.as_str() {
            let snapshot = build_session_snapshot(&data, now_millis)?;
            return Ok(DesktopSessionMutationOutput {
                changed: false,
                time_entries: data.time_entries,
                snapshot,
                last_finished_task_id: None,
            });
        }
    }

    if !open.is_running() {
        let snapshot = build_session_snapshot(&data, now_millis)?;
        return Ok(DesktopSessionMutationOutput {
            changed: false,
            time_entries: data.time_entries,
            snapshot,
            last_finished_task_id: None,
        });
    }

    let date = request
        .date_ymd
        .as_deref()
        .map(|value| LocalDate::parse(value).map_err(|error| error.to_string()))
        .transpose()?
        .unwrap_or_else(|| open.date());

    let next_sessions = pause_session_for_routine(
        &sessions,
        &routine_id,
        date,
        Timestamp::from_unix_millis(now_millis),
    )
    .map_err(|error| error.to_string())?;

    let next_records =
        sessions_to_records(&next_sessions, &data.time_entries, &now_iso, now_millis);
    save_time_entry_records(pool, &next_records).await?;
    data.time_entries = next_records.clone();
    let snapshot = build_session_snapshot(&data, now_millis)?;

    Ok(DesktopSessionMutationOutput {
        changed: true,
        time_entries: next_records,
        snapshot,
        last_finished_task_id: None,
    })
}

pub async fn resume_session_authoritative(
    pool: &SqlitePool,
    authority: &SessionAuthorityState,
    request: DesktopSessionControlRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    let _guard = authority.lock().await;
    initialize_schema(pool).await?;
    let mut data = load_app_data_from_pool(pool).await?;
    let (now_millis, now_iso) = resolve_request_timestamp(request.timestamp_iso.as_deref())?;

    let sessions = data
        .time_entries
        .iter()
        .map(record_to_session)
        .collect::<Result<Vec<_>, _>>()?;

    let Some(open) = open_session(&sessions) else {
        let snapshot = build_session_snapshot(&data, now_millis)?;
        return Ok(DesktopSessionMutationOutput {
            changed: false,
            time_entries: data.time_entries,
            snapshot,
            last_finished_task_id: None,
        });
    };

    let Some(routine_id) = open.routine_id().cloned() else {
        return Err("Open session has no associated routine".to_owned());
    };

    if let Some(expected_task) = request.task_id.as_deref() {
        if expected_task != routine_id.as_str() {
            let snapshot = build_session_snapshot(&data, now_millis)?;
            return Ok(DesktopSessionMutationOutput {
                changed: false,
                time_entries: data.time_entries,
                snapshot,
                last_finished_task_id: None,
            });
        }
    }

    if !open.is_paused() {
        let snapshot = build_session_snapshot(&data, now_millis)?;
        return Ok(DesktopSessionMutationOutput {
            changed: false,
            time_entries: data.time_entries,
            snapshot,
            last_finished_task_id: None,
        });
    }

    let date = request
        .date_ymd
        .as_deref()
        .map(|value| LocalDate::parse(value).map_err(|error| error.to_string()))
        .transpose()?
        .unwrap_or_else(|| open.date());

    let next_sessions = resume_session_for_routine(
        &sessions,
        &routine_id,
        date,
        Timestamp::from_unix_millis(now_millis),
    )
    .map_err(|error| error.to_string())?;

    let next_records =
        sessions_to_records(&next_sessions, &data.time_entries, &now_iso, now_millis);
    save_time_entry_records(pool, &next_records).await?;
    data.time_entries = next_records.clone();
    let snapshot = build_session_snapshot(&data, now_millis)?;

    Ok(DesktopSessionMutationOutput {
        changed: true,
        time_entries: next_records,
        snapshot,
        last_finished_task_id: None,
    })
}

pub async fn finish_session_authoritative(
    pool: &SqlitePool,
    authority: &SessionAuthorityState,
    request: DesktopSessionControlRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    let _guard = authority.lock().await;
    initialize_schema(pool).await?;
    let mut data = load_app_data_from_pool(pool).await?;
    let (now_millis, now_iso) = resolve_request_timestamp(request.timestamp_iso.as_deref())?;

    let sessions = data
        .time_entries
        .iter()
        .map(record_to_session)
        .collect::<Result<Vec<_>, _>>()?;

    let Some(open) = open_session(&sessions) else {
        let snapshot = build_session_snapshot(&data, now_millis)?;
        return Ok(DesktopSessionMutationOutput {
            changed: false,
            time_entries: data.time_entries,
            snapshot,
            last_finished_task_id: None,
        });
    };

    let Some(routine_id) = open.routine_id().cloned() else {
        return Err("Open session has no associated routine".to_owned());
    };

    if let Some(expected_task) = request.task_id.as_deref() {
        if expected_task != routine_id.as_str() {
            let snapshot = build_session_snapshot(&data, now_millis)?;
            return Ok(DesktopSessionMutationOutput {
                changed: false,
                time_entries: data.time_entries,
                snapshot,
                last_finished_task_id: None,
            });
        }
    }

    let date = request
        .date_ymd
        .as_deref()
        .map(|value| LocalDate::parse(value).map_err(|error| error.to_string()))
        .transpose()?
        .unwrap_or_else(|| open.date());

    let next_sessions = stop_session_for_routine(
        &sessions,
        &routine_id,
        date,
        Timestamp::from_unix_millis(now_millis),
    )
    .map_err(|error| error.to_string())?;

    let next_records =
        sessions_to_records(&next_sessions, &data.time_entries, &now_iso, now_millis);
    save_time_entry_records(pool, &next_records).await?;
    data.time_entries = next_records.clone();
    let snapshot = build_session_snapshot(&data, now_millis)?;

    Ok(DesktopSessionMutationOutput {
        changed: true,
        time_entries: next_records,
        snapshot,
        last_finished_task_id: Some(routine_id.to_string()),
    })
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
            duration_minutes: 30,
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
                baseline_duration_minutes: 30,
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
        assert_eq!(started.snapshot.planned_minutes, 25);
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
