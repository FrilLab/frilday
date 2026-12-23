//! Versioned readable backup of user-owned FrilDay data.
//!
//! The file is plain JSON: anyone who can open it can read private notes. It
//! never contains credentials, calendar connection state, device-local
//! metadata or notification delivery handles. Validation is complete before a
//! caller may change stored data.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use crate::{
    commands,
    records::{
        journal_entry_from_record, reading_item_from_record, reading_target_id_from_reminder_id,
        reminder_occurrence_state, reminder_schedule_from_record, AppData, TimeEntryRecord,
    },
    sessions::record_to_session,
};
use frilday_core::{LocalDate, ReminderId};

pub const FORMAT: &str = "frilday-readable-backup";
pub const VERSION: u32 = 1;
/// Refuse files far beyond any plausible personal history before parsing them.
pub const MAX_BYTES: usize = 64 * 1024 * 1024;
const MAX_PLANNED_MINUTES: u32 = 720;

pub const LOCALE_KEY: &str = "locale";
pub const TIMER_DONE_KEY: &str = "settings.notifications.timerDone";
pub const DAILY_CAPACITY_KEY: &str = "settings.planning.dailyCapacityMinutes";
/// Only these settings leave the device. Everything else is device-local or
/// may describe an external account.
pub const EXPORTED_SETTING_KEYS: [&str; 3] = [LOCALE_KEY, TIMER_DONE_KEY, DAILY_CAPACITY_KEY];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Backup {
    pub format: String,
    pub version: u32,
    pub exported_at_millis: i64,
    pub settings: BTreeMap<String, Value>,
    pub data: AppData,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub exported_at_millis: i64,
    pub routines: usize,
    pub plans: usize,
    pub sessions: usize,
    pub completions: usize,
    pub notes: usize,
    pub reading_items: usize,
    pub reading_acknowledgements: usize,
    pub journal_entries: usize,
    pub reminders: usize,
    /// Records that point at something no longer present, such as a Journal
    /// link to a deleted Routine. They are kept as they are, not repaired.
    pub unresolved_references: usize,
}

/// Build the file contents. The result is validated with the restore rules, so
/// FrilDay never writes a backup it would later refuse.
pub fn export(
    data: AppData,
    settings: BTreeMap<String, Value>,
    exported_at_millis: i64,
) -> Result<String, String> {
    let backup = Backup {
        format: FORMAT.to_owned(),
        version: VERSION,
        exported_at_millis,
        settings: settings
            .into_iter()
            .filter(|(key, value)| setting_is_valid(key, value))
            .collect(),
        data,
    };
    validate(&backup)?;
    serde_json::to_string_pretty(&backup)
        .map_err(|error| format!("Failed to encode the backup: {error}"))
}

pub fn parse(contents: &str) -> Result<Backup, String> {
    if contents.len() > MAX_BYTES {
        return Err("The backup file is too large".to_owned());
    }
    // Read the envelope first so a newer file gets a clear message instead of
    // an unknown-field error.
    let value: Value = serde_json::from_str(contents.trim_start_matches('\u{feff}'))
        .map_err(|_| "This file is not a FrilDay backup".to_owned())?;
    if value.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return Err("This file is not a FrilDay backup".to_owned());
    }
    match value.get("version").and_then(Value::as_u64) {
        Some(version) if version == u64::from(VERSION) => {}
        Some(version) if version > u64::from(VERSION) => {
            return Err("This backup was made by a newer FrilDay version".to_owned());
        }
        _ => return Err("The backup version is not supported".to_owned()),
    }
    let backup = Backup::deserialize(&value)
        .map_err(|error| format!("The backup is damaged or incomplete: {error}"))?;
    // Records have defaults for older stored data. In a backup a missing or
    // unknown field means damage, and accepting it would erase local records.
    // Adding a field therefore needs a new version that converts this one.
    let understood = serde_json::to_value(&backup)
        .map_err(|error| format!("Failed to check the backup: {error}"))?;
    if understood != value {
        return Err("The backup is damaged or incomplete".to_owned());
    }
    validate(&backup)?;
    Ok(backup)
}

pub fn has_unfinished_session(data: &AppData) -> bool {
    data.time_entries
        .iter()
        .any(|entry| entry.ended_at.is_none())
}

