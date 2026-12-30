//! Persisted record shapes and their validated conversion to domain types.
//!
//! Field names are a stored and exported contract. Keep them stable or add a
//! tested migration.

use frilday_core::{
    JournalEntry, JournalEntryId, JournalEntryInput, LocalDate, ReadingItem, ReadingItemId,
    ReadingItemInput, ReadingSchedule, ReminderClock, ReminderId, ReminderOccurrenceState,
    ReminderRule, ReminderSchedule, ReminderScheduleInput, ReminderTargetKind, Timestamp, Weekday,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskRecord {
    pub id: String,
    pub title: String,
    pub description: String,
    pub category: String,
    pub days_of_week: Vec<String>,
    pub duration_minutes: Option<u32>,
    #[serde(default)]
    pub scheduled_minute: Option<u16>,
    pub start_ymd: Option<String>,
    // The SQLite columns keep their legacy names for on-disk compatibility;
    // the adapter exposes the explicit routine meanings to React.
    pub completion_limit: Option<u32>,
    pub occurrence_limit: Option<u32>,
    pub is_active: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompletionRecord {
    pub task_id: String,
    #[serde(default)]
    pub plan_id: Option<String>,
    pub date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanSourceRecord {
    pub kind: String,
    pub provider_id: Option<String>,
    pub calendar_id: Option<String>,
    pub event_id: Option<String>,
    pub occurrence_id: Option<String>,
    pub availability: String,
}

impl Default for PlanSourceRecord {
    fn default() -> Self {
        Self {
            kind: "local".to_owned(),
            provider_id: None,
            calendar_id: None,
            event_id: None,
            occurrence_id: None,
            availability: "present".to_owned(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanRecord {
    pub id: String,
    pub routine_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    pub date: String,
    pub baseline_duration_minutes: Option<u32>,
    pub duration_override_minutes: Option<u32>,
    #[serde(default)]
    pub scheduled_minute: Option<u16>,
    pub status: String,
    pub moved_to_ymd: Option<String>,
    #[serde(default)]
    pub source: PlanSourceRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TimeEntryRecord {
    pub id: String,
    pub task_id: String,
    #[serde(default)]
    pub plan_id: Option<String>,
    pub date: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    #[serde(default)]
    pub paused_at: Option<String>,
    #[serde(default)]
    pub active_started_at: Option<String>,
    #[serde(default)]
    pub accumulated_millis: u64,
    pub minutes: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskDailyMemoRecord {
    pub id: String,
    pub task_id: String,
    pub date: String,
    pub text: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReadingItemRecord {
    pub id: String,
    pub title: Option<String>,
    pub source: Option<String>,
    pub original_text: String,
    pub translation: Option<String>,
    pub schedule_kind: String,
    pub days_of_week: Vec<String>,
    pub scheduled_minutes_after_midnight: Option<u16>,
    pub position: u32,
    pub is_archived: bool,
    pub created_at_millis: i64,
    pub updated_at_millis: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReadingAcknowledgementRecord {
    pub item_id: String,
    pub date: String,
    pub read_at_millis: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntryRecord {
    pub id: String,
    pub date: String,
    pub text: String,
    pub routine_id: Option<String>,
    pub plan_id: Option<String>,
    pub session_id: Option<String>,
    pub created_at_millis: i64,
    pub updated_at_millis: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReminderScheduleRecord {
    pub id: String,
    pub target_kind: String,
    pub target_id: Option<String>,
    pub label: Option<String>,
    pub start_date: String,
    pub minute_of_day: u16,
    pub rule_kind: String,
    pub days_of_week: Vec<String>,
    pub is_enabled: bool,
    pub created_at_millis: i64,
    pub updated_at_millis: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReminderOccurrenceRecord {
    pub schedule_id: String,
    pub date: String,
    pub status: String,
    pub snoozed_until_millis: Option<i64>,
    pub delivered_at_millis: Option<i64>,
    pub updated_at_millis: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReminderViewRecord {
    pub schedule: ReminderScheduleRecord,
    pub occurrence: ReminderOccurrenceRecord,
    pub delayed: bool,
    pub should_notify: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderOccurrenceRequest {
    pub schedule_id: String,
    pub date: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSnoozeRequest {
    pub schedule_id: String,
    pub date: String,
    pub snoozed_until_millis: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReadingDueRecord {
    pub item: ReadingItemRecord,
    pub is_read: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppData {
    pub tasks: Vec<TaskRecord>,
    pub completions: Vec<CompletionRecord>,
    #[serde(default)]
    pub plans: Vec<PlanRecord>,
    pub time_entries: Vec<TimeEntryRecord>,
    pub task_daily_memos: Vec<TaskDailyMemoRecord>,
    #[serde(default)]
    pub reading_items: Vec<ReadingItemRecord>,
    #[serde(default)]
    pub reading_acknowledgements: Vec<ReadingAcknowledgementRecord>,
    #[serde(default)]
    pub journal_entries: Vec<JournalEntryRecord>,
    #[serde(default)]
    pub reminder_schedules: Vec<ReminderScheduleRecord>,
    #[serde(default)]
    pub reminder_occurrences: Vec<ReminderOccurrenceRecord>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMigrationOutput {
    pub imported: bool,
    pub skipped_existing_data: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskActiveRequest {
    pub task_id: String,
    pub is_active: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionStateRequest {
    pub task_id: String,
    pub date: String,
    pub completed: bool,
    #[serde(default)]
    pub plan_id: Option<String>,
    /// A virtual routine occurrence becomes durable with its first completion.
    pub materialized_plan: Option<PlanRecord>,
    #[serde(default)]
    pub auto_archive: bool,
}

impl CompletionStateRequest {
    pub fn validate_plan(&self, record: &PlanRecord) -> Result<(), String> {
        let plan = crate::commands::plan_from_record(record)?;
        if !plan.is_executable()
            || plan.effective_date().to_string() != self.date
            || record.routine_id.as_ref().unwrap_or(&record.id) != &self.task_id
            || self
                .materialized_plan
                .as_ref()
                .is_some_and(|expected| expected != record)
        {
            return Err("The plan changed before completion".to_owned());
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<(), String> {
        LocalDate::parse(&self.date).map_err(|error| error.to_string())?;
        if !self.completed && (self.auto_archive || self.materialized_plan.is_some()) {
            return Err(
                "Removing a completion cannot create a plan or archive a routine".to_owned(),
            );
        }
        if let Some(plan) = &self.materialized_plan {
            if Some(&plan.id) != self.plan_id.as_ref()
                || plan.routine_id.as_ref() != Some(&self.task_id)
                || plan.date != self.date
                || plan.status != "planned"
                || plan.source.kind != "local"
            {
                return Err("Completion and routine occurrence do not match".to_owned());
            }
            crate::commands::validate_plan_record(plan)?;
        }
        Ok(())
    }
}

pub fn plan_reminder_id(plan_id: &str) -> String {
    format!("plan-reminder:{plan_id}")
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanReminderRequest {
    /// Omitted when moving a plan. Only move an already enabled reminder.
    pub enabled: Option<bool>,
    pub label: Option<String>,
    pub date: String,
    pub current_minute_of_day: u16,
    pub now_millis: i64,
}

impl PlanReminderRequest {
    pub fn for_plan(
        &self,
        plan: &PlanRecord,
        enabled_label: Option<String>,
    ) -> Result<Option<ReminderScheduleRecord>, String> {
        if !self.enabled.unwrap_or(enabled_label.is_some()) {
            return Ok(None);
        }
        let schedule = ReminderSchedule::upcoming_plan(
            ReminderId::new(plan_reminder_id(&plan.id)).map_err(|error| error.to_string())?,
            &crate::commands::plan_from_record(plan)?,
            self.label
                .clone()
                .or(enabled_label.filter(|_| self.enabled.is_none())),
            ReminderClock {
                date: LocalDate::parse(&self.date).map_err(|error| error.to_string())?,
                minute_of_day: self.current_minute_of_day,
                now: Timestamp::from_unix_millis(self.now_millis),
            },
        )
        .map_err(|error| error.to_string())?;
        Ok(schedule.as_ref().map(reminder_schedule_to_record))
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingRequest {
    pub key: String,
    pub value: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataRequest {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingArchiveRequest {
    pub item_id: String,
    pub is_archived: bool,
    pub updated_at_millis: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingOrderRequest {
    pub item_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingAcknowledgementRequest {
    pub item_id: String,
    pub date: String,
    pub is_read: bool,
    pub read_at_millis: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntryDeleteRequest {
    pub entry_id: String,
}

pub fn journal_entry_from_record(record: &JournalEntryRecord) -> Result<JournalEntry, String> {
    let id = JournalEntryId::new(record.id.clone()).map_err(|error| error.to_string())?;
    let date = LocalDate::parse(&record.date).map_err(|error| error.to_string())?;
    JournalEntry::new(JournalEntryInput {
        id,
        date,
        text: record.text.clone(),
        routine_id: record.routine_id.clone(),
        plan_id: record.plan_id.clone(),
        session_id: record.session_id.clone(),
        created_at: Timestamp::from_unix_millis(record.created_at_millis),
        updated_at: Timestamp::from_unix_millis(record.updated_at_millis),
    })
    .map_err(|error| error.to_string())
}

pub fn journal_entry_to_record(entry: &JournalEntry) -> JournalEntryRecord {
    JournalEntryRecord {
        id: entry.id().to_string(),
        date: entry.date().to_string(),
        text: entry.text().to_owned(),
        routine_id: entry.routine_id().map(str::to_owned),
        plan_id: entry.plan_id().map(str::to_owned),
        session_id: entry.session_id().map(str::to_owned),
        created_at_millis: entry.created_at().unix_millis(),
        updated_at_millis: entry.updated_at().unix_millis(),
    }
}

pub fn reminder_schedule_from_record(
    record: &ReminderScheduleRecord,
) -> Result<ReminderSchedule, String> {
    let id = ReminderId::new(record.id.clone()).map_err(|error| error.to_string())?;
    let target_kind = match record.target_kind.as_str() {
        "routine" => ReminderTargetKind::Routine,
        "plan" => ReminderTargetKind::Plan,
        "reading" => ReminderTargetKind::Reading,
        "review" => ReminderTargetKind::Review,
        "custom" => ReminderTargetKind::Custom,
        _ => return Err("Reminder target type is invalid".to_owned()),
    };
    let start_date = LocalDate::parse(&record.start_date).map_err(|error| error.to_string())?;
    let rule = match record.rule_kind.as_str() {
        "once" => ReminderRule::Once,
        "daily" => ReminderRule::Daily,
        "weekdays" => ReminderRule::Weekdays(
            record
                .days_of_week
                .iter()
                .map(|day| weekday_from_record(day))
                .collect::<Result<Vec<_>, _>>()?,
        ),
        _ => return Err("Reminder recurrence type is invalid".to_owned()),
    };
    ReminderSchedule::new(ReminderScheduleInput {
        id,
        target_kind,
        target_id: record.target_id.clone(),
        label: record.label.clone(),
        start_date,
        minute_of_day: record.minute_of_day,
        rule,
        enabled: record.is_enabled,
        created_at: Timestamp::from_unix_millis(record.created_at_millis),
        updated_at: Timestamp::from_unix_millis(record.updated_at_millis),
    })
    .map_err(|error| error.to_string())
}

pub fn reminder_schedule_to_record(schedule: &ReminderSchedule) -> ReminderScheduleRecord {
    ReminderScheduleRecord {
        id: schedule.id().to_string(),
        target_kind: match schedule.target_kind() {
            ReminderTargetKind::Routine => "routine",
            ReminderTargetKind::Plan => "plan",
            ReminderTargetKind::Reading => "reading",
            ReminderTargetKind::Review => "review",
            ReminderTargetKind::Custom => "custom",
        }
        .to_owned(),
        target_id: schedule.target_id().map(str::to_owned),
        label: schedule.label().map(str::to_owned),
        start_date: schedule.start_date().to_string(),
        minute_of_day: schedule.minute_of_day(),
        rule_kind: match schedule.rule() {
            ReminderRule::Once => "once",
            ReminderRule::Daily => "daily",
            ReminderRule::Weekdays(_) => "weekdays",
        }
        .to_owned(),
        days_of_week: match schedule.rule() {
            ReminderRule::Weekdays(days) => days
                .iter()
                .copied()
                .map(weekday_to_record)
                .map(str::to_owned)
                .collect(),
            _ => Vec::new(),
        },
        is_enabled: schedule.is_enabled(),
        created_at_millis: schedule.created_at().unix_millis(),
        updated_at_millis: schedule.updated_at().unix_millis(),
    }
}

pub fn reading_reminder_schedule_record(
    item: &ReadingItem,
    start_date: LocalDate,
    enabled: bool,
) -> Result<ReminderScheduleRecord, String> {
    let target_id = item.id().to_string();
    let rule = match item.schedule() {
        ReadingSchedule::Daily => ReminderRule::Daily,
        ReadingSchedule::Weekdays(days) => ReminderRule::Weekdays(days.clone()),
    };
    let schedule = ReminderSchedule::new(ReminderScheduleInput {
        id: ReminderId::new(format!("reading:{}:{target_id}", target_id.len()))
            .map_err(|error| error.to_string())?,
        target_kind: ReminderTargetKind::Reading,
        target_id: Some(target_id),
        label: None,
        start_date,
        minute_of_day: item
            .scheduled_minutes_after_midnight()
            .ok_or_else(|| "Reading reminder has no scheduled time".to_owned())?,
        rule,
        enabled,
        created_at: item.created_at(),
        updated_at: item.updated_at(),
    })
    .map_err(|error| error.to_string())?;
    Ok(reminder_schedule_to_record(&schedule))
}

pub fn reading_target_id_from_reminder_id(schedule_id: &str) -> Option<&str> {
    let remainder = schedule_id.strip_prefix("reading:")?;
    let (length, target_id) = remainder.split_once(':')?;
    (length.parse::<usize>().ok()? == target_id.len()).then_some(target_id)
}

pub fn reminder_occurrence_state(value: &str) -> Result<ReminderOccurrenceState, String> {
    match value {
        "scheduled" => Ok(ReminderOccurrenceState::Scheduled),
        "claimed" => Ok(ReminderOccurrenceState::Claimed),
        "delivered" => Ok(ReminderOccurrenceState::Delivered),
        "delayed" => Ok(ReminderOccurrenceState::DeliveredDelayed),
        "missed" => Ok(ReminderOccurrenceState::Missed),
        "permissionDenied" => Ok(ReminderOccurrenceState::PermissionDenied),
        "cancelled" => Ok(ReminderOccurrenceState::Cancelled),
        _ => Err("Reminder occurrence state is invalid".to_owned()),
    }
}

pub fn reading_item_from_record(record: &ReadingItemRecord) -> Result<ReadingItem, String> {
    let id = ReadingItemId::new(record.id.clone()).map_err(|error| error.to_string())?;
    let schedule = match record.schedule_kind.as_str() {
        "daily" => ReadingSchedule::Daily,
        "weekdays" => ReadingSchedule::weekdays(
            record
                .days_of_week
                .iter()
                .map(|day| weekday_from_record(day))
                .collect::<Result<Vec<_>, _>>()?,
        )
        .map_err(|error| error.to_string())?,
        _ => return Err("Reading recurrence type is invalid".to_owned()),
    };
    ReadingItem::new(ReadingItemInput {
        id,
        title: record.title.clone(),
        source: record.source.clone(),
        original_text: record.original_text.clone(),
        translation: record.translation.clone(),
        schedule,
        scheduled_minutes_after_midnight: record.scheduled_minutes_after_midnight,
        position: record.position,
        archived: record.is_archived,
        created_at: Timestamp::from_unix_millis(record.created_at_millis),
        updated_at: Timestamp::from_unix_millis(record.updated_at_millis),
    })
    .map_err(|error| error.to_string())
}

pub fn weekday_from_record(value: &str) -> Result<Weekday, String> {
    match value {
        "Mon" => Ok(Weekday::Mon),
        "Tue" => Ok(Weekday::Tue),
        "Wed" => Ok(Weekday::Wed),
        "Thu" => Ok(Weekday::Thu),
        "Fri" => Ok(Weekday::Fri),
        "Sat" => Ok(Weekday::Sat),
        "Sun" => Ok(Weekday::Sun),
        _ => Err("Reading weekday is invalid".to_owned()),
    }
}

pub fn weekday_to_record(value: Weekday) -> &'static str {
    match value {
        Weekday::Mon => "Mon",
        Weekday::Tue => "Tue",
        Weekday::Wed => "Wed",
        Weekday::Thu => "Thu",
        Weekday::Fri => "Fri",
        Weekday::Sat => "Sat",
        Weekday::Sun => "Sun",
    }
}

pub fn reading_item_to_record(item: &ReadingItem) -> ReadingItemRecord {
    ReadingItemRecord {
        id: item.id().to_string(),
        title: item.title().map(str::to_owned),
        source: item.source().map(str::to_owned),
        original_text: item.original_text().to_owned(),
        translation: item.translation().map(str::to_owned),
        schedule_kind: match item.schedule() {
            ReadingSchedule::Daily => "daily".to_owned(),
            ReadingSchedule::Weekdays(_) => "weekdays".to_owned(),
        },
        days_of_week: item
            .schedule()
            .weekdays_list()
            .iter()
            .copied()
            .map(weekday_to_record)
            .map(str::to_owned)
            .collect(),
        scheduled_minutes_after_midnight: item.scheduled_minutes_after_midnight(),
        position: item.position(),
        is_archived: item.is_archived(),
        created_at_millis: item.created_at().unix_millis(),
        updated_at_millis: item.updated_at().unix_millis(),
    }
}
