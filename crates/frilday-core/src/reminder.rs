use std::{collections::BTreeSet, fmt};

use crate::{
    date::{LocalDate, Weekday},
    ids::ReminderId,
    plan::Plan,
    time::Timestamp,
};

const MAX_LABEL_CHARS: usize = 160;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReminderTargetKind {
    Routine,
    Plan,
    Reading,
    Review,
    Custom,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReminderRule {
    Once,
    Daily,
    Weekdays(Vec<Weekday>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReminderError {
    EmptyWeekdaySchedule,
    InvalidTime,
    InvalidTarget,
    LabelTooLong,
}

impl fmt::Display for ReminderError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::EmptyWeekdaySchedule => "a selected-weekday reminder needs at least one day",
            Self::InvalidTime => "reminder time must be within the local day",
            Self::InvalidTarget => "reminder target is invalid",
            Self::LabelTooLong => "reminder label exceeds the supported length",
        })
    }
}

impl std::error::Error for ReminderError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReminderSchedule {
    id: ReminderId,
    target_kind: ReminderTargetKind,
    target_id: Option<String>,
    label: Option<String>,
    start_date: LocalDate,
    minute_of_day: u16,
    rule: ReminderRule,
    enabled: bool,
    created_at: Timestamp,
    updated_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReminderScheduleInput {
    pub id: ReminderId,
    pub target_kind: ReminderTargetKind,
    pub target_id: Option<String>,
    pub label: Option<String>,
    pub start_date: LocalDate,
    pub minute_of_day: u16,
    pub rule: ReminderRule,
    pub enabled: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

impl ReminderSchedule {
    /// Reschedule the plan's own one-time reminder on its execution date.
    /// Reopening an editor must never create an alarm for an elapsed minute.
    pub fn upcoming_plan(
        id: ReminderId,
        plan: &Plan,
        label: Option<String>,
        clock: ReminderClock,
    ) -> Result<Option<Self>, ReminderError> {
        if clock.minute_of_day >= 24 * 60 {
            return Err(ReminderError::InvalidTime);
        }
        let Some(minute_of_day) = plan.scheduled_minute() else {
            return Ok(None);
        };
        let start_date = plan.effective_date();
        if !plan.is_executable() || (start_date, minute_of_day) <= (clock.date, clock.minute_of_day)
        {
            return Ok(None);
        }
        Self::new(ReminderScheduleInput {
            id,
            target_kind: ReminderTargetKind::Plan,
            target_id: Some(plan.id().to_string()),
            label: plan.title().map(str::to_owned).or(label),
            start_date,
            minute_of_day,
            rule: ReminderRule::Once,
            enabled: true,
            created_at: clock.now,
            updated_at: clock.now,
        })
        .map(Some)
    }

    pub fn new(input: ReminderScheduleInput) -> Result<Self, ReminderError> {
        if input.minute_of_day >= 24 * 60 {
            return Err(ReminderError::InvalidTime);
        }
        let target_id = normalize(input.target_id);
        if matches!(
            input.target_kind,
            ReminderTargetKind::Routine | ReminderTargetKind::Plan | ReminderTargetKind::Reading
        ) && target_id.is_none()
        {
            return Err(ReminderError::InvalidTarget);
        }
        let label = normalize(input.label);
        if label
            .as_ref()
            .is_some_and(|value| value.chars().count() > MAX_LABEL_CHARS)
        {
            return Err(ReminderError::LabelTooLong);
        }
        let rule = match input.rule {
            ReminderRule::Once => ReminderRule::Once,
            ReminderRule::Daily => ReminderRule::Daily,
            ReminderRule::Weekdays(days) => {
                let days = days.into_iter().collect::<BTreeSet<_>>();
                if days.is_empty() {
                    return Err(ReminderError::EmptyWeekdaySchedule);
                }
                ReminderRule::Weekdays(days.into_iter().collect())
            }
        };
        Ok(Self {
            id: input.id,
            target_kind: input.target_kind,
            target_id,
            label,
            start_date: input.start_date,
            minute_of_day: input.minute_of_day,
            rule,
            enabled: input.enabled,
            created_at: input.created_at,
            updated_at: input.updated_at,
        })
    }

    pub fn id(&self) -> &ReminderId {
        &self.id
    }
    pub const fn target_kind(&self) -> ReminderTargetKind {
        self.target_kind
    }
    pub fn target_id(&self) -> Option<&str> {
        self.target_id.as_deref()
    }
    pub fn label(&self) -> Option<&str> {
        self.label.as_deref()
    }
    pub const fn start_date(&self) -> LocalDate {
        self.start_date
    }
    pub const fn minute_of_day(&self) -> u16 {
        self.minute_of_day
    }
    pub fn rule(&self) -> &ReminderRule {
        &self.rule
    }
    pub const fn is_enabled(&self) -> bool {
        self.enabled
    }
    pub const fn created_at(&self) -> Timestamp {
        self.created_at
    }
    pub const fn updated_at(&self) -> Timestamp {
        self.updated_at
    }

    pub fn is_scheduled_on(&self, date: LocalDate) -> bool {
        if !self.enabled || date < self.start_date {
            return false;
        }
        match &self.rule {
            ReminderRule::Once => date == self.start_date,
            ReminderRule::Daily => true,
            ReminderRule::Weekdays(days) => days.contains(&date.weekday()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReminderDueState {
    BeforeDue,
    Due { delayed: bool },
    Missed,
    Resolved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReminderOccurrenceState {
    Scheduled,
    Claimed,
    Delivered,
    DeliveredDelayed,
    Missed,
    PermissionDenied,
    Cancelled,
}

/// The device's local date and minute, with the instant they were read at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReminderClock {
    pub date: LocalDate,
    pub minute_of_day: u16,
    pub now: Timestamp,
}

pub fn reminder_due_state(
    schedule: &ReminderSchedule,
    occurrence_date: LocalDate,
    occurrence_state: ReminderOccurrenceState,
    snoozed_until: Option<Timestamp>,
    clock: ReminderClock,
    late_window_minutes: u16,
) -> ReminderDueState {
    if !schedule.is_scheduled_on(occurrence_date) {
        return ReminderDueState::Resolved;
    }
    if matches!(
        occurrence_state,
        ReminderOccurrenceState::Delivered
            | ReminderOccurrenceState::DeliveredDelayed
            | ReminderOccurrenceState::Missed
            | ReminderOccurrenceState::PermissionDenied
            | ReminderOccurrenceState::Cancelled
            | ReminderOccurrenceState::Claimed
    ) {
        return ReminderDueState::Resolved;
    }
    if let Some(snoozed_until) = snoozed_until {
        return if clock.now >= snoozed_until {
            ReminderDueState::Due { delayed: false }
        } else {
            ReminderDueState::BeforeDue
        };
    }
    if occurrence_date < clock.date {
        return ReminderDueState::Missed;
    }
    if occurrence_date > clock.date || clock.minute_of_day < schedule.minute_of_day {
        return ReminderDueState::BeforeDue;
    }
    let lateness = clock.minute_of_day - schedule.minute_of_day;
    if lateness > late_window_minutes {
        ReminderDueState::Missed
    } else {
        ReminderDueState::Due {
            delayed: lateness > 0,
        }
    }
}

fn normalize(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schedule(rule: ReminderRule) -> ReminderSchedule {
        ReminderSchedule::new(ReminderScheduleInput {
            id: ReminderId::new("reminder-1").unwrap(),
            target_kind: ReminderTargetKind::Custom,
            target_id: None,
            label: Some("  Review notes  ".to_owned()),
            start_date: LocalDate::parse("2026-01-05").unwrap(),
            minute_of_day: 18 * 60,
            rule,
            enabled: true,
            created_at: Timestamp::from_unix_millis(1_000),
            updated_at: Timestamp::from_unix_millis(1_000),
        })
        .unwrap()
    }

    #[test]
    fn once_daily_and_weekday_rules_apply_at_local_date_boundaries() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let next = LocalDate::parse("2026-01-06").unwrap();
        assert!(schedule(ReminderRule::Once).is_scheduled_on(date));
        assert!(!schedule(ReminderRule::Once).is_scheduled_on(next));
        assert!(schedule(ReminderRule::Daily).is_scheduled_on(next));
        assert!(schedule(ReminderRule::Weekdays(vec![Weekday::Tue])).is_scheduled_on(next));
        assert!(!schedule(ReminderRule::Weekdays(vec![Weekday::Tue])).is_scheduled_on(date));
    }

    #[test]
    fn due_reconciliation_distinguishes_due_delayed_missed_snoozed_and_resolved() {
        let schedule = schedule(ReminderRule::Daily);
        let date = LocalDate::parse("2026-01-05").unwrap();
        let now = Timestamp::from_unix_millis(1_767_622_000_000);
        let state = |minute, occurrence_state, snoozed| {
            reminder_due_state(
                &schedule,
                date,
                occurrence_state,
                snoozed,
                ReminderClock {
                    date,
                    minute_of_day: minute,
                    now,
                },
                5,
            )
        };
        assert_eq!(
            state(1_079, ReminderOccurrenceState::Scheduled, None),
            ReminderDueState::BeforeDue
        );
        assert_eq!(
            state(1_080, ReminderOccurrenceState::Scheduled, None),
            ReminderDueState::Due { delayed: false }
        );
        assert_eq!(
            state(1_084, ReminderOccurrenceState::Scheduled, None),
            ReminderDueState::Due { delayed: true }
        );
        assert_eq!(
            state(1_086, ReminderOccurrenceState::Scheduled, None),
            ReminderDueState::Missed
        );
        assert_eq!(
            state(1_080, ReminderOccurrenceState::Delivered, None),
            ReminderDueState::Resolved
        );
        assert_eq!(
            state(
                1_080,
                ReminderOccurrenceState::Scheduled,
                Some(Timestamp::from_unix_millis(now.unix_millis() + 60_000))
            ),
            ReminderDueState::BeforeDue
        );
    }

    #[test]
    fn invalid_recurrence_and_target_are_rejected() {
        assert!(
            ReminderSchedule::new(ReminderScheduleInput {
                id: ReminderId::new("missing-days").unwrap(),
                target_kind: ReminderTargetKind::Plan,
                target_id: Some("plan-1".to_owned()),
                label: None,
                start_date: LocalDate::parse("2026-01-05").unwrap(),
                minute_of_day: 1_440,
                rule: ReminderRule::Weekdays(vec![]),
                enabled: true,
                created_at: Timestamp::from_unix_millis(1),
                updated_at: Timestamp::from_unix_millis(1),
            })
            .is_err()
        );
        assert!(
            ReminderSchedule::new(ReminderScheduleInput {
                id: ReminderId::new("missing-target").unwrap(),
                target_kind: ReminderTargetKind::Plan,
                target_id: None,
                label: None,
                start_date: LocalDate::parse("2026-01-05").unwrap(),
                minute_of_day: 60,
                rule: ReminderRule::Once,
                enabled: true,
                created_at: Timestamp::from_unix_millis(1),
                updated_at: Timestamp::from_unix_millis(1),
            })
            .is_err()
        );
    }
}
