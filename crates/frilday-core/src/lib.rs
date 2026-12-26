//! Reusable FrilDay business rules.
//!
//! This crate contains date, schedule, planning, completion, session, and
//! planned-versus-actual aggregation rules. It intentionally has no runtime,
//! UI, transport, or persistence dependencies.

pub mod completion;
pub mod date;
pub mod ids;
pub mod journal;
pub mod plan;
pub mod planning;
pub mod reading;
pub mod reminder;
pub mod review;
pub mod routine;
pub mod routine_analytics;
pub mod schedule;
pub mod session;
pub mod source;
pub mod stats;
pub mod time;
pub mod timer;

pub use completion::{
    Completion, completion_count_for_routine, is_completed_for_plan, is_completed_on,
    toggle_plan_completion, toggle_routine_completion, toggle_routine_completion_for_plan,
};
pub use date::{DateError, LocalDate, Weekday};
pub use ids::{IdError, JournalEntryId, PlanId, ReadingItemId, ReminderId, RoutineId, SessionId};
pub use journal::{JournalEntry, JournalEntryInput, JournalError};
pub use plan::{Plan, PlanError, PlanStatus};
pub use planning::{
    RoutinePlanTarget, has_virtual_plan_on_date, resolve_plan, resolve_plans,
    resolve_standalone_plans,
};
pub use reading::{
    ReadingAcknowledgement, ReadingDue, ReadingError, ReadingItem, ReadingItemInput,
    ReadingSchedule, reading_due_on_date, reindex_reading_items, set_reading_status,
};
pub use reminder::{
    ReminderClock, ReminderDueState, ReminderError, ReminderOccurrenceState, ReminderRule,
    ReminderSchedule, ReminderScheduleInput, ReminderTargetKind, reminder_due_state,
};
pub use review::{
    ReviewDay, ReviewPeriod, ReviewTotals, RoutineReview, review_for_date, review_for_range,
    review_for_week,
};
pub use routine::{Routine, RoutineError};
pub use routine_analytics::{
    AverageBasis, AverageMetric, ComparisonRange, NOMINAL_DAY_MINUTES, RoutineAnalytics,
    RoutineAnalyticsPeriod, RoutineAnalyticsPeriodKind, RoutineAnalyticsSummary, RoutineAverages,
    RoutineComparisonItem, RoutineDayPoint, RoutineDayStatus, RoutinePeriodDelta,
    RoutineTrendBucket, RoutinesComparison, analyze_routine, compare_routines_for_range,
};
pub use schedule::{
    CustomSchedule, ScheduleError, ScheduleRule, completed_dates_between, effective_start_on,
    eligible_dates_between, is_eligible_on, visible_dates_between,
};
pub use session::{
    Session, SessionError, SessionLedger, open_session, pause_session_for_routine,
    resume_session_for_routine, running_routine_id, running_session, start_session,
    stop_session_for_routine, validate_no_concurrent_sessions,
};
pub use source::{ExternalPlanAvailability, ExternalPlanIdentity, PlanSource, PlanSourceError};
pub use stats::{
    CompletionTotals, DailyTotals, RoutineCategory, RoutineStatsTarget, TimeTotals,
    WeeklyCompletionStats, WeeklyTotals, actual_minutes_for_routine, aggregate_for_date,
    aggregate_for_week, completion_stats_between, completion_stats_between_with_plans,
    completion_stats_for_week, completion_stats_for_week_with_plans,
};
pub use time::{ActualDuration, PlannedDuration, Timestamp};
pub use timer::{
    TargetReachedSession, target_reached_sessions_at, target_reached_sessions_at_with_plans,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn routine() -> Routine {
        Routine::new(
            RoutineId::new("routine-1").unwrap(),
            "Focus",
            "",
            PlannedDuration::from_minutes(30).unwrap(),
            ScheduleRule::Weekdays,
            Timestamp::from_unix_seconds(1_767_225_600),
        )
        .unwrap()
    }

    #[test]
    fn routine_schedule_respects_start_date_and_archiving() {
        let mut routine = routine();
        let created = LocalDate::parse("2026-01-01").unwrap();
        let monday = LocalDate::parse("2026-01-05").unwrap();
        assert!(is_eligible_on(&routine, monday, created));

        routine.set_starts_on(Some(LocalDate::parse("2025-12-01").unwrap()));
        assert_eq!(effective_start_on(&routine, created), created);

        let mut archived = routine.clone();
        archived.archive();
        assert!(!is_eligible_on(&archived, monday, created));
    }

    #[test]
    fn visible_schedule_applies_lifetime_occurrence_limit_and_keeps_history() {
        let mut routine = routine();
        routine.set_occurrence_limit(Some(2)).unwrap();
        let created = LocalDate::parse("2026-01-01").unwrap();
        let monday = LocalDate::parse("2026-01-05").unwrap();
        let completions = vec![Completion::for_routine(routine.id().clone(), monday)];

        assert_eq!(
            visible_dates_between(
                &routine,
                monday,
                monday.checked_add_days(6).unwrap(),
                created,
                &completions,
            ),
            vec![monday]
        );
    }

    #[test]
    fn occurrence_limit_is_consumed_by_incomplete_prior_occurrences() {
        let mut routine = routine();
        routine.set_occurrence_limit(Some(3)).unwrap();
        let first_week = LocalDate::parse("2026-01-05").unwrap();
        let second_week = LocalDate::parse("2026-01-12").unwrap();

        assert_eq!(
            visible_dates_between(
                &routine,
                first_week,
                first_week.checked_add_days(6).unwrap(),
                first_week,
                &[],
            ),
            vec![
                first_week,
                first_week.checked_add_days(1).unwrap(),
                first_week.checked_add_days(2).unwrap()
            ]
        );
        assert!(
            visible_dates_between(
                &routine,
                second_week,
                second_week.checked_add_days(6).unwrap(),
                first_week,
                &[],
            )
            .is_empty()
        );
    }

    #[test]
    fn completion_limit_does_not_silently_limit_future_occurrences() {
        let mut routine = routine();
        routine.set_completion_limit(Some(2)).unwrap();
        let start = LocalDate::parse("2026-01-05").unwrap();

        assert_eq!(
            visible_dates_between(
                &routine,
                start,
                start.checked_add_days(2).unwrap(),
                LocalDate::parse("2026-01-01").unwrap(),
                &[],
            ),
            vec![
                start,
                start.checked_add_days(1).unwrap(),
                start.checked_add_days(2).unwrap()
            ]
        );
    }

    #[test]
    fn schedule_start_after_week_beginning_excludes_earlier_weekdays() {
        let mut routine = routine();
        routine.set_starts_on(Some(LocalDate::parse("2026-01-08").unwrap()));
        let week_start = LocalDate::parse("2026-01-05").unwrap();

        assert_eq!(
            visible_dates_between(
                &routine,
                week_start,
                week_start.checked_add_days(6).unwrap(),
                LocalDate::parse("2026-01-01").unwrap(),
                &[],
            ),
            vec![
                LocalDate::parse("2026-01-08").unwrap(),
                LocalDate::parse("2026-01-09").unwrap()
            ]
        );
    }

    #[test]
    fn custom_schedule_requires_a_day_and_normalizes_duplicates() {
        assert_eq!(
            ScheduleRule::custom([Weekday::Fri, Weekday::Mon, Weekday::Fri])
                .unwrap()
                .days(),
            vec![Weekday::Mon, Weekday::Fri]
        );
        assert_eq!(
            ScheduleRule::custom(std::iter::empty()),
            Err(ScheduleError::EmptyCustomSchedule)
        );
    }

    #[test]
    fn completion_is_independent_from_session_time() {
        let routine = routine();
        let routine_id = routine.id().clone();
        let date = LocalDate::parse("2026-01-05").unwrap();
        let completions = toggle_routine_completion(&[], routine_id.clone(), date);
        assert!(is_completed_on(&completions, &routine_id, date));
        assert_eq!(completions[0].date(), date);
    }

    #[test]
    fn running_session_duration_is_derived_and_overtime_is_preserved() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let routine_id = RoutineId::new("routine-1").unwrap();
        let start = Timestamp::from_unix_seconds(1_767_600_000);
        let end = Timestamp::from_unix_seconds(1_767_605_400);
        let mut session = Session::start(
            SessionId::new("session-1").unwrap(),
            Some(routine_id),
            None,
            date,
            start,
        )
        .unwrap();
        assert_eq!(session.actual_duration_at(end).minutes(), 90);
        assert_eq!(session.stop(end).unwrap().minutes(), 90);
    }

    #[test]
    fn durable_session_lifecycle_excludes_paused_time() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let routine_id = RoutineId::new("routine-1").unwrap();
        let start = Timestamp::from_unix_seconds(1_767_600_000);
        let paused = Timestamp::from_unix_seconds(1_767_600_600);
        let resumed = Timestamp::from_unix_seconds(1_767_600_780);
        let finished = Timestamp::from_unix_seconds(1_767_601_380);
        let mut session = Session::start(
            SessionId::new("session-1").unwrap(),
            Some(routine_id.clone()),
            None,
            date,
            start,
        )
        .unwrap();

        assert_eq!(session.pause(paused).unwrap().minutes(), 10);
        assert!(session.is_paused());
        assert_eq!(session.actual_duration_at(finished).minutes(), 10);
        session.resume(resumed).unwrap();
        assert!(session.is_running());
        assert_eq!(session.finish(finished).unwrap().minutes(), 20);
        assert_eq!(session.actual_duration().unwrap().minutes(), 20);
        assert_eq!(session.accumulated_millis(), 1_200_000);
        assert!(session.ended_at().is_some());

        let restored_running = Session::from_persisted(
            SessionId::new("session-running").unwrap(),
            Some(routine_id.clone()),
            None,
            date,
            start,
            None,
            600_000,
            Some(resumed),
            None,
        )
        .unwrap();
        assert_eq!(
            restored_running
                .actual_duration_at(Timestamp::from_unix_seconds(1_767_601_080))
                .minutes(),
            15
        );

        let restored_paused = Session::from_persisted(
            SessionId::new("session-paused").unwrap(),
            Some(routine_id),
            None,
            date,
            start,
            None,
            600_000,
            None,
            Some(paused),
        )
        .unwrap();
        assert!(restored_paused.is_paused());
        assert_eq!(restored_paused.actual_duration_at(finished).minutes(), 10);
    }

    #[test]
    fn target_crossing_keeps_running_time_as_overtime() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let session = Session::start(
            SessionId::new("session-1").unwrap(),
            Some(RoutineId::new("routine-1").unwrap()),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
        )
        .unwrap();

        assert_eq!(
            session
                .actual_duration_at(Timestamp::from_unix_seconds(1_767_602_100))
                .minutes(),
            35
        );
        assert!(session.is_running());
    }

    #[test]
    fn backwards_clock_transitions_are_rejected_without_mutating_state() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let start = Timestamp::from_unix_seconds(1_767_600_000);
        let mut session = Session::start(
            SessionId::new("session-1").unwrap(),
            Some(RoutineId::new("routine-1").unwrap()),
            None,
            date,
            start,
        )
        .unwrap();

        assert_eq!(
            session.pause(Timestamp::from_unix_seconds(1_767_599_999)),
            Err(SessionError::ClockMovedBackwards)
        );
        session
            .pause(Timestamp::from_unix_seconds(1_767_600_600))
            .unwrap();
        assert_eq!(
            session.resume(Timestamp::from_unix_seconds(1_767_600_599)),
            Err(SessionError::ClockMovedBackwards)
        );
        assert!(session.is_paused());
    }

    #[test]
    fn only_one_running_session_is_allowed() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let routine_id = RoutineId::new("routine-1").unwrap();
        let first = Session::start(
            SessionId::new("session-1").unwrap(),
            Some(routine_id.clone()),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
        )
        .unwrap();
        let second = Session::start(
            SessionId::new("session-2").unwrap(),
            Some(routine_id),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_600_060),
        )
        .unwrap();
        assert_eq!(
            validate_no_concurrent_sessions(&[first, second]),
            Err(SessionError::MultipleRunningSessions)
        );
    }

    #[test]
    fn daily_and_weekly_totals_keep_planned_and_actual_separate() {
        let routine = routine();
        let date = LocalDate::parse("2026-01-05").unwrap();
        let plan = Plan::new(
            PlanId::new("plan-1").unwrap(),
            Some(routine.id().clone()),
            date,
            routine.planned_duration(),
        );
        let session = Session::new(
            SessionId::new("session-1").unwrap(),
            Some(routine.id().clone()),
            Some(plan.id().clone()),
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
            Some(Timestamp::from_unix_seconds(1_767_605_400)),
        )
        .unwrap();
        let totals = aggregate_for_date(
            &[plan],
            &[session],
            date,
            Timestamp::from_unix_seconds(1_767_610_000),
        );
        assert_eq!(totals.planned_minutes(), 30);
        assert_eq!(totals.actual_minutes(), 90);
        assert_eq!(totals.variance_minutes(), 60);
    }

    #[test]
    fn plan_override_and_status_do_not_change_the_routine() {
        let routine = routine();
        let date = LocalDate::parse("2026-01-05").unwrap();
        let moved_date = LocalDate::parse("2026-01-06").unwrap();
        let mut plan = Plan::new(
            PlanId::new("plan-1").unwrap(),
            Some(routine.id().clone()),
            date,
            routine.planned_duration(),
        );

        plan.set_duration_override(Some(PlannedDuration::from_minutes(45).unwrap()));
        assert_eq!(plan.planned_duration().unwrap().minutes(), 45);
        plan.move_to(moved_date);
        assert_eq!(plan.effective_date(), moved_date);
        plan.skip();
        assert!(!plan.is_executable());
        assert_eq!(routine.planned_duration().unwrap().minutes(), 30);
    }

    #[test]
    fn completion_toggle_supports_plan_keys_without_touching_routine_keys() {
        let routine_id = RoutineId::new("routine-1").unwrap();
        let plan_id = PlanId::new("plan-1").unwrap();
        let date = LocalDate::parse("2026-01-05").unwrap();
        let initial = vec![Completion::for_routine(routine_id.clone(), date)];
        let next = toggle_plan_completion(&initial, plan_id.clone(), date);
        assert!(is_completed_on(&next, &routine_id, date));
        assert!(is_completed_for_plan(&next, &plan_id, date));
        assert_eq!(toggle_plan_completion(&next, plan_id, date).len(), 1);
    }

    #[test]
    fn completion_toggle_can_bind_a_routine_date_to_its_plan() {
        let routine_id = RoutineId::new("routine-1").unwrap();
        let plan_id = PlanId::new("plan-1").unwrap();
        let date = LocalDate::parse("2026-01-05").unwrap();
        let next =
            toggle_routine_completion_for_plan(&[], routine_id.clone(), plan_id.clone(), date);

        assert_eq!(next[0].routine_id(), Some(&routine_id));
        assert_eq!(next[0].plan_id(), Some(&plan_id));
        assert_eq!(
            toggle_routine_completion_for_plan(&next, routine_id, plan_id, date),
            Vec::new()
        );
    }

    #[test]
    fn session_ledger_enforces_unique_ids_and_one_running_session() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let routine_id = RoutineId::new("routine-1").unwrap();
        let first = Session::start(
            SessionId::new("session-1").unwrap(),
            Some(routine_id.clone()),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
        )
        .unwrap();
        let mut ledger = SessionLedger::default();
        ledger.start(first.clone()).unwrap();
        assert_eq!(ledger.start(first), Err(SessionError::DuplicateSessionId));

        let second = Session::start(
            SessionId::new("session-2").unwrap(),
            Some(routine_id),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_600_060),
        )
        .unwrap();
        assert_eq!(
            ledger.start(second),
            Err(SessionError::MultipleRunningSessions)
        );
        assert!(SessionLedger::default().active().is_none());
        assert!(PlannedDuration::from_minutes(0).is_none());
    }

    #[test]
    fn paused_session_must_be_finished_before_starting_another() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let start = Timestamp::from_unix_seconds(1_767_600_000);
        let mut paused = Session::start(
            SessionId::new("session-1").unwrap(),
            Some(RoutineId::new("routine-1").unwrap()),
            None,
            date,
            start,
        )
        .unwrap();
        paused
            .pause(Timestamp::from_unix_seconds(1_767_600_600))
            .unwrap();
        let next = Session::start(
            SessionId::new("session-2").unwrap(),
            Some(RoutineId::new("routine-2").unwrap()),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_601_200),
        )
        .unwrap();

        assert_eq!(
            start_session(&[paused], next, Timestamp::from_unix_seconds(1_767_601_200),),
            Err(SessionError::OpenSessionAlreadyExists)
        );
    }

    #[test]
    fn completed_history_survives_schedule_changes_and_archiving() {
        let mut routine = routine();
        let created = LocalDate::parse("2026-01-01").unwrap();
        let saturday = LocalDate::parse("2026-01-10").unwrap();
        let completions = vec![Completion::for_routine(routine.id().clone(), saturday)];

        routine.archive();
        assert_eq!(
            visible_dates_between(&routine, saturday, saturday, created, &completions,),
            vec![saturday]
        );
    }

    #[test]
    fn starting_a_timer_closes_the_other_running_session() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let first = Session::start(
            SessionId::new("session-1").unwrap(),
            Some(RoutineId::new("routine-1").unwrap()),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
        )
        .unwrap();
        let second = Session::start(
            SessionId::new("session-2").unwrap(),
            Some(RoutineId::new("routine-2").unwrap()),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_600_060),
        )
        .unwrap();

        let next = start_session(
            &[first],
            second,
            Timestamp::from_unix_seconds(1_767_600_060),
        )
        .unwrap();
        assert_eq!(
            next.iter().filter(|session| session.is_running()).count(),
            1
        );
        assert_eq!(
            next[0].actual_duration_at(next[1].started_at()).minutes(),
            1
        );
    }

    #[test]
    fn target_reached_is_read_only_and_preserves_overtime() {
        let routine = routine();
        let date = LocalDate::parse("2026-01-05").unwrap();
        let session = Session::start(
            SessionId::new("session-1").unwrap(),
            Some(routine.id().clone()),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
        )
        .unwrap();
        let reached = target_reached_sessions_at(
            std::slice::from_ref(&session),
            std::slice::from_ref(&routine),
            Timestamp::from_unix_seconds(1_767_603_600),
        )
        .unwrap();

        assert_eq!(reached.len(), 1);
        assert_eq!(reached[0].actual_minutes(), 60);
        assert_eq!(reached[0].planned_minutes(), 30);
        assert!(session.is_running());
        assert_eq!(
            session
                .actual_duration_at(Timestamp::from_unix_seconds(1_767_603_600))
                .minutes(),
            60
        );

        let previous = Session::new(
            SessionId::new("session-previous").unwrap(),
            Some(routine.id().clone()),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
            Some(Timestamp::from_unix_seconds(1_767_601_800)),
        )
        .unwrap();
        let resumed = Session::start(
            SessionId::new("session-resumed").unwrap(),
            Some(routine.id().clone()),
            None,
            date,
            Timestamp::from_unix_seconds(1_767_602_000),
        )
        .unwrap();
        assert!(
            target_reached_sessions_at(
                &[previous, resumed],
                std::slice::from_ref(&routine),
                Timestamp::from_unix_seconds(1_767_602_000),
            )
            .unwrap()
            .is_empty()
        );
    }

    #[test]
    fn target_reached_uses_the_session_plan_override() {
        let routine = routine();
        let date = LocalDate::parse("2026-01-05").unwrap();
        let mut plan = Plan::new(
            PlanId::new("plan-override").unwrap(),
            Some(routine.id().clone()),
            date,
            routine.planned_duration(),
        );
        plan.set_duration_override(Some(PlannedDuration::from_minutes(45).unwrap()));
        let session = Session::start(
            SessionId::new("session-plan-override").unwrap(),
            Some(routine.id().clone()),
            Some(plan.id().clone()),
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
        )
        .unwrap();

        assert!(
            target_reached_sessions_at_with_plans(
                std::slice::from_ref(&session),
                std::slice::from_ref(&routine),
                std::slice::from_ref(&plan),
                Timestamp::from_unix_seconds(1_767_602_400),
            )
            .unwrap()
            .is_empty()
        );
        let reached = target_reached_sessions_at_with_plans(
            std::slice::from_ref(&session),
            std::slice::from_ref(&routine),
            std::slice::from_ref(&plan),
            Timestamp::from_unix_seconds(1_767_602_700),
        )
        .unwrap();
        assert_eq!(reached[0].planned_minutes(), 45);
    }

    #[test]
    fn completion_statistics_keep_category_buckets_and_start_cutoffs() {
        let routine = routine();
        let created = LocalDate::parse("2026-01-01").unwrap();
        let monday = LocalDate::parse("2026-01-05").unwrap();
        let completions = vec![Completion::for_routine(routine.id().clone(), monday)];
        let targets = [RoutineStatsTarget {
            routine: &routine,
            created_local_date: created,
            category: RoutineCategory::Weekday,
        }];

        let weekly = completion_stats_for_week(&targets, &completions, monday);
        assert_eq!(weekly.total().rate(), 100.0);
        assert_eq!(weekly.weekday().completed_count(), 1);
        assert_eq!(
            completion_stats_between(&targets, &completions, monday, monday).rate(),
            100.0
        );
    }

    #[test]
    fn period_statistics_respect_lifetime_occurrence_limits() {
        let mut routine = routine();
        routine.set_occurrence_limit(Some(3)).unwrap();
        let start = LocalDate::parse("2026-01-05").unwrap();
        let end = start.checked_add_days(13).unwrap();
        let completions = vec![Completion::for_routine(routine.id().clone(), start)];
        let targets = [RoutineStatsTarget {
            routine: &routine,
            created_local_date: start,
            category: RoutineCategory::Weekday,
        }];

        let totals = completion_stats_between(&targets, &completions, start, end);

        assert_eq!(totals.scheduled_count(), 3);
        assert_eq!(totals.completed_count(), 1);
    }

    #[test]
    fn skipped_plans_are_excluded_from_period_and_weekly_completion_stats() {
        let routine = Routine::new(
            RoutineId::new("routine-single-day").unwrap(),
            "Focus",
            "",
            PlannedDuration::from_minutes(30).unwrap(),
            ScheduleRule::custom([Weekday::Mon]).unwrap(),
            Timestamp::from_unix_seconds(1_767_225_600),
        )
        .unwrap();
        let date = LocalDate::parse("2026-01-05").unwrap();
        let mut skipped = Plan::from_routine(&routine, date, date).unwrap();
        skipped.skip();
        let targets = [RoutineStatsTarget {
            routine: &routine,
            created_local_date: date,
            category: RoutineCategory::Weekday,
        }];

        let weekly = completion_stats_for_week_with_plans(&targets, &[skipped.clone()], &[], date);
        assert_eq!(weekly.total().scheduled_count(), 0);
        assert_eq!(weekly.total().completed_count(), 0);

        let period = completion_stats_between_with_plans(&targets, &[skipped], &[], date, date);
        assert_eq!(period.scheduled_count(), 0);
        assert_eq!(period.completed_count(), 0);
    }

    #[test]
    fn skipping_one_occurrence_does_not_remove_other_weekly_occurrences() {
        let routine = routine();
        let monday = LocalDate::parse("2026-01-05").unwrap();
        let mut skipped = Plan::from_routine(&routine, monday, monday).unwrap();
        skipped.skip();
        let targets = [RoutineStatsTarget {
            routine: &routine,
            created_local_date: monday,
            category: RoutineCategory::Weekday,
        }];

        let weekly = completion_stats_for_week_with_plans(&targets, &[skipped], &[], monday);
        assert_eq!(weekly.total().scheduled_count(), 1);
        assert_eq!(weekly.total().completed_count(), 0);
    }

    fn date(value: &str) -> LocalDate {
        LocalDate::parse(value).unwrap()
    }

    fn one_off_plan(id: &str, day: &str, minutes: u32) -> Plan {
        Plan::from_persisted_with_source_and_title(
            PlanId::new(id).unwrap(),
            None,
            Some("Check work schedule".to_owned()),
            date(day),
            PlannedDuration::from_minutes(minutes).unwrap(),
            None,
            PlanStatus::Planned,
            PlanSource::Local,
        )
        .unwrap()
    }

    #[test]
    fn a_local_plan_needs_a_routine_or_its_own_title() {
        let untitled = |title: Option<&str>| {
            Plan::from_persisted_with_source_and_title(
                PlanId::new("one-off:1").unwrap(),
                None,
                title.map(str::to_owned),
                date("2026-12-24"),
                PlannedDuration::from_minutes(20).unwrap(),
                None,
                PlanStatus::Planned,
                PlanSource::Local,
            )
        };
        assert_eq!(untitled(None), Err(PlanError::MissingRoutine));
        assert_eq!(untitled(Some("  ")), Err(PlanError::MissingRoutine));
        assert!(untitled(Some("Check work schedule")).is_ok());
    }

    #[test]
    fn scheduled_time_is_validated_and_defaults_from_the_routine() {
        let plan = one_off_plan("one-off:1", "2026-12-24", 20);
        assert_eq!(
            plan.clone().with_scheduled_minute(Some(1_440)),
            Err(PlanError::InvalidScheduledMinute)
        );
        assert_eq!(
            plan.with_scheduled_minute(Some(540))
                .unwrap()
                .scheduled_minute(),
            Some(540)
        );

        let mut routine = Routine::new(
            RoutineId::new("routine:english").unwrap(),
            "English",
            "",
            PlannedDuration::from_minutes(60).unwrap(),
            ScheduleRule::Daily,
            Timestamp::from_unix_seconds(0),
        )
        .unwrap();
        assert!(routine.set_scheduled_minute(Some(1_440)).is_err());
        routine.set_scheduled_minute(Some(19 * 60)).unwrap();
        let day = date("2026-12-24");
        let target = RoutinePlanTarget {
            routine: &routine,
            created_local_date: day,
        };
        let virtual_plan = resolve_plan(target, day, &[], None).unwrap();
        assert_eq!(virtual_plan.scheduled_minute(), Some(19 * 60));

        let persisted = Plan::new(
            Plan::id_for_routine(routine.id(), day),
            Some(routine.id().clone()),
            day,
            PlannedDuration::from_minutes(30).unwrap(),
        );
        let inherited = resolve_plan(target, day, &[], Some(&persisted)).unwrap();
        assert_eq!(inherited.scheduled_minute(), Some(19 * 60));
        let own_time = persisted.with_scheduled_minute(Some(480)).unwrap();
        let resolved = resolve_plan(target, day, &[], Some(&own_time)).unwrap();
        assert_eq!(resolved.scheduled_minute(), Some(480));
    }

    #[test]
    fn a_one_off_plan_is_reviewed_on_its_date_and_reports_its_target() {
        let day = date("2026-12-24");
        let plan = one_off_plan("one-off:1", "2026-12-24", 20);
        let started = Timestamp::from_unix_seconds(1_000_000);
        let now = Timestamp::from_unix_seconds(1_000_000 + 25 * 60);
        // Timer surfaces key a standalone Session by its Plan id. Review gets
        // the same Session without that alias.
        let session = |routine_id: Option<RoutineId>| {
            Session::start(
                SessionId::new("session:one-off").unwrap(),
                routine_id,
                Some(plan.id().clone()),
                day,
                started,
            )
            .unwrap()
        };

        let review = review_for_date(
            &[],
            std::slice::from_ref(&plan),
            &[],
            &[session(None)],
            day,
            now,
        );
        assert_eq!(review.totals().planned_minutes(), 20);
        assert_eq!(review.totals().actual_minutes(), 25);
        assert_eq!(review.totals().unplanned_actual_minutes(), 0);
        assert!(
            resolve_standalone_plans(
                std::slice::from_ref(&plan),
                date("2026-12-25"),
                date("2026-12-31")
            )
            .is_empty()
        );

        let reached = target_reached_sessions_at_with_plans(
            &[session(Some(RoutineId::new(plan.id().as_str()).unwrap()))],
            &[],
            std::slice::from_ref(&plan),
            now,
        )
        .unwrap();
        assert_eq!(reached.len(), 1);
        assert_eq!(reached[0].title(), "Check work schedule");
        assert_eq!(reached[0].planned_minutes(), 20);
    }

    #[test]
    fn external_plan_identity_is_stable_and_supports_direct_history() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let identity = ExternalPlanIdentity::new(
            "calendar-provider",
            "calendar-1",
            "event-1",
            Some("2026-01-05T09:00:00Z"),
        )
        .unwrap();
        let plan = Plan::from_external(
            identity.clone(),
            date,
            PlannedDuration::from_minutes(30).unwrap(),
        );
        let same_plan =
            Plan::from_external(identity, date, PlannedDuration::from_minutes(30).unwrap());
        assert_eq!(plan.id(), same_plan.id());
        assert!(plan.source().is_external());
        assert_eq!(plan.external_identity(), same_plan.external_identity());

        let completion = Completion::for_plan(plan.id().clone(), date);
        let session = Session::new(
            SessionId::new("external-session").unwrap(),
            None,
            Some(plan.id().clone()),
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
            Some(Timestamp::from_unix_seconds(1_767_601_800)),
        )
        .unwrap();
        let review = review_for_date(
            &[],
            std::slice::from_ref(&plan),
            std::slice::from_ref(&completion),
            std::slice::from_ref(&session),
            date,
            Timestamp::from_unix_seconds(1_767_601_800),
        );
        assert_eq!(review.totals().planned_minutes(), 30);
        assert_eq!(review.totals().actual_minutes(), 30);
        assert_eq!(review.totals().completed_occurrences(), 1);
        assert_eq!(review.totals().unplanned_actual_minutes(), 0);
    }

    #[test]
    fn external_plans_contribute_to_period_and_weekly_completion_totals() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let identity =
            ExternalPlanIdentity::new("google", "calendar-1", "event-1", None::<String>).unwrap();
        let plan = Plan::from_external(identity, date, PlannedDuration::from_minutes(45).unwrap());
        let completion = Completion::for_plan(plan.id().clone(), date);

        let period = completion_stats_between_with_plans(
            &[],
            std::slice::from_ref(&plan),
            std::slice::from_ref(&completion),
            date,
            date,
        );
        assert_eq!(period.scheduled_count(), 1);
        assert_eq!(period.completed_count(), 1);

        let weekly = completion_stats_for_week_with_plans(&[], &[plan], &[completion], date);
        assert_eq!(weekly.total().scheduled_count(), 1);
        assert_eq!(weekly.total().completed_count(), 1);
    }

    #[test]
    fn unavailable_external_plan_preserves_only_its_own_review_history() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let identity =
            ExternalPlanIdentity::new("calendar-provider", "calendar-1", "event-1", None::<String>)
                .unwrap();
        let mut plan =
            Plan::from_external(identity, date, PlannedDuration::from_minutes(30).unwrap());
        let session = Session::new(
            SessionId::new("external-session-history").unwrap(),
            None,
            Some(plan.id().clone()),
            date,
            Timestamp::from_unix_seconds(1_767_600_000),
            Some(Timestamp::from_unix_seconds(1_767_601_800)),
        )
        .unwrap();
        plan.mark_source_unavailable();
        let another_identity =
            ExternalPlanIdentity::new("calendar-provider", "calendar-1", "event-2", None::<String>)
                .unwrap();
        let mut unavailable_without_history = Plan::from_external(
            another_identity,
            date,
            PlannedDuration::from_minutes(60).unwrap(),
        );
        unavailable_without_history.mark_source_unavailable();

        assert!(!plan.is_executable());
        assert_eq!(
            plan.external_availability(),
            Some(ExternalPlanAvailability::Unavailable)
        );
        let review = review_for_date(
            &[],
            &[plan, unavailable_without_history],
            &[],
            std::slice::from_ref(&session),
            date,
            Timestamp::from_unix_seconds(1_767_601_800),
        );
        assert_eq!(review.totals().planned_minutes(), 30);
        assert_eq!(review.totals().actual_minutes(), 30);
        assert_eq!(review.totals().planned_occurrences(), 1);
        assert_eq!(review.totals().completed_occurrences(), 0);
        assert_eq!(review.totals().unplanned_actual_minutes(), 0);
    }
}