pub fn summarize(backup: &Backup) -> BackupSummary {
    let data = &backup.data;
    BackupSummary {
        exported_at_millis: backup.exported_at_millis,
        routines: data.tasks.len(),
        plans: data.plans.len(),
        sessions: data.time_entries.len(),
        completions: data.completions.len(),
        notes: data.task_daily_memos.len(),
        reading_items: data.reading_items.len(),
        reading_acknowledgements: data.reading_acknowledgements.len(),
        journal_entries: data.journal_entries.len(),
        reminders: data.reminder_schedules.len(),
        unresolved_references: unresolved_references(data),
    }
}

fn setting_is_valid(key: &str, value: &Value) -> bool {
    match key {
        LOCALE_KEY => matches!(value.as_str(), Some("ko" | "en" | "ja")),
        TIMER_DONE_KEY => value.is_boolean(),
        DAILY_CAPACITY_KEY => value
            .as_u64()
            .is_some_and(|minutes| (1..=1_440).contains(&minutes)),
        _ => false,
    }
}

fn validate(backup: &Backup) -> Result<(), String> {
    if let Some((key, _)) = backup
        .settings
        .iter()
        .find(|(key, value)| !setting_is_valid(key, value))
    {
        return Err(format!("The backup contains an unsupported setting: {key}"));
    }
    let data = &backup.data;

    let mut ids = HashSet::new();
    for task in &data.tasks {
        unique(&mut ids, &task.id, "routine")?;
        commands::validate_task_record(task).map_err(|error| invalid("routine", error))?;
        if let Some(minutes) = task.duration_minutes {
            planned_minutes(minutes, "routine")?;
        }
        timestamp(&task.created_at, "routine")?;
    }
    let mut ids = HashSet::new();
    let mut routine_dates = HashSet::new();
    for plan in &data.plans {
        unique(&mut ids, &plan.id, "plan")?;
        commands::validate_plan_record(plan).map_err(|error| invalid("plan", error))?;
        if let Some(minutes) = plan.baseline_duration_minutes {
            planned_minutes(minutes, "plan")?;
        }
        if let Some(minutes) = plan.duration_override_minutes {
            planned_minutes(minutes, "plan")?;
        }
        if let Some(routine_id) = &plan.routine_id {
            unique(&mut routine_dates, (routine_id, &plan.date), "plan date")?;
        }
    }
    let mut keys = HashSet::new();
    for completion in &data.completions {
        identifier(&completion.task_id, "completion")?;
        date(&completion.date, "completion")?;
        unique(
            &mut keys,
            (&completion.task_id, &completion.date),
            "completion",
        )?;
    }
    let mut ids = HashSet::new();
    for entry in &data.time_entries {
        unique(&mut ids, &entry.id, "session")?;
        session(entry)?;
    }
    if data
        .time_entries
        .iter()
        .filter(|entry| entry.ended_at.is_none())
        .count()
        > 1
    {
        return Err("The backup contains more than one unfinished session".to_owned());
    }
    let mut keys = HashSet::new();
    let mut ids = HashSet::new();
    for memo in &data.task_daily_memos {
        identifier(&memo.task_id, "note")?;
        unique(&mut ids, &memo.id, "note")?;
        date(&memo.date, "note")?;
        timestamp(&memo.updated_at, "note")?;
        unique(&mut keys, (&memo.task_id, &memo.date), "note date")?;
    }
    let mut ids = HashSet::new();
    for item in &data.reading_items {
        unique(&mut ids, &item.id, "reading passage")?;
        reading_item_from_record(item).map_err(|error| invalid("reading passage", error))?;
    }
    let mut keys = HashSet::new();
    for acknowledgement in &data.reading_acknowledgements {
        identifier(&acknowledgement.item_id, "reading history")?;
        date(&acknowledgement.date, "reading history")?;
        unique(
            &mut keys,
            (&acknowledgement.item_id, &acknowledgement.date),
            "reading history",
        )?;
    }
    let mut ids = HashSet::new();
    for entry in &data.journal_entries {
        unique(&mut ids, &entry.id, "journal entry")?;
        journal_entry_from_record(entry).map_err(|error| invalid("journal entry", error))?;
    }
    let mut ids = HashSet::new();
    for schedule in &data.reminder_schedules {
        unique(&mut ids, &schedule.id, "reminder")?;
        reminder_schedule_from_record(schedule).map_err(|error| invalid("reminder", error))?;
    }
    let mut keys = HashSet::new();
    for occurrence in &data.reminder_occurrences {
        ReminderId::new(occurrence.schedule_id.clone())
            .map_err(|error| invalid("reminder history", error.to_string()))?;
        date(&occurrence.date, "reminder history")?;
        reminder_occurrence_state(&occurrence.status)
            .map_err(|error| invalid("reminder history", error))?;
        unique(
            &mut keys,
            (&occurrence.schedule_id, &occurrence.date),
            "reminder history",
        )?;
    }
    Ok(())
}

