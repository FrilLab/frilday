//! The single place where a stored Session is loaded, changed and projected.
//!
//! Callers pass the records they just read from storage and store the result
//! before anything else can change it. A screen must never supply the records.

use std::collections::HashMap;

use frilday_core::{
    open_session, pause_session_for_routine, resume_session_for_routine, start_session,
    stop_session_for_routine, ActualDuration, LocalDate, PlanId, RoutineId, Session, SessionId,
    Timestamp,
};
use serde::{Deserialize, Serialize};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use crate::records::{AppData, TimeEntryRecord};

pub fn parse_iso_millis(value: &str) -> Result<i64, String> {
    OffsetDateTime::parse(value, &Rfc3339)
        .map(|dt| dt.unix_timestamp_nanos().div_euclid(1_000_000) as i64)
        .map_err(|error| format!("Invalid RFC3339 timestamp '{value}': {error}"))
}

fn iso_from_millis(millis: i64) -> Result<String, String> {
    let value = OffsetDateTime::from_unix_timestamp_nanos(i128::from(millis) * 1_000_000)
        .map_err(|error| format!("Invalid timestamp {millis}: {error}"))?;
    Ok(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        value.year(),
        u8::from(value.month()),
        value.day(),
        value.hour(),
        value.minute(),
        value.second(),
        value.millisecond()
    ))
}

