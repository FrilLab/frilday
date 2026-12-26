//! Provider-neutral calendar import rules shared by every client.
//!
//! An adapter turns provider data into [`TimedEvent`] values with a stable
//! identity. Everything after that, from the import convention to protecting
//! tracked history, happens here and is the same for all providers.

use std::{
    collections::{HashMap, HashSet},
    fmt,
};

use frilday_core::{
    Completion, ExternalPlanAvailability, ExternalPlanIdentity, LocalDate, Plan, PlanId,
    PlanSource, PlanSourceError, PlanStatus, PlannedDuration, Session, SessionId, Timestamp,
};
use serde::{Deserialize, Serialize};

use crate::records::{AppData, CompletionRecord, PlanRecord, PlanSourceRecord, TimeEntryRecord};

/// Provider-neutral event data produced by a calendar adapter.
///
/// A Google, CalDAV, or other provider integration belongs outside this
/// module. It should translate its API DTOs into this shape before calling the
/// reconciliation boundary below.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedExternalEvent {
    pub provider_id: String,
    pub calendar_id: String,
    pub event_id: String,
    #[serde(default)]
    pub occurrence_id: Option<String>,
    pub title: String,
    pub date_ymd: String,
    pub planned_duration_minutes: u32,
    /// Local start in minutes after midnight, in the event's own offset.
    pub start_minute: Option<u16>,
}

/// A provider change can either contain the current event snapshot or a
/// tombstone. Tombstones are important for incremental feeds: an event that
/// was cancelled, deleted, or no longer matches the import convention is not
/// present in the provider's current payload, but its stable identity still
/// lets us mark the existing Plan unavailable without deleting its history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExternalEventChange {
    Upsert(NormalizedExternalEvent),
    Remove {
        provider_id: String,
        calendar_id: String,
        event_id: String,
        occurrence_id: Option<String>,
        /// The event still exists, on a date outside the import window. Only a
        /// Plan inside the window is affected then.
        outside_window: bool,
    },
}

/// Longest planned duration FrilDay accepts from a calendar.
pub const MAX_PLANNED_MINUTES: i64 = 720;
const TITLE_PREFIX: &str = "[frilday]";
const DEDICATED_CALENDAR_NAME: &str = "FrilDay";

/// Which timed events of a selected calendar become Plans.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EventFilter {
    /// A `[frilday]` title in any calendar, or any title in one named FrilDay.
    #[default]
    TaggedOrDedicated,
    /// Every timed event. Only for an explicit choice by the person importing.
    AllTimed,
}

/// Stable provider identity of one event or one occurrence of a series.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct EventIdentity {
    pub provider_id: String,
    pub calendar_id: String,
    pub event_id: String,
    pub occurrence_id: Option<String>,
}

/// A timed event before the import convention is applied. An adapter has none
/// to give for a cancelled, all-day or unreadable event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TimedEvent<'a> {
    pub title: &'a str,
    /// Local date on which the event starts, also when it ends after midnight.
    pub start_date: LocalDate,
    pub start_minute: u16,
    /// Exact elapsed time, not a difference between wall clocks.
    pub duration_seconds: i64,
}

/// The Plan title for an event, or `None` when the convention excludes it.
pub fn plan_title<'a>(title: &'a str, calendar_name: &str, filter: EventFilter) -> Option<&'a str> {
    let title = title.trim();
    let title = match title.strip_prefix(TITLE_PREFIX) {
        Some(rest) => rest.trim(),
        None if filter == EventFilter::AllTimed
            || calendar_name.trim() == DEDICATED_CALENDAR_NAME =>
        {
            title
        }
        None => return None,
    };
    (!title.is_empty()).then_some(title)
}

/// Whole planned minutes, floored, when FrilDay supports the duration.
pub fn planned_minutes(duration_seconds: i64) -> Option<u32> {
    let minutes = duration_seconds / 60;
    (1..=MAX_PLANNED_MINUTES)
        .contains(&minutes)
        .then_some(minutes as u32)
}

impl ExternalEventChange {
    /// Apply the shared import convention. An event that must not be a Plan is
    /// a removal, so an earlier import of it stops being executable.
    pub fn from_event(
        identity: EventIdentity,
        event: Option<TimedEvent<'_>>,
        calendar_name: &str,
        filter: EventFilter,
    ) -> Self {
        let accepted = event.and_then(|event| {
            Some((
                plan_title(event.title, calendar_name, filter)?.to_owned(),
                planned_minutes(event.duration_seconds)?,
                event,
            ))
        });
        match accepted {
            Some((title, planned_duration_minutes, event)) => {
                Self::Upsert(NormalizedExternalEvent {
                    provider_id: identity.provider_id,
                    calendar_id: identity.calendar_id,
                    event_id: identity.event_id,
                    occurrence_id: identity.occurrence_id,
                    title,
                    date_ymd: event.start_date.to_string(),
                    planned_duration_minutes,
                    start_minute: Some(event.start_minute),
                })
            }
            None => Self::Remove {
                provider_id: identity.provider_id,
                calendar_id: identity.calendar_id,
                event_id: identity.event_id,
                occurrence_id: identity.occurrence_id,
                outside_window: false,
            },
        }
    }

    /// An event that moved out of the window must also stop being executable
    /// on its old date. An event that never was in it changes nothing.
    pub fn within(self, window: ExternalImportWindow) -> Self {
        match self {
            Self::Upsert(event)
                if !LocalDate::parse(&event.date_ymd).is_ok_and(|date| window.contains(date)) =>
            {
                Self::Remove {
                    provider_id: event.provider_id,
                    calendar_id: event.calendar_id,
                    event_id: event.event_id,
                    occurrence_id: event.occurrence_id,
                    outside_window: true,
                }
            }
            change => change,
        }
    }

