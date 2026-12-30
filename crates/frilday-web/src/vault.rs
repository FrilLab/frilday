//! In-memory application state with the desktop command names and semantics.

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
};

use frilday_contract::{
    backup::{self, EXPORTED_SETTING_KEYS},
    commands, ics,
    records::*,
    sessions::{self, SessionAction},
};
use frilday_core::{
    JournalEntryId, LocalDate, ReadingAcknowledgement, ReadingItemId, ReminderDueState, ReminderId,
    ReminderOccurrenceState, Timestamp,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};

const STATE_VERSION: u32 = 1;
const LATE_WINDOW_MINUTES: u16 = 5;
const CLAIM_TIMEOUT_MILLIS: i64 = 60_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct State {
    version: u32,
    data: AppData,
    settings: BTreeMap<String, Value>,
    meta: BTreeMap<String, String>,
    timer_target_notifications: BTreeSet<String>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            version: STATE_VERSION,
            data: AppData {
                tasks: Vec::new(),
                completions: Vec::new(),
                plans: Vec::new(),
                time_entries: Vec::new(),
                task_daily_memos: Vec::new(),
                reading_items: Vec::new(),
                reading_acknowledgements: Vec::new(),
                journal_entries: Vec::new(),
                reminder_schedules: Vec::new(),
                reminder_occurrences: Vec::new(),
            },
            settings: BTreeMap::new(),
            meta: BTreeMap::new(),
            timer_target_notifications: BTreeSet::new(),
        }
    }
}

#[derive(Debug)]
pub struct Vault {
    state: State,
    dirty: bool,
}

impl Vault {
    pub fn open(state: Option<&str>) -> Result<Self, String> {
        let state = match state {
            None => State::default(),
            Some(state) => {
                let state: State = serde_json::from_str(state)
                    .map_err(|error| format!("Stored data could not be read: {error}"))?;
                if state.version != STATE_VERSION {
                    return Err("Stored data was made by another FrilDay version".to_owned());
                }
                state
            }
        };
        Ok(Self {
            state,
            dirty: false,
        })
    }

    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    pub fn snapshot(&mut self) -> Result<String, String> {
        let snapshot = serde_json::to_string(&self.state)
            .map_err(|error| format!("Failed to encode stored data: {error}"))?;
        self.dirty = false;
        Ok(snapshot)
    }

    pub fn dispatch(&mut self, command: &str, payload: &str) -> Result<String, String> {
        let payload: Value = serde_json::from_str(payload)
            .map_err(|error| format!("The command payload is invalid: {error}"))?;
        // Work on a copy so an error part way through leaves nothing behind.
        let mut next = self.state.clone();
        let output = run(&mut next, command, payload)?;
        if next != self.state {
            self.state = next;
            self.dirty = true;
        }
        Ok(output.to_string())
    }
}

fn arg<T: DeserializeOwned>(payload: &Value, name: &str) -> Result<T, String> {
    serde_json::from_value(payload.get(name).cloned().unwrap_or(Value::Null))
        .map_err(|error| format!("The command argument {name} is invalid: {error}"))
}

fn out(value: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| format!("Failed to encode a result: {error}"))
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn upsert<T>(items: &mut Vec<T>, item: T, same: impl Fn(&T) -> bool) {
    match items.iter_mut().find(|candidate| same(candidate)) {
        Some(existing) => *existing = item,
        None => items.push(item),
    }
}

fn run(state: &mut State, command: &str, payload: Value) -> Result<Value, String> {
    macro_rules! core {
        ($command:ident) => {
            out(commands::$command(arg(&payload, "request")?)?)
        };
    }

    match command {
        "core_visible_schedule" => core!(core_visible_schedule),
        "core_virtual_plan_exists" => core!(core_virtual_plan_exists),
        "core_toggle_completion" => core!(core_toggle_completion),
        "core_statistics" => core!(core_statistics),
        "core_review" => core!(core_review),
        "core_routine_analytics" => core!(core_routine_analytics),
        "core_routines_comparison" => core!(core_routines_comparison),
        "core_time_totals" => core!(core_time_totals),
        "core_running_task_id" => core!(core_running_task_id),
        "core_start_timer" => core!(core_start_timer),
        "core_stop_timer" => core!(core_stop_timer),
        "core_pause_timer" => core!(core_pause_timer),
        "core_resume_timer" => core!(core_resume_timer),
        "core_target_reached" => core!(core_target_reached),
        "core_shorten_session" => out(sessions::core_shorten_session(arg(&payload, "request")?)?),
        "initialize_app_database" => Ok(Value::Null),
        "load_app_data" => out(sorted(state.data.clone())),
        "preview_readable_backup" => {
            let contents: String = arg(&payload, "contents")?;
            out(backup::summarize(&backup::parse(&contents)?))
        }
        "export_readable_backup" => export(state, &payload),
        "ics_preview_import" => out(ics::preview_import(
            &state.data,
            &arg(&payload, "request")?,
        )?),
        "ics_commit_import" => {
            let (plans, result) = ics::commit_import(&state.data, &arg(&payload, "request")?)?;
            for plan in plans {
                let id = plan.id.clone();
                upsert(&mut state.data.plans, plan, |item| item.id == id);
            }
            out(result)
        }
        "get_setting" => {
            let key: String = arg(&payload, "key")?;
            out(state.settings.get(&key))
        }
        "get_migration_marker" => {
            let key: String = arg(&payload, "key")?;
            out(state.meta.get(&key))
        }
        "get_reading_due" => {
            let date: String = arg(&payload, "date")?;
            out(reading_due(&state.data, parse_date(&date)?)?)
        }
        "list_reminders_for_date" => reminders(state, &payload, false),
        "reconcile_today_reminders" => reminders(state, &payload, true),
        "desktop_session_start" => {
            let request = arg(&payload, "request")?;
            apply_session(state, |data| sessions::start(data, &request))
        }
        "desktop_session_pause" => control_session(state, SessionAction::Pause, &payload),
        "desktop_session_resume" => control_session(state, SessionAction::Resume, &payload),
        "desktop_session_finish" => control_session(state, SessionAction::Finish, &payload),
        "desktop_session_shorten" => {
            let request: sessions::DesktopShortenSessionRequest = arg(&payload, "request")?;
            let now = request
                .timestamp_iso
                .clone()
                .ok_or("The time of the change is missing")?;
            apply_session(state, |data| sessions::shorten(data, &request, &now))
        }
        "claim_timer_target_notification" => {
            let session_id: String = arg(&payload, "sessionId")?;
            out(state.timer_target_notifications.insert(session_id))
        }
        _ => mutate(state, command, &payload).map(|()| Value::Null),
    }
}