/// Every client loads stored Sessions through this function, so a record it
/// refuses would leave the timer and review unusable.
pub fn record_to_session(record: &TimeEntryRecord) -> Result<Session, String> {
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
    pub planned_minutes: Option<u32>,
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
            planned_minutes: None,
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
pub struct ExpectedOpenSession {
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopStartSessionRequest {
    /// An explicit empty expectation means the person saw an idle timer.
    /// Older clients omit the field.
    #[serde(default)]
    pub expected_open: Option<ExpectedOpenSession>,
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
    pub session_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub date_ymd: Option<String>,
    #[serde(default)]
    pub timestamp_iso: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopShortenSessionRequest {
    pub session_id: String,
    /// The corrected actual time, not the time to remove, so a screen that
    /// fell behind still stores exactly what it showed.
    pub minutes: u32,
    #[serde(default)]
    pub timestamp_iso: Option<String>,
}

/// A stored Session as a screen shows it, and the time it would be corrected to.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortenPreviewRequest {
    pub time_entry: TimeEntryRecord,
    pub minutes: u32,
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
                if session.accumulated_millis() == 0 {
                    return started_at.clone();
                }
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
    let planned_minutes = match plan {
        Some(plan) => plan
            .duration_override_minutes
            .or(plan.baseline_duration_minutes),
        None => task.and_then(|t| t.duration_minutes),
    };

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
    let planned_seconds = planned_minutes
        .map(|minutes| u64::from(minutes).saturating_mul(60))
        .unwrap_or(0);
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionAction {
    Pause,
    Resume,
    Finish,
}

fn load_sessions(data: &AppData) -> Result<Vec<Session>, String> {
    data.time_entries.iter().map(record_to_session).collect()
}

fn unchanged(data: AppData, now_millis: i64) -> Result<DesktopSessionMutationOutput, String> {
    Ok(DesktopSessionMutationOutput {
        changed: false,
        snapshot: build_session_snapshot(&data, now_millis)?,
        time_entries: data.time_entries,
        last_finished_task_id: None,
    })
}

fn changed(
    mut data: AppData,
    records: Vec<TimeEntryRecord>,
    now_millis: i64,
    last_finished_task_id: Option<String>,
) -> Result<DesktopSessionMutationOutput, String> {
    data.time_entries = records;
    Ok(DesktopSessionMutationOutput {
        changed: true,
        snapshot: build_session_snapshot(&data, now_millis)?,
        time_entries: data.time_entries,
        last_finished_task_id,
    })
}

/// Start a Session, or resume the paused one of the same activity. Starting
/// what already runs changes nothing.
pub fn start(
    data: AppData,
    request: &DesktopStartSessionRequest,
) -> Result<DesktopSessionMutationOutput, String> {
    let now_millis = parse_iso_millis(&request.started_at)?;
    let now = Timestamp::from_unix_millis(now_millis);
    let date = LocalDate::parse(&request.date_ymd).map_err(|error| error.to_string())?;
    let routine_id = RoutineId::new(request.task_id.clone()).map_err(|error| error.to_string())?;
    let sessions = load_sessions(&data)?;
    let open = open_session(&sessions);
    if let Some(expected) = &request.expected_open {
        if expected.session_id.as_deref() != open.map(|session| session.id().as_str()) {
            return unchanged(data, now_millis);
        }
    }
    let same = open.filter(|open| open.routine_id() == Some(&routine_id));
    if same.is_some_and(Session::is_running) {
        return unchanged(data, now_millis);
    }
    let resuming = same.is_some_and(Session::is_paused);

    let next = if resuming {
        resume_session_for_routine(&sessions, &routine_id, date, now)
    } else {
        let session = Session::start(
            SessionId::new(request.session_id.clone()).map_err(|error| error.to_string())?,
            Some(routine_id),
            request
                .plan_id
                .clone()
                .map(PlanId::new)
                .transpose()
                .map_err(|error| error.to_string())?,
            date,
            now,
        )
        .map_err(|error| error.to_string())?;
        start_session(&sessions, session, now)
    }
    .map_err(|error| error.to_string())?;

    let mut records =
        sessions_to_records(&next, &data.time_entries, &request.started_at, now_millis);
    if !resuming {
        if let Some(index) = records
            .iter()
            .position(|entry| entry.id == request.session_id)
        {
            let created = records.remove(index);
            records.insert(0, created);
        }
    }
    changed(data, records, now_millis, None)
}

/// Apply an action to the open Session. A request that no longer matches it,
/// such as one from a screen that has not caught up, changes nothing and
/// returns the current records.
pub fn control(
    data: AppData,
    action: SessionAction,
    request: &DesktopSessionControlRequest,
    now_iso: &str,
) -> Result<DesktopSessionMutationOutput, String> {
    let now_millis = parse_iso_millis(now_iso)?;
    let now = Timestamp::from_unix_millis(now_millis);
    let sessions = load_sessions(&data)?;
    let Some(open) = open_session(&sessions) else {
        return unchanged(data, now_millis);
    };
    let routine_id = open
        .routine_id()
        .cloned()
        .ok_or("Open session has no associated routine")?;
    let applies = request
        .session_id
        .as_deref()
        .is_none_or(|id| id == open.id().as_str())
        && request
            .task_id
            .as_deref()
            .is_none_or(|expected| expected == routine_id.as_str())
        && match action {
            SessionAction::Pause => open.is_running(),
            SessionAction::Resume => open.is_paused(),
            SessionAction::Finish => true,
        };
    if !applies {
        return unchanged(data, now_millis);
    }
    let date = match request.date_ymd.as_deref() {
        Some(value) => LocalDate::parse(value).map_err(|error| error.to_string())?,
        None => open.date(),
    };
    // Travelling west can move the local date backwards while UTC advances.
    // Exact session identity still anchors the ledger to the original day.
    let date = if request.session_id.is_some() {
        open.date()
    } else {
        date
    };
    let next = match action {
        SessionAction::Pause => pause_session_for_routine(&sessions, &routine_id, date, now),
        SessionAction::Resume => resume_session_for_routine(&sessions, &routine_id, date, now),
        SessionAction::Finish => stop_session_for_routine(&sessions, &routine_id, date, now),
    }
    .map_err(|error| error.to_string())?;
    let records = sessions_to_records(&next, &data.time_entries, now_iso, now_millis);
    let finished = (action == SessionAction::Finish).then(|| routine_id.to_string());
    changed(data, records, now_millis, finished)
}

fn shortened(record: &TimeEntryRecord, minutes: u32) -> Result<TimeEntryRecord, String> {
    let mut session = record_to_session(record)?;
    session
        .shorten_to(ActualDuration::from_minutes(u64::from(minutes)))
        .map_err(|error| error.to_string())?;
    Ok(TimeEntryRecord {
        ended_at: session
            .ended_at()
            .map(|ended| iso_from_millis(ended.unix_millis()))
            .transpose()?,
        accumulated_millis: session.accumulated_millis(),
        minutes,
        ..record.clone()
    })
}

/// What a correction would store, for a screen to show before it is saved.
pub fn core_shorten_session(request: ShortenPreviewRequest) -> Result<TimeEntryRecord, String> {
    shortened(&request.time_entry, request.minutes)
}

/// Correct one finished Session to a shorter time. Every other record,
/// including an open Session, keeps exactly what is stored.
pub fn shorten(
    data: AppData,
    request: &DesktopShortenSessionRequest,
    now_iso: &str,
) -> Result<DesktopSessionMutationOutput, String> {
    let now_millis = parse_iso_millis(now_iso)?;
    let mut records = data.time_entries.clone();
    let record = records
        .iter_mut()
        .find(|record| record.id == request.session_id)
        .ok_or("the session was not found")?;
    *record = shortened(record, request.minutes)?;
    changed(data, records, now_millis, None)
}