    pub const fn is_removal(&self) -> bool {
        matches!(self, Self::Remove { .. })
    }
}

/// Inclusive date range used by an external import. Plans outside this range
/// are not changed when a provider is refreshed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExternalImportWindow {
    pub start: frilday_core::LocalDate,
    pub end: frilday_core::LocalDate,
}

impl ExternalImportWindow {
    pub fn new(
        start: frilday_core::LocalDate,
        end: frilday_core::LocalDate,
    ) -> Result<Self, ExternalReconciliationError> {
        if start > end {
            return Err(ExternalReconciliationError::InvalidWindow);
        }
        Ok(Self { start, end })
    }

    pub fn parse(start_ymd: &str, end_ymd: &str) -> Result<Self, ExternalReconciliationError> {
        let date = |value: &str| {
            LocalDate::parse(value)
                .map_err(|error| ExternalReconciliationError::InvalidDate(error.to_string()))
        };
        Self::new(date(start_ymd)?, date(end_ymd)?)
    }

    pub fn contains(self, date: frilday_core::LocalDate) -> bool {
        date >= self.start && date <= self.end
    }
}

/// Provider and calendar scope applied to a changed-event reconciliation.
#[derive(Debug, Clone, Copy)]
pub struct ExternalReconciliationScope<'a> {
    pub provider_id: &'a str,
    pub selected_calendar_ids: &'a HashSet<String>,
    pub full_rescan_calendar_ids: &'a HashSet<String>,
    pub window: ExternalImportWindow,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExternalReconciliationError {
    InvalidIdentity(PlanSourceError),
    InvalidDate(String),
    InvalidDuration,
    DuplicateIdentity(String),
    InvalidWindow,
}

impl fmt::Display for ExternalReconciliationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidIdentity(error) => error.fmt(formatter),
            Self::InvalidDate(error) => write!(formatter, "invalid external event date: {error}"),
            Self::InvalidDuration => {
                formatter.write_str("an external event planned duration must be positive")
            }
            Self::DuplicateIdentity(identity) => {
                write!(formatter, "duplicate external event identity: {identity}")
            }
            Self::InvalidWindow => formatter.write_str("external import window is invalid"),
        }
    }
}

impl std::error::Error for ExternalReconciliationError {}

/// Reconcile normalized external events with persisted Plans.
///
/// The source identity, not a provider-specific payload or a calendar title,
/// decides whether an incoming event updates an existing Plan. Missing events
/// are retained and marked unavailable rather than deleted. That keeps
/// Session/Completion history reviewable and allows a later reappearance to
/// reactivate the same Plan identity.
pub fn reconcile_external_plans(
    existing: &[Plan],
    incoming: &[NormalizedExternalEvent],
    completions: &[Completion],
    sessions: &[Session],
) -> Result<Vec<Plan>, ExternalReconciliationError> {
    reconcile_external_plans_in_window(existing, incoming, completions, sessions, None, None)
}

/// Reconcile imported Plans while limiting disappearance handling to one
/// provider and an inclusive date range. This prevents a refresh of one
/// calendar window from making unrelated imported Plans unavailable.
pub fn reconcile_external_plans_in_window(
    existing: &[Plan],
    incoming: &[NormalizedExternalEvent],
    completions: &[Completion],
    sessions: &[Session],
    provider_id: Option<&str>,
    window: Option<ExternalImportWindow>,
) -> Result<Vec<Plan>, ExternalReconciliationError> {
    let mut incoming_ids = HashSet::<PlanId>::new();
    let mut next = existing.to_vec();

    for event in incoming {
        let identity = ExternalPlanIdentity::new(
            event.provider_id.clone(),
            event.calendar_id.clone(),
            event.event_id.clone(),
            event.occurrence_id.clone(),
        )
        .map_err(ExternalReconciliationError::InvalidIdentity)?;
        let date = frilday_core::LocalDate::parse(&event.date_ymd)
            .map_err(|error| ExternalReconciliationError::InvalidDate(error.to_string()))?;
        let duration = PlannedDuration::from_minutes(event.planned_duration_minutes)
            .ok_or(ExternalReconciliationError::InvalidDuration)?;
        let incoming_plan = Plan::from_external_with_title(
            identity.clone(),
            normalize_title(&event.title),
            date,
            duration,
        )
        .with_scheduled_minute(event.start_minute)
        .map_err(|error| ExternalReconciliationError::InvalidDate(error.to_string()))?;

        if !incoming_ids.insert(incoming_plan.id().clone()) {
            return Err(ExternalReconciliationError::DuplicateIdentity(
                identity.stable_key(),
            ));
        }

        if let Some(current) = next
            .iter_mut()
            .find(|plan| plan.external_identity() == Some(&identity))
        {
            let has_history = current.has_history(completions, sessions);
            current.mark_source_available();
            if !has_history {
                if let Some(baseline) = incoming_plan.baseline_duration() {
                    current.refresh_external_snapshot_with_title(
                        incoming_plan.date(),
                        baseline,
                        incoming_plan.title().map(str::to_owned),
                        incoming_plan.scheduled_minute(),
                    );
                }
            }
        } else {
            next.push(incoming_plan);
        }
    }

    for plan in &mut next {
        let should_reconcile_disappearance = plan.source().is_external()
            && provider_id.is_none_or(|provider| {
                plan.external_identity()
                    .is_some_and(|identity| identity.provider_id() == provider)
            })
            && window.is_none_or(|import_window| import_window.contains(plan.date()));
        if should_reconcile_disappearance && !incoming_ids.contains(plan.id()) {
            plan.mark_source_unavailable();
        }
    }

    Ok(next)
}

