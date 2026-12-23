//! Conversion of stored timer records to domain Sessions.

use frilday_core::{LocalDate, PlanId, RoutineId, Session, SessionId, Timestamp};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use crate::records::TimeEntryRecord;

pub fn parse_iso_millis(value: &str) -> Result<i64, String> {
    OffsetDateTime::parse(value, &Rfc3339)
        .map(|dt| dt.unix_timestamp_nanos().div_euclid(1_000_000) as i64)
        .map_err(|error| format!("Invalid RFC3339 timestamp '{value}': {error}"))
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