fn control_session(
    state: &mut State,
    action: SessionAction,
    payload: &Value,
) -> Result<Value, String> {
    let request: sessions::DesktopSessionControlRequest = arg(payload, "request")?;
    let now = request
        .timestamp_iso
        .clone()
        .ok_or("The time of the change is missing")?;
    apply_session(state, |data| {
        sessions::control(data, action, &request, &now)
    })
}

/// Timer changes start from the stored Sessions, never from a list a window
/// sends, so a window that fell behind cannot undo newer time.
fn apply_session(
    state: &mut State,
    change: impl FnOnce(AppData) -> Result<sessions::DesktopSessionMutationOutput, String>,
) -> Result<Value, String> {
    let output = change(sorted(state.data.clone()))?;
    if output.changed {
        state.data.time_entries.clone_from(&output.time_entries);
    }
    out(output)
}

fn set_task_activity(data: &mut AppData, task_id: &str, active: bool) -> Result<(), String> {
    let unavailable = "Routine is missing or still has an open timer";
    if !active
        && data
            .time_entries
            .iter()
            .any(|entry| entry.task_id == task_id && entry.ended_at.is_none())
    {
        return Err(unavailable.to_owned());
    }
    data.tasks
        .iter_mut()
        .find(|item| item.id == task_id)
        .ok_or(unavailable)?
        .is_active = active;
    Ok(())
}

fn ensure_editable_plan(data: &AppData, id: &str) -> Result<(), String> {
    let Some(plan) = data.plans.iter().find(|item| item.id == id) else {
        return Ok(());
    };
    let matches = |plan_id: Option<&str>, task: &str, date: &str| {
        plan_id == Some(id)
            || (plan_id.is_none()
                && plan.routine_id.as_deref() == Some(task)
                && (date == plan.date || Some(date) == plan.moved_to_ymd.as_deref()))
    };
    if data
        .time_entries
        .iter()
        .any(|entry| matches(entry.plan_id.as_deref(), &entry.task_id, &entry.date))
        || data
            .completions
            .iter()
            .any(|entry| matches(entry.plan_id.as_deref(), &entry.task_id, &entry.date))
    {
        return Err("Cannot edit a plan with recorded activity".to_owned());
    }
    Ok(())
}

fn insert_plan(data: &mut AppData, plan: PlanRecord) -> Result<(), String> {
    commands::validate_plan_record(&plan)?;
    if plan.routine_id.is_some()
        && data.plans.iter().any(|item| {
            item.id != plan.id && item.routine_id == plan.routine_id && item.date == plan.date
        })
    {
        return Err("This routine already has a plan on that date".to_owned());
    }
    let id = plan.id.clone();
    upsert(&mut data.plans, plan, |item| item.id == id);
    Ok(())
}

fn set_completion(data: &mut AppData, request: CompletionStateRequest) -> Result<(), String> {
    request.validate()?;
    if let Some(plan) = &request.materialized_plan {
        if !data.plans.iter().any(|item| item.id == plan.id) {
            insert_plan(data, plan.clone())?;
        }
    }
    data.completions
        .retain(|item| item.task_id != request.task_id || item.date != request.date);
    if request.completed {
        if let Some(id) = &request.plan_id {
            let plan = data
                .plans
                .iter()
                .find(|item| item.id == *id)
                .ok_or("The plan no longer exists")?;
            request.validate_plan(plan)?;
        }
        if request.auto_archive {
            set_task_activity(data, &request.task_id, false)?;
        }
        data.completions.push(CompletionRecord {
            task_id: request.task_id,
            plan_id: request.plan_id,
            date: request.date,
        });
    }
    Ok(())
}