fn session(entry: &TimeEntryRecord) -> Result<(), String> {
    identifier(&entry.task_id, "session")?;
    if i64::try_from(entry.accumulated_millis).is_err() {
        return Err(invalid("session", "its duration is out of range"));
    }
    let session = record_to_session(entry).map_err(|error| invalid("session", error))?;
    // Restoring a running clock would count the time the file spent at rest.
    if session.is_running() {
        return Err("Pause or finish the running timer before making a backup".to_owned());
    }
    Ok(())
}

fn unresolved_references(data: &AppData) -> usize {
    let routines: HashSet<&str> = data.tasks.iter().map(|task| task.id.as_str()).collect();
    let plans: HashSet<&str> = data.plans.iter().map(|plan| plan.id.as_str()).collect();
    let sessions: HashSet<&str> = data
        .time_entries
        .iter()
        .map(|entry| entry.id.as_str())
        .collect();
    let passages: HashSet<&str> = data
        .reading_items
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    let schedules: HashSet<&str> = data
        .reminder_schedules
        .iter()
        .map(|schedule| schedule.id.as_str())
        .collect();
    // Timer surfaces use a standalone Plan id where a Routine id would go.
    let activity = |id: &str| routines.contains(id) || plans.contains(id);
    let missing = |set: &HashSet<&str>, id: &Option<String>| {
        id.as_deref().is_some_and(|id| !set.contains(id))
    };

    let mut count = 0;
    count += data
        .plans
        .iter()
        .filter(|plan| missing(&routines, &plan.routine_id))
        .count();
    count += data
        .completions
        .iter()
        .filter(|item| !activity(&item.task_id) || missing(&plans, &item.plan_id))
        .count();
    count += data
        .time_entries
        .iter()
        .filter(|item| !activity(&item.task_id) || missing(&plans, &item.plan_id))
        .count();
    count += data
        .task_daily_memos
        .iter()
        .filter(|memo| !activity(&memo.task_id))
        .count();
    count += data
        .reading_acknowledgements
        .iter()
        .filter(|item| !passages.contains(item.item_id.as_str()))
        .count();
    count += data
        .journal_entries
        .iter()
        .filter(|entry| {
            entry.routine_id.as_deref().is_some_and(|id| !activity(id))
                || missing(&plans, &entry.plan_id)
                || missing(&sessions, &entry.session_id)
        })
        .count();
    count += data
        .reminder_schedules
        .iter()
        .filter(|schedule| {
            let target = schedule.target_id.as_deref().unwrap_or_default();
            match schedule.target_kind.as_str() {
                "routine" => !routines.contains(target),
                "plan" => !plans.contains(target),
                "reading" => !passages.contains(target),
                _ => false,
            }
        })
        .count();
    count += data
        .reminder_occurrences
        .iter()
        .filter(|occurrence| {
            let id = occurrence.schedule_id.as_str();
            // A timed passage has an implied reminder with no stored schedule.
            !schedules.contains(id)
                && !reading_target_id_from_reminder_id(id)
                    .is_some_and(|target| passages.contains(target))
        })
        .count();
    count
}

fn invalid(kind: &str, reason: impl std::fmt::Display) -> String {
    format!("The backup contains an invalid {kind}: {reason}")
}

fn unique<T: std::hash::Hash + Eq>(
    seen: &mut HashSet<T>,
    key: T,
    kind: &str,
) -> Result<(), String> {
    if seen.insert(key) {
        Ok(())
    } else {
        Err(format!("The backup contains a duplicate {kind}"))
    }
}