/// Reconcile a complete or incremental provider response.
///
/// `full_rescan_calendar_ids` identifies calendars for which the provider
/// returned a complete collection. Only those calendars receive missing-item
/// reconciliation; incremental responses must never make unrelated Plans
/// unavailable merely because they were not included in a change feed.
pub fn reconcile_external_plans_with_changes(
    existing: &[Plan],
    changes: &[ExternalEventChange],
    completions: &[Completion],
    sessions: &[Session],
    scope: ExternalReconciliationScope<'_>,
) -> Result<Vec<Plan>, ExternalReconciliationError> {
    let ExternalReconciliationScope {
        provider_id,
        selected_calendar_ids,
        full_rescan_calendar_ids,
        window,
    } = scope;
    let mut seen_ids = HashSet::<PlanId>::new();
    let mut next = existing.to_vec();
    let mut positions = next
        .iter()
        .enumerate()
        .map(|(index, plan)| (plan.id().clone(), index))
        .collect::<HashMap<_, _>>();

    for change in changes {
        let (identity, incoming_plan, outside_window) = match change {
            ExternalEventChange::Upsert(event) => {
                let identity = ExternalPlanIdentity::new(
                    event.provider_id.clone(),
                    event.calendar_id.clone(),
                    event.event_id.clone(),
                    event.occurrence_id.clone(),
                )
                .map_err(ExternalReconciliationError::InvalidIdentity)?;
                let date = LocalDate::parse(&event.date_ymd)
                    .map_err(|error| ExternalReconciliationError::InvalidDate(error.to_string()))?;
                let duration = PlannedDuration::from_minutes(event.planned_duration_minutes)
                    .ok_or(ExternalReconciliationError::InvalidDuration)?;
                (
                    identity.clone(),
                    Some(
                        Plan::from_external_with_title(
                            identity,
                            normalize_title(&event.title),
                            date,
                            duration,
                        )
                        .with_scheduled_minute(event.start_minute)
                        .map_err(|error| {
                            ExternalReconciliationError::InvalidDate(error.to_string())
                        })?,
                    ),
                    false,
                )
            }
            ExternalEventChange::Remove {
                provider_id,
                calendar_id,
                event_id,
                occurrence_id,
                outside_window,
            } => {
                let identity = ExternalPlanIdentity::new(
                    provider_id.clone(),
                    calendar_id.clone(),
                    event_id.clone(),
                    occurrence_id.clone(),
                )
                .map_err(ExternalReconciliationError::InvalidIdentity)?;
                (identity, None, *outside_window)
            }
        };
        let plan_id = Plan::id_for_external_source(&identity);
        if !seen_ids.insert(plan_id.clone()) {
            return Err(ExternalReconciliationError::DuplicateIdentity(
                identity.stable_key(),
            ));
        }

        if let Some(incoming_plan) = incoming_plan {
            if !window.contains(incoming_plan.date()) {
                continue;
            }
            if let Some(current) = positions.get(&plan_id).map(|index| &mut next[*index]) {
                let has_history = current.has_history(completions, sessions);
                current.mark_source_available();
                if !has_history {
                    if let Some(baseline) = incoming_plan.baseline_duration() {
                        current.refresh_external_snapshot_with_title(
                            incoming_plan.date(),
                            baseline,
                            incoming_plan.title().map(str::to_owned),
                            incoming_plan.scheduled_minute(),
                        );
                    }
                }
            } else {
                positions.insert(plan_id, next.len());
                next.push(incoming_plan);
            }
        } else if let Some(current) = positions.get(&plan_id).map(|index| &mut next[*index]) {
            if !outside_window || window.contains(current.date()) {
                current.mark_source_unavailable();
            }
        }
    }

    for plan in &mut next {
        let Some(identity) = plan.external_identity() else {
            continue;
        };
        if identity.provider_id() != provider_id {
            continue;
        }

        // A calendar that is no longer selected is never allowed to keep an
        // executable imported Plan. The record stays in place for review and
        // can be reactivated if the calendar is selected again later.
        if !selected_calendar_ids.contains(identity.calendar_id()) {
            plan.mark_source_unavailable();
            continue;
        }

        if full_rescan_calendar_ids.contains(identity.calendar_id())
            && window.contains(plan.date())
            && !seen_ids.contains(plan.id())
        {
            plan.mark_source_unavailable();
        }
    }

    Ok(next)
}

fn normalize_title(title: &str) -> Option<String> {
    let title = title.trim();
    (!title.is_empty()).then(|| title.to_owned())
}

/// Apply the core reconciliation rules to persisted desktop records and
/// return records ready for one SQLite transaction. Calendar duration only
/// changes Plan intent; no Completion or Session record is created here.
pub fn reconcile_external_plan_records(
    existing: &[PlanRecord],
    incoming: &[NormalizedExternalEvent],
    completions: &[CompletionRecord],
    time_entries: &[TimeEntryRecord],
    provider_id: &str,
    window: ExternalImportWindow,
) -> Result<Vec<PlanRecord>, String> {
    let mut selected_calendar_ids = HashSet::new();
    for record in existing {
        if let (Some(provider), Some(calendar)) = (
            record.source.provider_id.as_deref(),
            record.source.calendar_id.as_deref(),
        ) {
            if provider == provider_id {
                selected_calendar_ids.insert(calendar.to_owned());
            }
        }
    }
    for event in incoming {
        if event.provider_id == provider_id {
            selected_calendar_ids.insert(event.calendar_id.clone());
        }
    }
    let full_rescan_calendar_ids = selected_calendar_ids.clone();
    let changes = incoming
        .iter()
        .cloned()
        .map(ExternalEventChange::Upsert)
        .collect::<Vec<_>>();
    reconcile_external_plan_records_with_changes(
        existing,
        &changes,
        completions,
        time_entries,
        ExternalReconciliationScope {
            provider_id,
            selected_calendar_ids: &selected_calendar_ids,
            full_rescan_calendar_ids: &full_rescan_calendar_ids,
            window,
        },
    )
}