fn mutate(state: &mut State, command: &str, payload: &Value) -> Result<(), String> {
    let data = &mut state.data;
    match command {
        "restore_readable_backup" => {
            let contents: String = arg(payload, "contents")?;
            let backup = backup::parse(&contents)?;
            if backup::has_unfinished_session(data) {
                return Err("Finish the current timer before restoring a backup".to_owned());
            }
            *data = backup.data;
            state
                .settings
                .retain(|key, _| !EXPORTED_SETTING_KEYS.contains(&key.as_str()));
            state.settings.extend(backup.settings);
        }
        "set_setting" => {
            let request: SettingRequest = arg(payload, "request")?;
            state.settings.insert(request.key, request.value);
        }
        "set_migration_marker" => {
            let request: MetadataRequest = arg(payload, "request")?;
            state.meta.insert(request.key, request.value);
        }
        "save_task" => {
            let task: TaskRecord = arg(payload, "task")?;
            commands::validate_task_record(&task)?;
            let id = task.id.clone();
            upsert(&mut data.tasks, task, |item| item.id == id);
        }
        "set_task_active" => {
            let request: TaskActiveRequest = arg(payload, "request")?;
            set_task_activity(data, &request.task_id, request.is_active)?;
        }
        "delete_task" => {
            let task_id: String = arg(payload, "taskId")?;
            data.completions.retain(|item| item.task_id != task_id);
            data.time_entries.retain(|item| item.task_id != task_id);
            data.plans
                .retain(|item| item.routine_id.as_ref() != Some(&task_id));
            data.tasks.retain(|item| item.id != task_id);
        }
        "save_plan" => {
            let plan: PlanRecord = arg(payload, "plan")?;
            ensure_editable_plan(data, &plan.id)?;
            if let Some(request) = arg::<Option<PlanReminderRequest>>(payload, "reminder")? {
                let id = plan_reminder_id(&plan.id);
                let enabled_label = data
                    .reminder_schedules
                    .iter()
                    .find(|schedule| schedule.id == id && schedule.is_enabled)
                    .map(|schedule| schedule.label.clone().unwrap_or_default());
                if let Some(schedule) = request.for_plan(&plan, enabled_label)? {
                    reschedule_reminder(
                        data,
                        &schedule,
                        &request.date,
                        request.current_minute_of_day,
                    )?;
                } else {
                    disable_reminder(data, &id, None);
                }
            }
            insert_plan(data, plan)?;
        }
        "delete_plan" => {
            let plan_id: String = arg(payload, "planId")?;
            ensure_editable_plan(data, &plan_id)?;
            disable_reminder(data, &plan_reminder_id(&plan_id), None);
            data.plans.retain(|item| item.id != plan_id);
        }
        "set_completion" => set_completion(data, arg(payload, "request")?)?,
        "save_task_daily_memo" => {
            let mut memo: TaskDailyMemoRecord = arg(payload, "memo")?;
            if let Some(existing) = data
                .task_daily_memos
                .iter()
                .find(|item| item.task_id == memo.task_id && item.date == memo.date)
            {
                memo.id.clone_from(&existing.id);
            }
            parse_date(&memo.date)?;
            data.task_daily_memos
                .retain(|item| item.task_id != memo.task_id || item.date != memo.date);
            if !memo.text.trim().is_empty() {
                data.task_daily_memos.push(memo);
            }
        }
        "save_journal_entry" => {
            let entry: JournalEntryRecord = arg(payload, "entry")?;
            let mut entry = journal_entry_to_record(&journal_entry_from_record(&entry)?);
            if let Some(existing) = data.journal_entries.iter().find(|item| item.id == entry.id) {
                entry.created_at_millis = existing.created_at_millis;
            }
            let id = entry.id.clone();
            upsert(&mut data.journal_entries, entry, |item| item.id == id);
        }
        "delete_journal_entry" => {
            let request: JournalEntryDeleteRequest = arg(payload, "request")?;
            let id = JournalEntryId::new(request.entry_id).map_err(text)?;
            data.journal_entries.retain(|item| item.id != id.as_str());
        }
        "save_reading_item" => save_reading_item(data, arg(payload, "item")?)?,
        "archive_reading_item" => {
            let request: ReadingArchiveRequest = arg(payload, "request")?;
            let record = find_reading_item(data, &request.item_id)?;
            let updated = reading_item_from_record(record)?.with_archive_state(
                request.is_archived,
                Timestamp::from_unix_millis(request.updated_at_millis),
            );
            save_reading_item(data, reading_item_to_record(&updated))?;
        }
        "reorder_reading_items" => reorder_reading_items(data, arg(payload, "request")?)?,
        "set_reading_acknowledgement" => {
            set_reading_acknowledgement(data, arg(payload, "request")?)?
        }
        "save_reminder_schedule" => {
            let schedule: ReminderScheduleRecord = arg(payload, "schedule")?;
            let date: String = arg(payload, "date")?;
            let current_minute: u16 = arg(payload, "currentMinuteOfDay")?;
            reschedule_reminder(data, &schedule, &date, current_minute)?;
        }
        "cancel_reminder_schedule" => cancel_reminder(data, arg(payload, "request")?)?,
        "snooze_reminder_occurrence" => {
            let request: ReminderSnoozeRequest = arg(payload, "request")?;
            let occurrence = data
                .reminder_occurrences
                .iter_mut()
                .find(|item| {
                    item.schedule_id == request.schedule_id
                        && item.date == request.date
                        && item.status != "cancelled"
                })
                .ok_or("Reminder occurrence was not found or was cancelled")?;
            occurrence.status = "scheduled".to_owned();
            occurrence.snoozed_until_millis = Some(request.snoozed_until_millis);
            occurrence.delivered_at_millis = None;
            occurrence.updated_at_millis = request.snoozed_until_millis;
        }
        "complete_reminder_notification" => {
            let request: ReminderOccurrenceRequest = arg(payload, "request")?;
            let granted: bool = arg(payload, "permissionGranted")?;
            let delayed: bool = arg(payload, "delayed")?;
            let now: i64 = arg(payload, "nowMillis")?;
            let occurrence = data
                .reminder_occurrences
                .iter_mut()
                .find(|item| {
                    item.schedule_id == request.schedule_id
                        && item.date == request.date
                        && item.status == "claimed"
                })
                .ok_or("Reminder was no longer awaiting notification")?;
            occurrence.status = match (granted, delayed) {
                (true, true) => "delayed",
                (true, false) => "delivered",
                (false, _) => "permissionDenied",
            }
            .to_owned();
            occurrence.delivered_at_millis = granted.then_some(now);
            occurrence.updated_at_millis = now;
        }
        _ => return Err(format!("{command} is not available on this device")),
    }
    Ok(())
}

fn export(state: &State, payload: &Value) -> Result<Value, String> {
    let settings = state
        .settings
        .iter()
        .filter(|(key, _)| EXPORTED_SETTING_KEYS.contains(&key.as_str()))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let contents = backup::export(
        sorted(state.data.clone()),
        settings,
        arg(payload, "nowMillis")?,
    )?;
    Ok(json!({
        "summary": backup::summarize(&backup::parse(&contents)?),
        "contents": contents,
    }))
}

/// The same collection order as the desktop queries.
fn sorted(mut data: AppData) -> AppData {
    data.tasks
        .sort_by_key(|item| Reverse(item.created_at.clone()));
    data.completions
        .sort_by_key(|item| (Reverse(item.date.clone()), item.task_id.clone()));
    data.plans
        .sort_by_key(|item| (item.date.clone(), item.id.clone()));
    data.time_entries
        .sort_by_key(|item| Reverse(item.started_at.clone()));
    data.task_daily_memos
        .sort_by_key(|item| Reverse(item.updated_at.clone()));
    data.reading_items
        .sort_by_key(|item| (item.is_archived, item.position, item.id.clone()));
    data.reading_acknowledgements
        .sort_by_key(|item| (Reverse(item.date.clone()), item.item_id.clone()));
    data.journal_entries.sort_by_key(|item| {
        (
            Reverse(item.date.clone()),
            Reverse(item.created_at_millis),
            item.id.clone(),
        )
    });
    data.reminder_schedules
        .sort_by_key(|item| (item.start_date.clone(), item.minute_of_day, item.id.clone()));
    data.reminder_occurrences
        .sort_by_key(|item| (Reverse(item.date.clone()), item.schedule_id.clone()));
    data
}

fn parse_date(value: &str) -> Result<LocalDate, String> {
    LocalDate::parse(value).map_err(text)
}

fn find_reading_item<'a>(data: &'a AppData, id: &str) -> Result<&'a ReadingItemRecord, String> {
    data.reading_items
        .iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "Reading item was not found".to_owned())
}