fn identifier(value: &str, kind: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err(invalid(kind, "its identity is missing"));
    }
    Ok(())
}

fn planned_minutes(value: u32, kind: &str) -> Result<(), String> {
    if (1..=MAX_PLANNED_MINUTES).contains(&value) {
        Ok(())
    } else {
        Err(invalid(kind, "its planned time is out of range"))
    }
}

fn date(value: &str, kind: &str) -> Result<(), String> {
    LocalDate::parse(value)
        .map(|_| ())
        .map_err(|error| invalid(kind, error))
}

fn timestamp(value: &str, kind: &str) -> Result<OffsetDateTime, String> {
    OffsetDateTime::parse(value, &Rfc3339).map_err(|_| invalid(kind, "a timestamp is malformed"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample() -> AppData {
        serde_json::from_value(json!({
            "tasks": [{
                "id": "routine-1", "title": "English", "description": "", "category": "custom",
                "daysOfWeek": ["Mon", "Thu"], "durationMinutes": 60, "scheduledMinute": 1140,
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
                "endedAt": "2026-12-24T00:20:00.000Z", "pausedAt": null,
                "activeStartedAt": null, "accumulatedMillis": 1200000, "minutes": 20
            }],
            "taskDailyMemos": [{
                "id": "memo-1", "taskId": "routine-1", "date": "2026-12-24",
                "text": "note", "updatedAt": "2026-12-24T00:00:00.000Z"
            }],
            "readingItems": [{
                "id": "reading-1", "title": null, "source": null, "originalText": "Hello",
                "translation": "안녕", "scheduleKind": "daily", "daysOfWeek": [],
                "scheduledMinutesAfterMidnight": 480, "position": 0, "isArchived": false,
                "createdAtMillis": 0, "updatedAtMillis": 0
            }],
            "readingAcknowledgements": [
                { "itemId": "reading-1", "date": "2026-12-24", "readAtMillis": 1 }
            ],
            "journalEntries": [{
                "id": "journal-1", "date": "2026-12-24", "text": "일기",
                "routineId": null, "planId": "one-off:1", "sessionId": "session-1",
                "createdAtMillis": 0, "updatedAtMillis": 0
            }],
            "reminderSchedules": [{
                "id": "plan-reminder:one-off:1", "targetKind": "plan", "targetId": "one-off:1",
                "label": null, "startDate": "2026-12-24", "minuteOfDay": 540,
                "ruleKind": "once", "daysOfWeek": [], "isEnabled": true,
                "createdAtMillis": 0, "updatedAtMillis": 0
            }],
            "reminderOccurrences": [{
                "scheduleId": "reading:9:reading-1", "date": "2026-12-24", "status": "delivered",
                "snoozedUntilMillis": null, "deliveredAtMillis": 1, "updatedAtMillis": 1
            }]
        }))
        .unwrap()
    }

    fn settings(value: Value) -> BTreeMap<String, Value> {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn round_trips_every_collection_with_stable_ids() {
        let contents = export(
            sample(),
            settings(json!({ "locale": "ko", "settings.planning.dailyCapacityMinutes": 480 })),
            42,
        )
        .unwrap();
        let backup = parse(&contents).unwrap();
        assert_eq!(backup.data, sample());
        assert_eq!(backup.settings.len(), 2);
        let summary = summarize(&backup);
        assert_eq!((summary.exported_at_millis, summary.sessions), (42, 1));
        assert_eq!(summary.unresolved_references, 0);
    }

    #[test]
    fn never_exports_connection_state_and_refuses_it_on_restore() {
        let contents = export(
            sample(),
            settings(json!({ "integration.googleCalendar.config.v1": { "calendars": [] } })),
            0,
        )
        .unwrap();
        assert!(!contents.contains("googleCalendar"));

        let mut value: Value = serde_json::from_str(&contents).unwrap();
        value["settings"]["integration.googleCalendar.config.v1"] = json!({});
        assert!(parse(&value.to_string()).is_err());
    }

    #[test]
    fn rejects_damaged_foreign_and_newer_files() {
        let contents = export(sample(), BTreeMap::new(), 0).unwrap();
        assert!(parse(&contents[..contents.len() / 2]).is_err());
        assert!(parse("{}").is_err());
        assert!(parse("").is_err());

        let change = |edit: &dyn Fn(&mut Value)| {
            let mut value: Value = serde_json::from_str(&contents).unwrap();
            edit(&mut value);
            parse(&value.to_string())
        };
        assert!(change(&|value| value["version"] = json!(2))
            .unwrap_err()
            .contains("newer"));
        assert!(change(&|value| value["extra"] = json!(1)).is_err());
        assert!(change(&|value| value["data"]["plans"][0]["date"] = json!("2026-02-30")).is_err());
        assert!(change(&|value| value["data"]["plans"][0]["title"] = json!(null)).is_err());
        assert!(change(&|value| value["data"]["tasks"][0]["durationMinutes"] = json!(0)).is_err());
        assert!(change(&|value| {
            let entry = value["data"]["timeEntries"][0].clone();
            value["data"]["timeEntries"]
                .as_array_mut()
                .unwrap()
                .push(entry);
        })
        .is_err());
    }

    #[test]
    fn a_missing_or_unknown_field_is_refused_instead_of_erasing_records() {
        let contents = export(sample(), BTreeMap::new(), 0).unwrap();
        let whole: Value = serde_json::from_str(&contents).unwrap();
        for collection in whole["data"].as_object().unwrap().keys() {
            let mut value = whole.clone();
            value["data"].as_object_mut().unwrap().remove(collection);
            assert!(parse(&value.to_string()).is_err(), "{collection}");
        }
        let mut value = whole.clone();
        let entry = value["data"]["timeEntries"][0].as_object_mut().unwrap();
        entry.remove("accumulatedMillis");
        assert!(parse(&value.to_string()).is_err());
        let mut value = whole;
        value["data"]["plans"][0]["later"] = json!(1);
        assert!(parse(&value.to_string()).is_err());
    }

    #[test]
    fn sessions_the_timer_could_not_load_are_refused() {
        let at = |minute: u32| Some(format!("2026-12-24T00:{minute:02}:00.000Z"));
        let check = |edit: &dyn Fn(&mut TimeEntryRecord)| {
            let mut data = sample();
            edit(&mut data.time_entries[0]);
            export(data, BTreeMap::new(), 0)
        };
        assert!(check(&|entry| {
            entry.ended_at = None;
            entry.paused_at = at(20);
        })
        .is_ok());
        assert!(check(&|entry| {
            entry.ended_at = None;
            entry.paused_at = at(20);
            entry.active_started_at = at(10);
        })
        .is_err());
        assert!(check(&|entry| entry.paused_at = at(10)).is_err());
        assert!(check(&|entry| entry.plan_id = Some(String::new())).is_err());
        assert!(check(&|entry| {
            entry.started_at = "2026-12-24T00:30:00.000Z".to_owned();
        })
        .is_err());
    }

    #[test]
    fn a_running_timer_is_never_frozen_into_a_backup() {
        let mut data = sample();
        data.time_entries[0].ended_at = None;
        data.time_entries[0].active_started_at = Some("2026-12-24T00:00:00.000Z".to_owned());
        assert!(export(data.clone(), BTreeMap::new(), 0).is_err());
        data.time_entries[0].active_started_at = None;
        data.time_entries[0].paused_at = Some("2026-12-24T00:20:00.000Z".to_owned());
        assert!(export(data, BTreeMap::new(), 0).is_ok());
    }

    #[test]
    fn dangling_history_is_kept_and_reported() {
        let mut data = sample();
        data.plans.clear();
        let backup = parse(&export(data.clone(), BTreeMap::new(), 0).unwrap()).unwrap();
        assert_eq!(backup.data, data);
        // completion, session, journal link and reminder
        assert_eq!(summarize(&backup).unresolved_references, 4);
    }

    #[test]
    fn open_ended_routines_and_plans_round_trip_with_explicit_null_targets() {
        let mut data = sample();
        data.tasks[0].duration_minutes = None;
        data.plans[0].baseline_duration_minutes = None;
        let contents = export(data.clone(), BTreeMap::new(), 100).unwrap();
        assert!(contents.contains("\"durationMinutes\": null"));
        assert!(contents.contains("\"baselineDurationMinutes\": null"));
        let restored = parse(&contents).unwrap();
        assert_eq!(restored.data, data);
    }
}