/// Apply the same reconciliation rules to persisted desktop records.
pub fn reconcile_external_plan_records_with_changes(
    existing: &[PlanRecord],
    changes: &[ExternalEventChange],
    completions: &[CompletionRecord],
    time_entries: &[TimeEntryRecord],
    scope: ExternalReconciliationScope<'_>,
) -> Result<Vec<PlanRecord>, String> {
    let existing_plans = existing
        .iter()
        .map(plan_from_record)
        .collect::<Result<Vec<_>, _>>()?;
    let history_completions = completions
        .iter()
        .filter_map(|completion| {
            completion
                .plan_id
                .as_ref()
                .map(|plan_id| (plan_id, completion))
        })
        .map(|(plan_id, completion)| {
            Ok(Completion::for_plan(
                PlanId::new(plan_id.clone()).map_err(|error| error.to_string())?,
                LocalDate::parse(&completion.date).map_err(|error| error.to_string())?,
            ))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let history_sessions = time_entries
        .iter()
        .filter_map(|entry| entry.plan_id.as_ref().map(|plan_id| (plan_id, entry)))
        .map(|(plan_id, entry)| {
            Session::start(
                SessionId::new(entry.id.clone()).map_err(|error| error.to_string())?,
                None,
                Some(PlanId::new(plan_id.clone()).map_err(|error| error.to_string())?),
                LocalDate::parse(&entry.date).map_err(|error| error.to_string())?,
                Timestamp::from_unix_millis(0),
            )
            .map_err(|error| error.to_string())
        })
        .collect::<Result<Vec<_>, String>>()?;

    let reconciled = reconcile_external_plans_with_changes(
        &existing_plans,
        changes,
        &history_completions,
        &history_sessions,
        scope,
    )
    .map_err(|error| error.to_string())?;
    reconciled.iter().map(plan_to_record).collect()
}

/// Mark imported Plans whose calendar is no longer selected as unavailable.
/// This is used when selection changes or the account is disconnected; it
/// intentionally does not delete Plans, Sessions, or Completions.
pub fn mark_external_plan_records_unavailable_for_selection(
    existing: &[PlanRecord],
    provider_id: &str,
    selected_calendar_ids: &HashSet<String>,
) -> Result<Vec<PlanRecord>, String> {
    existing
        .iter()
        .map(plan_from_record)
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(|mut plan| {
            if plan.external_identity().is_some_and(|identity| {
                identity.provider_id() == provider_id
                    && !selected_calendar_ids.contains(identity.calendar_id())
            }) {
                plan.mark_source_unavailable();
            }
            plan_to_record(&plan)
        })
        .collect()
}

/// Everything one adapter read from one calendar.
#[derive(Debug, Clone)]
pub struct CalendarRead {
    pub calendar_id: String,
    pub changes: Vec<ExternalEventChange>,
    pub window: ExternalImportWindow,
    /// Whether `changes` holds every event in the window. Only then does a
    /// missing event mean it was removed.
    pub complete: bool,
}

/// Plans to store after an import, and what the import did to them.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ExternalPlanUpdate {
    /// Only records that differ from the stored ones.
    pub changed: Vec<PlanRecord>,
    pub added: usize,
    pub updated: usize,
    pub made_unavailable: usize,
    /// Upstream edits not applied because the Plan has tracked history.
    pub preserved_with_history: usize,
}

/// Reconcile complete or incremental reads with stored data.
///
/// Each read only sees Plans of its own provider and calendar, so neither
/// local Plans nor another calendar's can change.
pub fn reconcile_calendar_reads(
    data: &AppData,
    provider_id: &str,
    reads: &[CalendarRead],
) -> Result<ExternalPlanUpdate, String> {
    let with_history = data
        .completions
        .iter()
        .filter_map(|completion| completion.plan_id.as_deref())
        .chain(
            data.time_entries
                .iter()
                .filter_map(|entry| entry.plan_id.as_deref()),
        )
        .collect::<HashSet<_>>();
    let mut update = ExternalPlanUpdate::default();
    for read in reads {
        let before = data
            .plans
            .iter()
            .filter(|plan| {
                plan.source.provider_id.as_deref() == Some(provider_id)
                    && plan.source.calendar_id.as_deref() == Some(read.calendar_id.as_str())
            })
            .cloned()
            .collect::<Vec<_>>();
        let selected = HashSet::from([read.calendar_id.clone()]);
        let nothing = HashSet::new();
        let after = reconcile_external_plan_records_with_changes(
            &before,
            &read.changes,
            &data.completions,
            &data.time_entries,
            ExternalReconciliationScope {
                provider_id,
                selected_calendar_ids: &selected,
                full_rescan_calendar_ids: if read.complete { &selected } else { &nothing },
                window: read.window,
            },
        )?;
        let positions = after
            .iter()
            .enumerate()
            .map(|(index, plan)| (plan.id.as_str(), index))
            .collect::<HashMap<_, _>>();
        for change in &read.changes {
            let ExternalEventChange::Upsert(event) = change else {
                continue;
            };
            let identity = ExternalPlanIdentity::new(
                event.provider_id.as_str(),
                event.calendar_id.as_str(),
                event.event_id.as_str(),
                event.occurrence_id.as_deref(),
            )
            .map_err(|error| error.to_string())?;
            let id = Plan::id_for_external_source(&identity).to_string();
            let Some(plan) = positions.get(id.as_str()).map(|index| &after[*index]) else {
                continue;
            };
            if with_history.contains(id.as_str())
                && (plan.title.as_deref() != Some(event.title.as_str())
                    || plan.date != event.date_ymd
                    || plan.baseline_duration_minutes != Some(event.planned_duration_minutes)
                    || plan.scheduled_minute != event.start_minute)
            {
                update.preserved_with_history += 1;
            }
        }
        // Reconciliation keeps existing records in place and appends new ones.
        update.added += after.len() - before.len();
        for (index, plan) in after.into_iter().enumerate() {
            if let Some(previous) = before.get(index) {
                if *previous == plan {
                    continue;
                }
                if plan.source.availability == "unavailable" {
                    update.made_unavailable += 1;
                } else {
                    update.updated += 1;
                }
            }
            update.changed.push(plan);
        }
    }
    Ok(update)
}

/// Plans to store after the selected calendars of a provider changed.
/// Disconnecting is an empty selection.
pub fn reconcile_calendar_selection(
    plans: &[PlanRecord],
    provider_id: &str,
    selected_calendar_ids: &HashSet<String>,
) -> Vec<PlanRecord> {
    plans
        .iter()
        .filter(|plan| {
            plan.source.kind == "externalCalendar"
                && plan.source.provider_id.as_deref() == Some(provider_id)
                && plan.source.availability != "unavailable"
                && !plan
                    .source
                    .calendar_id
                    .as_ref()
                    .is_some_and(|id| selected_calendar_ids.contains(id))
        })
        .cloned()
        .map(|mut plan| {
            plan.source.availability = "unavailable".to_owned();
            plan
        })
        .collect()
}

fn plan_from_record(record: &PlanRecord) -> Result<Plan, String> {
    let source = match record.source.kind.as_str() {
        "local" => PlanSource::Local,
        "externalCalendar" => {
            let identity = ExternalPlanIdentity::new(
                record
                    .source
                    .provider_id
                    .clone()
                    .ok_or_else(|| "external Plan is missing a provider id".to_owned())?,
                record
                    .source
                    .calendar_id
                    .clone()
                    .ok_or_else(|| "external Plan is missing a calendar id".to_owned())?,
                record
                    .source
                    .event_id
                    .clone()
                    .ok_or_else(|| "external Plan is missing an event id".to_owned())?,
                record.source.occurrence_id.clone(),
            )
            .map_err(|error| error.to_string())?;
            match record.source.availability.as_str() {
                "present" => PlanSource::external(identity),
                "unavailable" => PlanSource::external_unavailable(identity),
                other => return Err(format!("unknown external Plan availability: {other}")),
            }
        }
        other => return Err(format!("unknown Plan source kind: {other}")),
    };
    let baseline = record
        .baseline_duration_minutes
        .map(|minutes| {
            PlannedDuration::from_minutes(minutes)
                .ok_or_else(|| "external Plan duration must be positive".to_owned())
        })
        .transpose()?;
    let override_duration = record
        .duration_override_minutes
        .map(|minutes| {
            PlannedDuration::from_minutes(minutes)
                .ok_or_else(|| "external Plan duration override must be positive".to_owned())
        })
        .transpose()?;
    let status = match record.status.as_str() {
        "planned" => PlanStatus::Planned,
        "skipped" => PlanStatus::Skipped,
        "moved" => PlanStatus::MovedTo(
            record
                .moved_to_ymd
                .as_deref()
                .ok_or_else(|| "moved Plan is missing its destination date".to_owned())
                .and_then(|date| LocalDate::parse(date).map_err(|error| error.to_string()))?,
        ),
        other => return Err(format!("unknown Plan status: {other}")),
    };
    Plan::from_persisted_with_source_and_title(
        PlanId::new(record.id.clone()).map_err(|error| error.to_string())?,
        record
            .routine_id
            .clone()
            .map(frilday_core::RoutineId::new)
            .transpose()
            .map_err(|error| error.to_string())?,
        record.title.clone(),
        LocalDate::parse(&record.date).map_err(|error| error.to_string())?,
        baseline,
        override_duration,
        status,
        source,
    )
    .and_then(|plan| plan.with_scheduled_minute(record.scheduled_minute))
    .map_err(|error| error.to_string())
}

fn plan_to_record(plan: &Plan) -> Result<PlanRecord, String> {
    let source = match plan.source() {
        PlanSource::Local => PlanSourceRecord::default(),
        PlanSource::ExternalCalendar {
            identity,
            availability,
        } => PlanSourceRecord {
            kind: "externalCalendar".to_owned(),
            provider_id: Some(identity.provider_id().to_owned()),
            calendar_id: Some(identity.calendar_id().to_owned()),
            event_id: Some(identity.event_id().to_owned()),
            occurrence_id: identity.occurrence_id().map(str::to_owned),
            availability: match availability {
                ExternalPlanAvailability::Present => "present".to_owned(),
                ExternalPlanAvailability::Unavailable => "unavailable".to_owned(),
            },
        },
    };
    let (status, moved_to_ymd) = match plan.status() {
        PlanStatus::Planned => ("planned", None),
        PlanStatus::Skipped => ("skipped", None),
        PlanStatus::MovedTo(date) => ("moved", Some(date.to_string())),
    };
    Ok(PlanRecord {
        id: plan.id().to_string(),
        routine_id: plan.routine_id().map(ToString::to_string),
        title: plan.title().map(str::to_owned),
        date: plan.date().to_string(),
        baseline_duration_minutes: plan.baseline_duration().map(PlannedDuration::minutes),
        duration_override_minutes: plan.duration_override().map(PlannedDuration::minutes),
        scheduled_minute: plan.scheduled_minute(),
        status: status.to_owned(),
        moved_to_ymd,
        source,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use frilday_core::{LocalDate, Timestamp};

    fn event(date_ymd: &str, planned_duration_minutes: u32) -> NormalizedExternalEvent {
        NormalizedExternalEvent {
            provider_id: "calendar-provider".to_owned(),
            calendar_id: "calendar-1".to_owned(),
            event_id: "event-1".to_owned(),
            occurrence_id: Some("occurrence-1".to_owned()),
            title: "Rust study".to_owned(),
            date_ymd: date_ymd.to_owned(),
            planned_duration_minutes,
            start_minute: None,
        }
    }

    fn plan_for(event: &NormalizedExternalEvent) -> Plan {
        let identity = ExternalPlanIdentity::new(
            event.provider_id.clone(),
            event.calendar_id.clone(),
            event.event_id.clone(),
            event.occurrence_id.clone(),
        )
        .unwrap();
        Plan::from_external_with_title(
            identity,
            Some(event.title.clone()),
            LocalDate::parse(&event.date_ymd).unwrap(),
            PlannedDuration::from_minutes(event.planned_duration_minutes).unwrap(),
        )
    }

    #[test]
    fn same_source_identity_updates_one_plan_without_duplicates() {
        let initial = event("2026-01-05", 30);
        let mut updated = event("2026-01-06", 45);
        updated.event_id = initial.event_id.clone();
        updated.title = "Updated study".to_owned();
        let existing = plan_for(&initial);

        let reconciled =
            reconcile_external_plans(std::slice::from_ref(&existing), &[updated], &[], &[])
                .unwrap();

        assert_eq!(reconciled.len(), 1);
        assert_eq!(reconciled[0].id(), existing.id());
        assert_eq!(
            reconciled[0].date(),
            LocalDate::parse("2026-01-06").unwrap()
        );
        assert_eq!(reconciled[0].baseline_duration().unwrap().minutes(), 45);
        assert_eq!(reconciled[0].title(), Some("Updated study"));
        assert!(reconciled[0].source().is_available());
    }

    #[test]
    fn disappeared_event_is_retained_and_history_is_not_deleted() {
        let input = event("2026-01-05", 30);
        let existing = plan_for(&input);
        let session = Session::new(
            frilday_core::SessionId::new("session-1").unwrap(),
            None,
            Some(existing.id().clone()),
            LocalDate::parse("2026-01-05").unwrap(),
            Timestamp::from_unix_seconds(1_767_600_000),
            Some(Timestamp::from_unix_seconds(1_767_601_800)),
        )
        .unwrap();

        let reconciled = reconcile_external_plans(
            std::slice::from_ref(&existing),
            &[],
            &[],
            std::slice::from_ref(&session),
        )
        .unwrap();

        assert_eq!(reconciled.len(), 1);
        assert_eq!(reconciled[0].id(), existing.id());
        assert!(!reconciled[0].is_executable());
        assert!(reconciled[0].has_history(&[], std::slice::from_ref(&session)));
    }

    #[test]
    fn historical_snapshot_is_not_rewritten_by_an_upstream_update() {
        let initial = event("2026-01-05", 30);
        let existing = plan_for(&initial);
        let completion = Completion::for_plan(
            existing.id().clone(),
            LocalDate::parse("2026-01-05").unwrap(),
        );
        let updated = event("2026-01-06", 45);

        let reconciled = reconcile_external_plans(
            std::slice::from_ref(&existing),
            &[updated],
            std::slice::from_ref(&completion),
            &[],
        )
        .unwrap();

        assert_eq!(reconciled[0].date(), existing.date());
        assert_eq!(
            reconciled[0].baseline_duration(),
            existing.baseline_duration()
        );
        assert!(reconciled[0].source().is_available());
    }

    #[test]
    fn duplicate_incoming_identity_is_rejected() {
        let input = event("2026-01-05", 30);
        let error = reconcile_external_plans(&[], &[input.clone(), input], &[], &[]).unwrap_err();

        assert!(matches!(
            error,
            ExternalReconciliationError::DuplicateIdentity(_)
        ));
    }

    #[test]
    fn incremental_tombstone_only_marks_the_changed_identity_unavailable() {
        let first = event("2026-01-05", 30);
        let mut second = event("2026-01-06", 45);
        second.event_id = "event-2".to_owned();
        let existing = vec![plan_for(&first), plan_for(&second)];
        let changes = vec![ExternalEventChange::Remove {
            provider_id: first.provider_id.clone(),
            calendar_id: first.calendar_id.clone(),
            event_id: first.event_id.clone(),
            occurrence_id: first.occurrence_id.clone(),
            outside_window: false,
        }];
        let selected = HashSet::from(["calendar-1".to_owned()]);

        let reconciled = reconcile_external_plans_with_changes(
            &existing,
            &changes,
            &[],
            &[],
            ExternalReconciliationScope {
                provider_id: "calendar-provider",
                selected_calendar_ids: &selected,
                full_rescan_calendar_ids: &HashSet::new(),
                window: ExternalImportWindow::new(
                    LocalDate::parse("2026-01-01").unwrap(),
                    LocalDate::parse("2026-01-31").unwrap(),
                )
                .unwrap(),
            },
        )
        .unwrap();

        assert!(!reconciled[0].source().is_available());
        assert!(reconciled[1].source().is_available());
    }

    #[test]
    fn deselected_calendar_is_retained_but_not_executable() {
        let input = event("2026-01-05", 30);
        let existing = plan_for(&input);

        let reconciled = reconcile_external_plans_with_changes(
            std::slice::from_ref(&existing),
            &[],
            &[],
            &[],
            ExternalReconciliationScope {
                provider_id: "calendar-provider",
                selected_calendar_ids: &HashSet::new(),
                full_rescan_calendar_ids: &HashSet::new(),
                window: ExternalImportWindow::new(
                    LocalDate::parse("2026-01-01").unwrap(),
                    LocalDate::parse("2026-01-31").unwrap(),
                )
                .unwrap(),
            },
        )
        .unwrap();

        assert_eq!(reconciled.len(), 1);
        assert_eq!(reconciled[0].id(), existing.id());
        assert!(!reconciled[0].is_executable());
    }

    #[test]
    fn scoped_reconciliation_does_not_touch_plans_outside_the_import_window() {
        let existing_event = event("2026-02-01", 30);
        let existing = plan_for(&existing_event);
        let window = ExternalImportWindow::new(
            LocalDate::parse("2026-01-01").unwrap(),
            LocalDate::parse("2026-01-31").unwrap(),
        )
        .unwrap();

        let reconciled = reconcile_external_plans_in_window(
            std::slice::from_ref(&existing),
            &[],
            &[],
            &[],
            Some("calendar-provider"),
            Some(window),
        )
        .unwrap();

        assert!(reconciled[0].source().is_available());
    }

    #[test]
    fn persisted_import_is_repeat_safe_and_does_not_create_actual_time() {
        let incoming = event("2026-01-05", 90);
        let window = ExternalImportWindow::new(
            LocalDate::parse("2026-01-01").unwrap(),
            LocalDate::parse("2026-01-31").unwrap(),
        )
        .unwrap();
        let first = reconcile_external_plan_records(
            &[],
            std::slice::from_ref(&incoming),
            &[],
            &[],
            "calendar-provider",
            window,
        )
        .unwrap();
        let second = reconcile_external_plan_records(
            &first,
            std::slice::from_ref(&incoming),
            &[],
            &[],
            "calendar-provider",
            window,
        )
        .unwrap();

        assert_eq!(first, second);
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].title.as_deref(), Some("Rust study"));
        assert_eq!(second[0].baseline_duration_minutes, Some(90));
    }

    #[test]
    fn persisted_history_protects_the_external_snapshot() {
        let initial = event("2026-01-05", 30);
        let window = ExternalImportWindow::new(
            LocalDate::parse("2026-01-01").unwrap(),
            LocalDate::parse("2026-01-31").unwrap(),
        )
        .unwrap();
        let existing = reconcile_external_plan_records(
            &[],
            std::slice::from_ref(&initial),
            &[],
            &[],
            "calendar-provider",
            window,
        )
        .unwrap();
        let completion = CompletionRecord {
            task_id: "external".to_owned(),
            plan_id: Some(existing[0].id.clone()),
            date: initial.date_ymd.clone(),
        };
        let mut updated = initial.clone();
        updated.date_ymd = "2026-01-06".to_owned();
        updated.planned_duration_minutes = 60;
        updated.title = "Changed upstream".to_owned();

        let reconciled = reconcile_external_plan_records(
            &existing,
            &[updated],
            &[completion],
            &[],
            "calendar-provider",
            window,
        )
        .unwrap();

        assert_eq!(reconciled[0].date, "2026-01-05");
        assert_eq!(reconciled[0].baseline_duration_minutes, Some(30));
        assert_eq!(reconciled[0].title.as_deref(), Some("Rust study"));
    }

    fn identity(calendar: &str, event: &str) -> EventIdentity {
        EventIdentity {
            provider_id: "calendar-provider".to_owned(),
            calendar_id: calendar.to_owned(),
            event_id: event.to_owned(),
            occurrence_id: None,
        }
    }

    fn timed(title: &str, seconds: i64) -> TimedEvent<'_> {
        TimedEvent {
            title,
            start_date: LocalDate::parse("2026-01-05").unwrap(),
            start_minute: 23 * 60,
            duration_seconds: seconds,
        }
    }

    fn january() -> ExternalImportWindow {
        ExternalImportWindow::parse("2026-01-01", "2026-01-31").unwrap()
    }

    fn data(plans: Vec<PlanRecord>) -> AppData {
        serde_json::from_value(serde_json::json!({
            "tasks": [], "completions": [], "timeEntries": [], "taskDailyMemos": [],
            "plans": plans,
        }))
        .unwrap()
    }

    fn read(calendar: &str, events: &[(&str, &str)], complete: bool) -> CalendarRead {
        CalendarRead {
            calendar_id: calendar.to_owned(),
            changes: events
                .iter()
                .map(|(id, title)| {
                    ExternalEventChange::from_event(
                        identity(calendar, id),
                        Some(timed(title, 1_800)),
                        "FrilDay",
                        EventFilter::TaggedOrDedicated,
                    )
                })
                .collect(),
            window: january(),
            complete,
        }
    }

    fn apply(data: &mut AppData, reads: &[CalendarRead]) -> ExternalPlanUpdate {
        let update = reconcile_calendar_reads(data, "calendar-provider", reads).unwrap();
        for plan in &update.changed {
            match data.plans.iter_mut().find(|stored| stored.id == plan.id) {
                Some(stored) => *stored = plan.clone(),
                None => data.plans.push(plan.clone()),
            }
        }
        update
    }

    #[test]
    fn the_import_convention_is_shared_and_case_sensitive() {
        use EventFilter::{AllTimed, TaggedOrDedicated};
        for (title, calendar, filter, expected) in [
            (" [frilday]  Rust ", "Work", TaggedOrDedicated, Some("Rust")),
            ("[frilday] Rust", "FrilDay", TaggedOrDedicated, Some("Rust")),
            ("Rust", " FrilDay ", TaggedOrDedicated, Some("Rust")),
            ("Rust", "Work", TaggedOrDedicated, None),
            ("[FrilDay] Rust", "frilday", TaggedOrDedicated, None),
            ("Rust", "Work", AllTimed, Some("Rust")),
            ("[frilday]", "FrilDay", AllTimed, None),
            ("  ", "FrilDay", AllTimed, None),
        ] {
            assert_eq!(plan_title(title, calendar, filter), expected, "{title}");
        }
        for (seconds, expected) in [
            (-60, None),
            (59, None),
            (119, Some(1)),
            (43_259, Some(720)),
            (43_260, None),
        ] {
            assert_eq!(planned_minutes(seconds), expected);
        }
    }

    #[test]
    fn an_event_past_midnight_stays_on_its_start_date() {
        let change = ExternalEventChange::from_event(
            identity("calendar-1", "event-1"),
            Some(timed("[frilday] Late", 7_200)),
            "Work",
            EventFilter::default(),
        );
        let ExternalEventChange::Upsert(event) = &change else {
            panic!("expected an event");
        };
        assert_eq!(event.date_ymd, "2026-01-05");
        assert_eq!(event.planned_duration_minutes, 120);
        assert_eq!(event.start_minute, Some(1_380));
        assert!(!change.clone().within(january()).is_removal());
        let later = ExternalImportWindow::parse("2026-01-06", "2026-01-31").unwrap();
        assert!(change.within(later).is_removal());
        assert!(ExternalImportWindow::parse("2026-01-31", "2026-01-01").is_err());
    }

    #[test]
    fn a_read_changes_only_its_own_calendar() {
        let mut data = data(vec![]);
        let first = apply(
            &mut data,
            &[
                read("calendar-1", &[("a", "A"), ("b", "B")], true),
                read("calendar-2", &[("a", "Other")], true),
            ],
        );
        assert_eq!((first.added, first.changed.len()), (3, 3));
        let mut foreign = data.plans[0].clone();
        foreign.id = "one-off:1".to_owned();
        foreign.source = PlanSourceRecord::default();
        data.plans.push(foreign.clone());

        let again = apply(
            &mut data,
            &[read("calendar-1", &[("a", "A"), ("b", "B")], true)],
        );
        assert_eq!(again, ExternalPlanUpdate::default());

        // An incremental read says nothing about events it leaves out.
        let partial = apply(&mut data, &[read("calendar-1", &[("a", "A2")], false)]);
        assert_eq!((partial.updated, partial.made_unavailable), (1, 0));

        let gone = apply(&mut data, &[read("calendar-1", &[("a", "A2")], true)]);
        assert_eq!((gone.updated, gone.made_unavailable), (0, 1));
        let availability = |plans: &[PlanRecord]| {
            plans
                .iter()
                .map(|plan| plan.source.availability.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            availability(&data.plans),
            ["present", "unavailable", "present", "present"]
        );
        assert_eq!(data.plans[3], foreign);

        let deselected = reconcile_calendar_selection(
            &data.plans,
            "calendar-provider",
            &HashSet::from(["calendar-1".to_owned()]),
        );
        assert_eq!(deselected.len(), 1);
        assert_eq!(
            deselected[0].source.calendar_id.as_deref(),
            Some("calendar-2")
        );
        assert!(reconcile_calendar_selection(&data.plans, "another", &HashSet::new()).is_empty());
    }

    #[test]
    fn tracked_history_is_kept_and_reported() {
        let mut data = data(vec![]);
        apply(
            &mut data,
            &[read("calendar-1", &[("a", "A"), ("b", "B")], true)],
        );
        data.completions.push(CompletionRecord {
            task_id: data.plans[0].id.clone(),
            plan_id: Some(data.plans[0].id.clone()),
            date: "2026-01-05".to_owned(),
        });
        let update = apply(
            &mut data,
            &[read("calendar-1", &[("a", "A2"), ("b", "B2")], true)],
        );
        assert_eq!((update.preserved_with_history, update.updated), (1, 1));
        assert_eq!(data.plans[0].title.as_deref(), Some("A"));
        assert_eq!(data.plans[1].title.as_deref(), Some("B2"));

        let removed = apply(&mut data, &[read("calendar-1", &[], true)]);
        assert_eq!(removed.made_unavailable, 2);
        assert_eq!(data.plans[0].title.as_deref(), Some("A"));
    }

    #[test]
    fn an_event_outside_the_window_only_affects_a_plan_inside_it() {
        let window = |start, end| ExternalImportWindow::parse(start, end).unwrap();
        let outside = |event_id: &str, window| CalendarRead {
            calendar_id: "calendar-1".to_owned(),
            changes: vec![ExternalEventChange::from_event(
                identity("calendar-1", event_id),
                Some(timed("A", 1_800)),
                "FrilDay",
                EventFilter::TaggedOrDedicated,
            )
            .within(window)],
            window,
            complete: true,
        };
        let mut stored = data(vec![]);
        apply(&mut stored, &[read("calendar-1", &[("a", "A")], true)]);

        // The next month: last month's Plan keeps its planned time.
        let mut next_month = stored.clone();
        let update = apply(
            &mut next_month,
            &[outside("a", window("2026-02-01", "2026-02-28"))],
        );
        assert_eq!(update, ExternalPlanUpdate::default());

        // The event moved from the 20th, inside the window, to the 5th.
        let mut moved = stored.clone();
        moved.plans[0].date = "2026-01-20".to_owned();
        let update = apply(
            &mut moved,
            &[outside("a", window("2026-01-19", "2026-01-25"))],
        );
        assert_eq!(update.made_unavailable, 1);
    }
}