fn save_reading_item(data: &mut AppData, item: ReadingItemRecord) -> Result<(), String> {
    let mut item = reading_item_to_record(&reading_item_from_record(&item)?);
    let existing = data
        .reading_items
        .iter()
        .find(|candidate| candidate.id == item.id);
    if !item.is_archived && existing.is_none_or(|existing| existing.is_archived) {
        item.position = data
            .reading_items
            .iter()
            .filter(|candidate| !candidate.is_archived)
            .map(|candidate| candidate.position)
            .max()
            .map_or(Some(0), |position| position.checked_add(1))
            .ok_or("Reading order exceeds the supported item count")?;
    }
    if let Some(existing) = existing {
        item.created_at_millis = existing.created_at_millis;
    }
    let id = item.id.clone();
    upsert(&mut data.reading_items, item, |candidate| {
        candidate.id == id
    });
    Ok(())
}

fn reorder_reading_items(data: &mut AppData, request: ReadingOrderRequest) -> Result<(), String> {
    let ids = request
        .item_ids
        .iter()
        .map(|id| ReadingItemId::new(id.clone()).map_err(text))
        .collect::<Result<Vec<_>, _>>()?;
    let positions = frilday_core::reindex_reading_items(&ids).map_err(text)?;
    let mut active: Vec<&str> = data
        .reading_items
        .iter()
        .filter(|item| !item.is_archived)
        .map(|item| item.id.as_str())
        .collect();
    let mut requested: Vec<&str> = request.item_ids.iter().map(String::as_str).collect();
    active.sort_unstable();
    requested.sort_unstable();
    if active != requested {
        return Err("Reading order must contain each active item exactly once".to_owned());
    }
    for (id, position) in positions {
        if let Some(item) = data
            .reading_items
            .iter_mut()
            .find(|item| item.id == id.as_str())
        {
            item.position = position;
        }
    }
    Ok(())
}

fn acknowledgements(data: &AppData) -> Result<Vec<ReadingAcknowledgement>, String> {
    data.reading_acknowledgements
        .iter()
        .map(|record| {
            Ok(ReadingAcknowledgement::new(
                ReadingItemId::new(record.item_id.clone()).map_err(text)?,
                parse_date(&record.date)?,
                record.read_at_millis.map(Timestamp::from_unix_millis),
            ))
        })
        .collect()
}

fn reading_due(data: &AppData, date: LocalDate) -> Result<Vec<ReadingDueRecord>, String> {
    let items = data
        .reading_items
        .iter()
        .map(reading_item_from_record)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(
        frilday_core::reading_due_on_date(&items, &acknowledgements(data)?, date)
            .into_iter()
            .map(|due| ReadingDueRecord {
                item: reading_item_to_record(due.item),
                is_read: due.is_read,
            })
            .collect(),
    )
}

fn set_reading_acknowledgement(
    data: &mut AppData,
    request: ReadingAcknowledgementRequest,
) -> Result<(), String> {
    let date = parse_date(&request.date)?;
    let item = reading_item_from_record(find_reading_item(data, &request.item_id)?)?;
    let existing = acknowledgements(data)?
        .into_iter()
        .find(|entry| entry.item_id() == item.id() && entry.date() == date);
    let next = frilday_core::set_reading_status(
        &item,
        existing.as_ref(),
        date,
        request.is_read,
        Timestamp::from_unix_millis(request.read_at_millis),
    )
    .map_err(text)?;
    if next.is_none() && request.is_read {
        return Ok(());
    }
    data.reading_acknowledgements
        .retain(|entry| entry.item_id != request.item_id || entry.date != request.date);
    if let Some(next) = next {
        data.reading_acknowledgements
            .push(ReadingAcknowledgementRecord {
                item_id: next.item_id().to_string(),
                date: next.date().to_string(),
                read_at_millis: next.read_at().map(Timestamp::unix_millis),
            });
    }
    Ok(())
}

fn reschedule_reminder(
    data: &mut AppData,
    schedule: &ReminderScheduleRecord,
    date: &str,
    current_minute: u16,
) -> Result<(), String> {
    parse_date(date)?;
    save_reminder_schedule(data, schedule)?;
    // While its time is still ahead today, an earlier outcome today
    // must not silence it. Other days keep their history.
    let reopened = schedule.is_enabled && schedule.minute_of_day > current_minute;
    data.reminder_occurrences.retain(|item| {
        item.schedule_id != schedule.id
            || !(matches!(item.status.as_str(), "scheduled" | "claimed")
                || reopened && item.date == date)
    });
    Ok(())
}

fn save_reminder_schedule(
    data: &mut AppData,
    schedule: &ReminderScheduleRecord,
) -> Result<(), String> {
    let mut schedule = reminder_schedule_to_record(&reminder_schedule_from_record(schedule)?);
    if let Some(existing) = data
        .reminder_schedules
        .iter()
        .find(|item| item.id == schedule.id)
    {
        schedule.created_at_millis = existing.created_at_millis;
    }
    let id = schedule.id.clone();
    upsert(&mut data.reminder_schedules, schedule, |item| item.id == id);
    Ok(())
}

fn cancel_reminder(data: &mut AppData, request: ReminderOccurrenceRequest) -> Result<(), String> {
    let id = ReminderId::new(request.schedule_id.clone()).map_err(text)?;
    let date = parse_date(&request.date)?;
    if !data
        .reminder_schedules
        .iter()
        .any(|item| item.id == id.as_str())
    {
        // Turning off an implied reading reminder needs a stored override.
        let item = reading_target_id_from_reminder_id(id.as_str())
            .and_then(|target| data.reading_items.iter().find(|item| item.id == target));
        if let Some(item) = item {
            let disabled =
                reading_reminder_schedule_record(&reading_item_from_record(item)?, date, false)?;
            if disabled.id == request.schedule_id {
                save_reminder_schedule(data, &disabled)?;
            }
        }
    }
    disable_reminder(data, &request.schedule_id, Some(&request.date));
    Ok(())
}

fn disable_reminder(data: &mut AppData, id: &str, date: Option<&str>) {
    for schedule in &mut data.reminder_schedules {
        if schedule.id == id {
            schedule.is_enabled = false;
        }
    }
    for occurrence in &mut data.reminder_occurrences {
        if occurrence.schedule_id == id
            && date.is_none_or(|value| occurrence.date == value)
            && matches!(occurrence.status.as_str(), "scheduled" | "claimed")
        {
            occurrence.status = "cancelled".to_owned();
        }
    }
}

/// Stored schedules plus the implied one of each unread timed passage.
fn schedules_for_date(
    data: &AppData,
    date: LocalDate,
) -> Result<Vec<ReminderScheduleRecord>, String> {
    let mut schedules = sorted(data.clone()).reminder_schedules;
    for due in reading_due(data, date)? {
        if due.is_read
            || due.item.scheduled_minutes_after_midnight.is_none()
            || schedules.iter().any(|schedule| {
                schedule.target_kind == "reading"
                    && schedule.target_id.as_deref() == Some(due.item.id.as_str())
            })
        {
            continue;
        }
        schedules.push(reading_reminder_schedule_record(
            &reading_item_from_record(&due.item)?,
            date,
            true,
        )?);
    }
    Ok(schedules)
}

fn reminders(state: &mut State, payload: &Value, reconcile: bool) -> Result<Value, String> {
    let date_text: String = arg(payload, "date")?;
    let now: i64 = arg(payload, "nowMillis")?;
    let minute: u16 = arg(payload, "currentMinuteOfDay")?;
    if minute >= 24 * 60 {
        return Err("Current local time is outside the supported day".to_owned());
    }
    let date = parse_date(&date_text)?;
    let data = &mut state.data;
    let mut views = Vec::new();
    for record in schedules_for_date(data, date)? {
        let schedule = reminder_schedule_from_record(&record)?;
        let existing = data
            .reminder_occurrences
            .iter()
            .find(|item| item.schedule_id == record.id && item.date == date_text)
            .cloned();
        if !schedule.is_scheduled_on(date) {
            if let Some(occurrence) = existing.filter(|_| !reconcile || !schedule.is_enabled()) {
                views.push(ReminderViewRecord {
                    schedule: record,
                    occurrence,
                    delayed: false,
                    should_notify: false,
                });
            }
            continue;
        }
        let mut occurrence = existing.unwrap_or(ReminderOccurrenceRecord {
            schedule_id: record.id.clone(),
            date: date_text.clone(),
            status: "scheduled".to_owned(),
            snoozed_until_millis: None,
            delivered_at_millis: None,
            updated_at_millis: now,
        });
        let status = reminder_occurrence_state(&occurrence.status)?;
        let due = frilday_core::reminder_due_state(
            &schedule,
            date,
            status,
            occurrence
                .snoozed_until_millis
                .map(Timestamp::from_unix_millis),
            frilday_core::ReminderClock {
                date,
                minute_of_day: minute,
                now: Timestamp::from_unix_millis(now),
            },
            LATE_WINDOW_MINUTES,
        );
        let scheduled = status == ReminderOccurrenceState::Scheduled;
        let mut delayed = false;
        let mut should_notify = false;
        match due {
            ReminderDueState::Due {
                delayed: is_delayed,
            } if scheduled => {
                delayed = is_delayed;
                if reconcile {
                    occurrence.status = "claimed".to_owned();
                    occurrence.updated_at_millis = now;
                    should_notify = true;
                }
            }
            ReminderDueState::Missed if scheduled => {
                occurrence.status = "missed".to_owned();
                if reconcile {
                    occurrence.updated_at_millis = now;
                }
            }
            ReminderDueState::Resolved
                if reconcile
                    && status == ReminderOccurrenceState::Claimed
                    && now.saturating_sub(occurrence.updated_at_millis) > CLAIM_TIMEOUT_MILLIS =>
            {
                occurrence.status = "missed".to_owned();
                occurrence.updated_at_millis = now;
            }
            _ => {}
        }
        if reconcile {
            let key = (occurrence.schedule_id.clone(), occurrence.date.clone());
            upsert(&mut data.reminder_occurrences, occurrence.clone(), |item| {
                item.schedule_id == key.0 && item.date == key.1
            });
        }
        views.push(ReminderViewRecord {
            schedule: record,
            occurrence,
            delayed,
            should_notify,
        });
    }
    out(views)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(vault: &mut Vault, command: &str, payload: Value) -> Result<Value, String> {
        vault
            .dispatch(command, &payload.to_string())
            .map(|output| serde_json::from_str(&output).unwrap())
    }

    fn plan() -> Value {
        json!({
            "id": "one-off:1", "routineId": null, "title": "English", "date": "2026-12-24",
            "baselineDurationMinutes": 60, "durationOverrideMinutes": null,
            "scheduledMinute": 1140, "status": "planned", "movedToYmd": null
        })
    }

    fn start(id: &str, time: &str) -> Value {
        json!({ "request": {
            "sessionId": id, "taskId": "one-off:1", "planId": "one-off:1",
            "dateYmd": "2026-12-24", "startedAt": format!("2026-12-24T{time}:00.000Z")
        }})
    }

    fn at(time: &str) -> Value {
        json!({ "request": {
            "taskId": "one-off:1", "dateYmd": "2026-12-24",
            "timestampIso": format!("2026-12-24T{time}:00.000Z")
        }})
    }

    #[test]
    fn state_survives_reopening_and_reads_do_not_dirty_it() {
        let mut vault = Vault::open(None).unwrap();
        call(&mut vault, "save_plan", json!({ "plan": plan() })).unwrap();
        assert!(vault.is_dirty());
        let snapshot = vault.snapshot().unwrap();
        assert!(!vault.is_dirty());

        let mut reopened = Vault::open(Some(&snapshot)).unwrap();
        let data = call(&mut reopened, "load_app_data", json!({})).unwrap();
        assert_eq!(data["plans"][0]["scheduledMinute"], 1140);
        assert!(!reopened.is_dirty());
        assert!(Vault::open(Some("{}")).is_err());
        assert!(Vault::open(Some(&snapshot.replace("\"version\":1", "\"version\":2"))).is_err());
    }

    #[test]
    fn a_failed_command_changes_nothing() {
        let mut vault = Vault::open(None).unwrap();
        let mut untitled = plan();
        untitled["title"] = Value::Null;
        assert!(call(&mut vault, "save_plan", json!({ "plan": untitled })).is_err());
        assert!(call(&mut vault, "desktop_session_start", json!({})).is_err());
        assert!(call(&mut vault, "save_time_entries", json!({ "entries": [] })).is_err());
        assert!(!vault.is_dirty());
        let data = call(&mut vault, "load_app_data", json!({})).unwrap();
        assert_eq!(data["timeEntries"], json!([]));
        assert_eq!(data["plans"], json!([]));
    }

    #[test]
    fn a_window_that_fell_behind_cannot_reopen_a_finished_session() {
        let mut vault = Vault::open(None).unwrap();
        call(&mut vault, "save_plan", json!({ "plan": plan() })).unwrap();
        let started = call(&mut vault, "desktop_session_start", start("a", "10:00")).unwrap();
        assert_eq!(started["snapshot"]["status"], "running");
        let again = call(&mut vault, "desktop_session_start", start("b", "10:01")).unwrap();
        assert_eq!(again["changed"], false);
        call(&mut vault, "desktop_session_pause", at("10:10")).unwrap();
        call(&mut vault, "desktop_session_resume", at("10:30")).unwrap();
        let finished = call(&mut vault, "desktop_session_finish", at("10:40")).unwrap();
        assert_eq!(finished["timeEntries"][0]["minutes"], 20);
        vault.snapshot().unwrap();

        // Another window still shows it running.
        for command in ["pause", "resume", "finish"] {
            let command = format!("desktop_session_{command}");
            let late = call(&mut vault, &command, at("10:50")).unwrap();
            assert_eq!(late["changed"], false);
            assert_eq!(late["timeEntries"], finished["timeEntries"]);
        }
        assert!(!vault.is_dirty());
    }

    #[test]
    fn stale_session_identity_cannot_pause_finish_resume_or_switch_a_replacement() {
        let mut vault = Vault::open(None).unwrap();
        call(&mut vault, "save_plan", json!({ "plan": plan() })).unwrap();
        call(&mut vault, "desktop_session_start", start("new", "10:00")).unwrap();
        let mut stale = at("10:30");
        stale["request"]["sessionId"] = json!("old");
        for action in ["pause", "finish"] {
            let result = call(
                &mut vault,
                &format!("desktop_session_{action}"),
                stale.clone(),
            )
            .unwrap();
            assert_eq!(result["changed"], false);
            assert_eq!(result["snapshot"]["sessionId"], "new");
        }
        for expected in [json!(null), json!("old")] {
            let mut switched = start("unexpected", "10:31");
            switched["request"]["taskId"] = json!("other");
            switched["request"]["expectedOpen"] = json!({ "sessionId": expected });
            let refused = call(&mut vault, "desktop_session_start", switched).unwrap();
            assert_eq!(refused["changed"], false);
        }
        call(&mut vault, "desktop_session_pause", at("10:33")).unwrap();
        let result = call(&mut vault, "desktop_session_resume", stale).unwrap();
        assert_eq!(result["changed"], false);
        assert_eq!(result["snapshot"]["phase"], "paused");
    }

    #[test]
    fn travelling_west_keeps_the_session_date_and_measures_real_time() {
        let mut vault = Vault::open(None).unwrap();
        call(&mut vault, "save_plan", json!({ "plan": plan() })).unwrap();
        let mut request = start("flight", "00:01");
        request["request"]["startedAt"] = json!("2026-12-24T00:01:00+09:00");
        call(&mut vault, "desktop_session_start", request).unwrap();
        for (action, time) in [("pause", "07:11"), ("resume", "07:31"), ("finish", "07:41")] {
            let input = json!({"request": {
                "taskId":"one-off:1", "sessionId":"flight", "dateYmd":"2026-12-23",
                "timestampIso": format!("2026-12-23T{time}:00-08:00")
            }});
            let result = call(&mut vault, &format!("desktop_session_{action}"), input).unwrap();
            assert_eq!(result["changed"], true);
            assert_eq!(result["timeEntries"][0]["date"], "2026-12-24");
            if action == "finish" {
                assert_eq!(result["timeEntries"][0]["minutes"], 20);
            }
        }
    }

    #[test]
    fn finishing_an_immediate_pause_cannot_turn_the_wait_into_work() {
        let mut vault = Vault::open(None).unwrap();
        call(&mut vault, "save_plan", json!({ "plan": plan() })).unwrap();
        call(&mut vault, "desktop_session_start", start("a", "10:00")).unwrap();
        call(&mut vault, "desktop_session_pause", at("10:00")).unwrap();
        call(&mut vault, "desktop_session_finish", at("12:30")).unwrap();
        let stored = vault.snapshot().unwrap();
        let mut reopened = Vault::open(Some(&stored)).unwrap();
        let result = call(&mut reopened, "desktop_session_start", start("b", "13:00")).unwrap();
        assert_eq!(result["snapshot"]["priorElapsedMillis"], 0);
        assert_eq!(result["timeEntries"][1]["minutes"], 0);
    }

    #[test]
    fn backup_moves_between_vaults_and_respects_the_active_timer() {
        let mut source = Vault::open(None).unwrap();
        call(&mut source, "save_plan", json!({ "plan": plan() })).unwrap();
        call(&mut source, "desktop_session_start", start("a", "10:00")).unwrap();
        call(&mut source, "desktop_session_finish", at("11:00")).unwrap();
        let locale = json!({ "request": { "key": "locale", "value": "ko" } });
        call(&mut source, "set_setting", locale).unwrap();
        let theme = json!({ "request": { "key": "settings.appearance.theme", "value": "dark" } });
        call(&mut source, "set_setting", theme).unwrap();
        let output = call(
            &mut source,
            "export_readable_backup",
            json!({ "nowMillis": 5 }),
        )
        .unwrap();
        let contents = output["contents"].as_str().unwrap();
        assert!(!contents.contains("appearance"));

        let mut target = Vault::open(None).unwrap();
        call(&mut target, "desktop_session_start", start("b", "10:00")).unwrap();
        call(&mut target, "desktop_session_pause", at("10:05")).unwrap();
        let capacity = json!({ "request": { "key": backup::DAILY_CAPACITY_KEY, "value": 365 } });
        call(&mut target, "set_setting", capacity).unwrap();
        let restore = json!({ "contents": contents });
        assert!(call(&mut target, "restore_readable_backup", restore.clone()).is_err());
        call(&mut target, "desktop_session_finish", at("10:05")).unwrap();
        call(&mut target, "restore_readable_backup", restore).unwrap();
        assert_eq!(
            call(&mut target, "load_app_data", json!({})).unwrap(),
            call(&mut source, "load_app_data", json!({})).unwrap()
        );
        let setting = call(&mut target, "get_setting", json!({ "key": "locale" })).unwrap();
        assert_eq!(setting, "ko");
        let capacity = call(
            &mut target,
            "get_setting",
            json!({ "key": backup::DAILY_CAPACITY_KEY }),
        )
        .unwrap();
        assert!(capacity.is_null());
    }

    #[test]
    fn a_due_reminder_is_claimed_once_and_a_late_one_is_missed() {
        let mut vault = Vault::open(None).unwrap();
        let schedule = json!({ "date": "2026-12-24", "currentMinuteOfDay": 500, "schedule": {
            "id": "plan-reminder:one-off:1", "targetKind": "plan", "targetId": "one-off:1",
            "label": null, "startDate": "2026-12-24", "minuteOfDay": 540, "ruleKind": "once",
            "daysOfWeek": [], "isEnabled": true, "createdAtMillis": 0, "updatedAtMillis": 0
        }});
        call(&mut vault, "save_reminder_schedule", schedule.clone()).unwrap();
        let at = |minute: u16| {
            json!({ "date": "2026-12-24", "nowMillis": i64::from(minute) * 60_000,
                    "currentMinuteOfDay": minute })
        };
        let first = call(&mut vault, "reconcile_today_reminders", at(541)).unwrap();
        assert_eq!(
            (&first[0]["shouldNotify"], &first[0]["delayed"]),
            (&json!(true), &json!(true))
        );
        let again = call(&mut vault, "reconcile_today_reminders", at(541)).unwrap();
        assert_eq!(again[0]["shouldNotify"], false);

        // Turned off and back on before its time, it is due again.
        let mut toggled = Vault::open(None).unwrap();
        call(&mut toggled, "save_reminder_schedule", schedule.clone()).unwrap();
        call(&mut toggled, "reconcile_today_reminders", at(510)).unwrap();
        let off = json!({ "request": {
            "scheduleId": "plan-reminder:one-off:1", "date": "2026-12-24" } });
        call(&mut toggled, "cancel_reminder_schedule", off).unwrap();
        call(&mut toggled, "save_reminder_schedule", schedule.clone()).unwrap();
        let due = call(&mut toggled, "reconcile_today_reminders", at(540)).unwrap();
        assert_eq!(due[0]["shouldNotify"], true);

        let mut late = Vault::open(None).unwrap();
        call(&mut late, "save_reminder_schedule", schedule).unwrap();
        let missed = call(&mut late, "reconcile_today_reminders", at(600)).unwrap();
        assert_eq!(missed[0]["occurrence"]["status"], "missed");
        assert_eq!(missed[0]["shouldNotify"], false);
    }

    #[test]
    fn reading_order_and_acknowledgement_follow_the_desktop_rules() {
        let mut vault = Vault::open(None).unwrap();
        for id in ["a", "b"] {
            let item = json!({ "item": {
                "id": id, "title": null, "source": null, "originalText": "text",
                "translation": null, "scheduleKind": "daily", "daysOfWeek": [],
                "scheduledMinutesAfterMidnight": null, "position": 0, "isArchived": false,
                "createdAtMillis": 0, "updatedAtMillis": 0
            }});
            call(&mut vault, "save_reading_item", item).unwrap();
        }
        let order = json!({ "request": { "itemIds": ["b", "a"] } });
        call(&mut vault, "reorder_reading_items", order).unwrap();
        let read = json!({ "request": {
            "itemId": "b", "date": "2026-12-24", "isRead": true, "readAtMillis": 9 } });
        call(&mut vault, "set_reading_acknowledgement", read).unwrap();
        let due = call(
            &mut vault,
            "get_reading_due",
            json!({ "date": "2026-12-24" }),
        )
        .unwrap();
        assert_eq!(
            (&due[0]["item"]["id"], &due[0]["isRead"]),
            (&json!("b"), &json!(true))
        );
        let data = call(&mut vault, "load_app_data", json!({})).unwrap();
        assert_eq!(data["timeEntries"], json!([]));
    }

    const CALENDAR: &str = "BEGIN:VCALENDAR\r\nX-WR-CALNAME:FrilDay\r\nBEGIN:VEVENT\r\nUID:a\r\n\
        SUMMARY:English\r\nDTSTART:20261224T100000Z\r\nDURATION:PT30M\r\n\
        RRULE:FREQ=DAILY;COUNT=2\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    fn import(contents: &str) -> Value {
        json!({ "request": {
            "contents": contents, "fileName": "calendar.ics", "calendarId": "",
            "filterMode": "taggedOrDedicated",
            "startYmd": "2026-12-01", "endYmd": "2026-12-31",
            "localTimeZone": {
                "id": "Asia/Seoul",
                "offsets": [{ "fromUnixSeconds": 0, "offsetMinutes": 540 }]
            }
        }})
    }

    #[test]
    fn a_calendar_file_is_previewed_then_stored_and_backed_up() {
        let mut vault = Vault::open(None).unwrap();
        let preview = call(&mut vault, "ics_preview_import", import(CALENDAR)).unwrap();
        assert_eq!(
            (&preview["toAdd"], &preview["calendarId"]),
            (&json!(2), &json!("frilday"))
        );
        assert!(!vault.is_dirty(), "a preview stores nothing");

        let result = call(&mut vault, "ics_commit_import", import(CALENDAR)).unwrap();
        assert_eq!(result, preview);
        let snapshot = vault.snapshot().unwrap();
        let mut vault = Vault::open(Some(&snapshot)).unwrap();
        let data = call(&mut vault, "load_app_data", json!({})).unwrap();
        assert_eq!(data["plans"].as_array().unwrap().len(), 2);
        assert_eq!(data["plans"][0]["scheduledMinute"], 1140);
        assert_eq!(data["plans"][0]["source"]["providerId"], "ics");

        call(&mut vault, "ics_commit_import", import(CALENDAR)).unwrap();
        assert!(!vault.is_dirty(), "importing again changes nothing");
        assert!(call(&mut vault, "ics_commit_import", import("damaged")).is_err());
        assert!(!vault.is_dirty());

        let exported = call(
            &mut vault,
            "export_readable_backup",
            json!({ "nowMillis": 0 }),
        )
        .unwrap();
        let mut restored = Vault::open(None).unwrap();
        call(
            &mut restored,
            "restore_readable_backup",
            json!({ "contents": exported["contents"], "nowMillis": 0 }),
        )
        .unwrap();
        assert_eq!(
            call(&mut restored, "load_app_data", json!({})).unwrap(),
            data
        );
    }

    const V1: &str = include_str!("../../frilday-contract/tests/fixtures/readable-backup-v1.json");
    const V1_OPEN_ENDED: &str =
        include_str!("../../frilday-contract/tests/fixtures/readable-backup-v1-open-ended.json");

    /// The shape React sends to the core: stored records plus parsed times.
    fn core_input(data: &Value, extra: Value) -> Value {
        let millis = |value: &Value| {
            value
                .as_str()
                .map(|iso| sessions::parse_iso_millis(iso).unwrap())
        };
        let mut tasks = data["tasks"].clone();
        for task in tasks.as_array_mut().unwrap() {
            task["createdAtMillis"] = json!(millis(&task["createdAt"]));
            task["createdLocalDate"] = json!(task["createdAt"].as_str().unwrap()[..10]);
        }
        let mut entries = data["timeEntries"].clone();
        for entry in entries.as_array_mut().unwrap() {
            for name in ["startedAt", "endedAt", "pausedAt", "activeStartedAt"] {
                entry[format!("{name}Millis")] = json!(millis(&entry[name]));
            }
        }
        let mut request = json!({
            "tasks": tasks, "completions": data["completions"], "plans": data["plans"],
            "timeEntries": entries, "todayYmd": "2026-12-22",
            "nowMillis": sessions::parse_iso_millis("2026-12-22T12:00:00.000Z").unwrap()
        });
        request
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        json!({ "request": request })
    }

    #[test]
    fn desktop_backup_fixtures_restore_and_export_back_byte_for_byte() {
        for contents in [V1, V1_OPEN_ENDED] {
            let mut vault = Vault::open(None).unwrap();
            let restore = json!({ "contents": contents });
            call(&mut vault, "restore_readable_backup", restore).unwrap();
            // Close and reopen the app between restore and export.
            let snapshot = vault.snapshot().unwrap();
            let mut vault = Vault::open(Some(&snapshot)).unwrap();
            let at = backup::parse(contents).unwrap().exported_at_millis;
            let output = call(
                &mut vault,
                "export_readable_backup",
                json!({ "nowMillis": at }),
            )
            .unwrap();
            assert_eq!(output["contents"], contents);
            assert!(!vault.is_dirty());
        }
    }

    #[test]
    fn an_open_ended_day_can_be_planned_tracked_and_reviewed() {
        let mut vault = Vault::open(None).unwrap();
        let task = json!({ "task": {
            "id": "sketch", "title": "Sketch", "description": "", "category": "daily",
            "daysOfWeek": ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
            "durationMinutes": null, "scheduledMinute": null, "startYmd": null,
            "completionLimit": null, "occurrenceLimit": null, "isActive": true,
            "createdAt": "2026-12-01T00:00:00.000Z"
        }});
        call(&mut vault, "save_task", task).unwrap();
        let mut plan = plan();
        plan["baselineDurationMinutes"] = Value::Null;
        call(&mut vault, "save_plan", json!({ "plan": plan })).unwrap();
        call(&mut vault, "desktop_session_start", start("a", "10:00")).unwrap();

        let data = call(&mut vault, "load_app_data", json!({})).unwrap();
        assert_eq!(data["tasks"][0]["durationMinutes"], Value::Null);
        assert_eq!(data["plans"][0]["baselineDurationMinutes"], Value::Null);
        // Hours later there is still no target to reach.
        let now = json!({
            "nowIso": "2026-12-24T20:00:00.000Z",
            "nowMillis": sessions::parse_iso_millis("2026-12-24T20:00:00.000Z").unwrap()
        });
        let reached = call(&mut vault, "core_target_reached", core_input(&data, now)).unwrap();
        assert_eq!(reached["tasks"], json!([]));

        call(&mut vault, "desktop_session_finish", at("10:25")).unwrap();
        let data = call(&mut vault, "load_app_data", json!({})).unwrap();
        let day = json!({ "startYmd": "2026-12-24", "endYmd": "2026-12-24" });
        let review = call(&mut vault, "core_review", core_input(&data, day)).unwrap();
        assert_eq!(review["totals"]["actualMinutes"], 25);
        assert_eq!(review["totals"]["untargetedActualMinutes"], 25);
        assert_eq!(review["totals"]["plannedMinutes"], 0);
    }

    #[test]
    fn routine_analytics_run_on_restored_history() {
        let mut vault = Vault::open(None).unwrap();
        let restore = json!({ "contents": V1_OPEN_ENDED });
        call(&mut vault, "restore_readable_backup", restore).unwrap();
        vault.snapshot().unwrap();
        let data = call(&mut vault, "load_app_data", json!({})).unwrap();

        let analytics = |vault: &mut Vault, id: &str| {
            let extra = json!({
                "routineId": id, "periodKind": "week", "anchorDateYmd": "2026-12-22",
                "startYmd": null, "endYmd": null, "includePreviousPeriod": true
            });
            call(vault, "core_routine_analytics", core_input(&data, extra))
        };
        let english = analytics(&mut vault, "english").unwrap();
        assert_eq!(english["routineId"], "english");
        assert_eq!(
            english["current"]["summary"]["averages"]["executionDay"]["averageMinutes"],
            55.0
        );
        let sketch = analytics(&mut vault, "sketch").unwrap();
        assert_eq!(
            sketch["current"]["summary"]["averages"]["executionDay"]["averageMinutes"],
            90.0
        );
        assert!(analytics(&mut vault, "missing").is_err());

        let range = json!({ "startYmd": "2026-12-21", "endYmd": "2026-12-27" });
        let comparison = call(
            &mut vault,
            "core_routines_comparison",
            core_input(&data, range),
        )
        .unwrap();
        let total = |id: &str| {
            let items = comparison["items"].as_array().unwrap();
            let item = items.iter().find(|item| item["routineId"] == id).unwrap();
            (
                item["totalActualMinutes"].clone(),
                item["totalPlannedMinutes"].clone(),
            )
        };
        assert_eq!(total("english").0, 110);
        assert_eq!(total("sketch"), (json!(90), json!(0)));
        assert!(!vault.is_dirty());
    }

    #[test]
    fn a_running_timer_keeps_its_start_across_closing_the_app() {
        let mut vault = Vault::open(None).unwrap();
        call(&mut vault, "save_plan", json!({ "plan": plan() })).unwrap();
        call(&mut vault, "desktop_session_start", start("a", "10:00")).unwrap();
        call(&mut vault, "desktop_session_pause", at("10:10")).unwrap();
        call(&mut vault, "desktop_session_resume", at("10:30")).unwrap();
        let before = call(&mut vault, "load_app_data", json!({})).unwrap();
        let snapshot = vault.snapshot().unwrap();
        drop(vault);

        let mut reopened = Vault::open(Some(&snapshot)).unwrap();
        let after = call(&mut reopened, "load_app_data", json!({})).unwrap();
        assert_eq!(after, before);
        assert!(!reopened.is_dirty());
        // Closed for two hours: the time still counts, the pause does not.
        let finished = call(&mut reopened, "desktop_session_finish", at("12:30")).unwrap();
        assert_eq!(finished["timeEntries"][0]["minutes"], 130);
    }
}
