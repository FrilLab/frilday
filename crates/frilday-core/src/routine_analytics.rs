use std::collections::{BTreeMap, HashSet};

use crate::{
    Completion, LocalDate, Plan, PlanStatus, RoutineId, RoutinePlanTarget, Session, Timestamp,
    planning::resolve_plans,
};

/// Nominal minutes in a standard 24-hour day, used consistently for daily
/// time-investment ratios even across daylight-saving transitions.
pub const NOMINAL_DAY_MINUTES: f64 = 1_440.0;

/// Explicit calculation basis for average routine duration and daily
/// time-investment ratio.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AverageBasis {
    /// Total actual tracked minutes divided by distinct local dates with
    /// positive recorded duration.
    ExecutionDay,
    /// Actual tracked minutes attributable to eligible scheduled dates divided
    /// by eligible scheduled dates in the observed period.
    ScheduledDay,
    /// Total actual tracked minutes divided by calendar days in the observed
    /// period (beginning at the first recorded execution date for lifetime).
    CalendarDay,
}

/// Transparent average-duration and 24-hour investment-ratio metrics for one
/// calculation basis. When `denominator_days == 0`, both `average_minutes` and
/// `daily_investment_ratio_pct` are `None` ("unavailable").
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct AverageMetric {
    numerator_minutes: u64,
    denominator_days: u64,
    average_minutes: Option<f64>,
    daily_investment_ratio_pct: Option<f64>,
}

impl AverageMetric {
    pub fn calculate(numerator_minutes: u64, denominator_days: u64) -> Self {
        if denominator_days == 0 {
            return Self {
                numerator_minutes,
                denominator_days: 0,
                average_minutes: None,
                daily_investment_ratio_pct: None,
            };
        }
        let average = numerator_minutes as f64 / denominator_days as f64;
        let ratio_pct = (average / NOMINAL_DAY_MINUTES) * 100.0;
        Self {
            numerator_minutes,
            denominator_days,
            average_minutes: Some(average),
            daily_investment_ratio_pct: Some(ratio_pct),
        }
    }

    pub const fn numerator_minutes(self) -> u64 {
        self.numerator_minutes
    }

    pub const fn denominator_days(self) -> u64 {
        self.denominator_days
    }

    pub const fn average_minutes(self) -> Option<f64> {
        self.average_minutes
    }

    pub const fn daily_investment_ratio_pct(self) -> Option<f64> {
        self.daily_investment_ratio_pct
    }
}

/// All three authoritative average-duration calculation modes for a period.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct RoutineAverages {
    execution_day: AverageMetric,
    scheduled_day: AverageMetric,
    calendar_day: AverageMetric,
}

impl RoutineAverages {
    pub const fn execution_day(self) -> AverageMetric {
        self.execution_day
    }

    pub const fn scheduled_day(self) -> AverageMetric {
        self.scheduled_day
    }

    pub const fn calendar_day(self) -> AverageMetric {
        self.calendar_day
    }

    pub const fn for_basis(self, basis: AverageBasis) -> AverageMetric {
        match basis {
            AverageBasis::ExecutionDay => self.execution_day,
            AverageBasis::ScheduledDay => self.scheduled_day,
            AverageBasis::CalendarDay => self.calendar_day,
        }
    }
}

/// Semantically distinct observation state for a single local date.
///
/// Missing records, skipped occurrences, zero tracked duration, incomplete
/// Sessions, non-scheduled days, and future dates are never collapsed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoutineDayStatus {
    /// Calendar date is after the observation cutoff (`as_of_date`).
    Future,
    /// An open (running or paused) Session exists on this date.
    IncompleteSession,
    /// Eligible scheduled date with positive recorded duration.
    Executed,
    /// Eligible scheduled date with one or more finished Sessions totaling 0m.
    ZeroDurationRecorded,
    /// Eligible scheduled date on or before `as_of_date` with no recorded Session.
    NoRecord,
    /// Occurrence was explicitly skipped for this date.
    Skipped,
    /// Non-scheduled date on which tracked time was still recorded.
    UnscheduledExecution,
    /// Non-scheduled date with no tracked time.
    NotScheduled,
}

/// One local-date observation for a Routine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoutineDayPoint {
    date: LocalDate,
    planned_minutes: Option<u64>,
    has_target_duration: bool,
    actual_minutes: u64,
    scheduled_actual_minutes: u64,
    unscheduled_actual_minutes: u64,
    overtime_minutes: u64,
    session_count: u64,
    has_incomplete_session: bool,
    is_scheduled: bool,
    is_skipped: bool,
    is_completed: bool,
    target_achieved: bool,
    is_future: bool,
    is_current_day: bool,
    status: RoutineDayStatus,
}

impl RoutineDayPoint {
    pub const fn date(&self) -> LocalDate {
        self.date
    }

    /// Explicit target duration in minutes when this occurrence had a planned
    /// target, or `None` when not scheduled or explicitly open-ended.
    pub const fn planned_minutes(&self) -> Option<u64> {
        self.planned_minutes
    }

    pub const fn has_target_duration(&self) -> bool {
        self.has_target_duration
    }

    pub const fn actual_minutes(&self) -> u64 {
        self.actual_minutes
    }

    pub const fn scheduled_actual_minutes(&self) -> u64 {
        self.scheduled_actual_minutes
    }

    pub const fn unscheduled_actual_minutes(&self) -> u64 {
        self.unscheduled_actual_minutes
    }

    pub const fn overtime_minutes(&self) -> u64 {
        self.overtime_minutes
    }

    pub const fn session_count(&self) -> u64 {
        self.session_count
    }

    pub const fn has_incomplete_session(&self) -> bool {
        self.has_incomplete_session
    }

    pub const fn is_scheduled(&self) -> bool {
        self.is_scheduled
    }

    pub const fn is_skipped(&self) -> bool {
        self.is_skipped
    }

    pub const fn is_completed(&self) -> bool {
        self.is_completed
    }

    pub const fn target_achieved(&self) -> bool {
        self.target_achieved
    }

    pub const fn is_future(&self) -> bool {
        self.is_future
    }

    pub const fn is_current_day(&self) -> bool {
        self.is_current_day
    }

    pub const fn status(&self) -> RoutineDayStatus {
        self.status
    }
}

/// Aggregate routine statistics over an observation period.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct RoutineAnalyticsSummary {
    total_actual_minutes: u64,
    scheduled_actual_minutes: u64,
    targeted_actual_minutes: u64,
    untargeted_actual_minutes: u64,
    unscheduled_actual_minutes: u64,
    total_planned_minutes: Option<u64>,
    variance_minutes: Option<i128>,
    time_attainment_ratio: Option<f64>,
    target_achieved_days: u64,
    targeted_scheduled_days: u64,
    target_attainment_rate_pct: Option<f64>,
    executed_days: u64,
    scheduled_executed_days: u64,
    unscheduled_execution_days: u64,
    scheduled_days: u64,
    skipped_days: u64,
    completed_days: u64,
    zero_duration_recorded_days: u64,
    incomplete_session_days: u64,
    overtime_days: u64,
    overtime_minutes: u64,
    overlapping_sessions_detected: u64,
    observed_calendar_days: u64,
    is_partial_period: bool,
    includes_current_day: bool,
    averages: RoutineAverages,
}

impl RoutineAnalyticsSummary {
    pub const fn total_actual_minutes(self) -> u64 {
        self.total_actual_minutes
    }

    pub const fn scheduled_actual_minutes(self) -> u64 {
        self.scheduled_actual_minutes
    }

    /// Actual tracked minutes on scheduled occurrences that had an explicit target.
    pub const fn targeted_actual_minutes(self) -> u64 {
        self.targeted_actual_minutes
    }

    /// Actual tracked minutes on scheduled occurrences explicitly set to no target.
    pub const fn untargeted_actual_minutes(self) -> u64 {
        self.untargeted_actual_minutes
    }

    pub const fn unscheduled_actual_minutes(self) -> u64 {
        self.unscheduled_actual_minutes
    }

    /// Total planned target minutes over targeted occurrences, or `None` when
    /// no occurrence in the observed period had an explicit target duration.
    pub const fn total_planned_minutes(self) -> Option<u64> {
        self.total_planned_minutes
    }

    /// Plan-fulfillment variance (`targeted_actual_minutes - total_planned_minutes`)
    /// when at least one targeted occurrence exists; `None` for open-ended periods.
    pub const fn variance_minutes(self) -> Option<i128> {
        self.variance_minutes
    }

    /// Uncapped `targeted_actual_minutes / total_planned_minutes` when planned
    /// target time is positive; excludes open-ended activities.
    pub const fn time_attainment_ratio(self) -> Option<f64> {
        self.time_attainment_ratio
    }

    pub const fn target_achieved_days(self) -> u64 {
        self.target_achieved_days
    }

    pub const fn targeted_scheduled_days(self) -> u64 {
        self.targeted_scheduled_days
    }

    /// Percentage of targeted scheduled days where `actual_minutes >= target_minutes`.
    /// Open-ended occurrences are excluded from both numerator and denominator.
    pub const fn target_attainment_rate_pct(self) -> Option<f64> {
        self.target_attainment_rate_pct
    }

    pub const fn executed_days(self) -> u64 {
        self.executed_days
    }

    pub const fn scheduled_executed_days(self) -> u64 {
        self.scheduled_executed_days
    }

    pub const fn unscheduled_execution_days(self) -> u64 {
        self.unscheduled_execution_days
    }

    pub const fn scheduled_days(self) -> u64 {
        self.scheduled_days
    }

    pub const fn skipped_days(self) -> u64 {
        self.skipped_days
    }

    pub const fn completed_days(self) -> u64 {
        self.completed_days
    }

    pub const fn zero_duration_recorded_days(self) -> u64 {
        self.zero_duration_recorded_days
    }

    pub const fn incomplete_session_days(self) -> u64 {
        self.incomplete_session_days
    }

    pub const fn overtime_days(self) -> u64 {
        self.overtime_days
    }

    pub const fn overtime_minutes(self) -> u64 {
        self.overtime_minutes
    }

    pub const fn overlapping_sessions_detected(self) -> u64 {
        self.overlapping_sessions_detected
    }

    pub const fn observed_calendar_days(self) -> u64 {
        self.observed_calendar_days
    }

    pub const fn is_partial_period(self) -> bool {
        self.is_partial_period
    }

    pub const fn includes_current_day(self) -> bool {
        self.includes_current_day
    }

    pub const fn averages(self) -> RoutineAverages {
        self.averages
    }
}

/// Period-over-period signed change between equivalent observation windows.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RoutinePeriodDelta {
    actual_minutes_delta: i128,
    execution_day_average_delta: Option<f64>,
    scheduled_day_average_delta: Option<f64>,
    calendar_day_average_delta: Option<f64>,
    execution_day_ratio_delta_pct: Option<f64>,
    scheduled_day_ratio_delta_pct: Option<f64>,
    calendar_day_ratio_delta_pct: Option<f64>,
}

impl RoutinePeriodDelta {
    pub fn between(current: RoutineAnalyticsSummary, previous: RoutineAnalyticsSummary) -> Self {
        let diff = |a: Option<f64>, b: Option<f64>| match (a, b) {
            (Some(curr), Some(prev)) => Some(curr - prev),
            _ => None,
        };
        Self {
            actual_minutes_delta: i128::from(current.total_actual_minutes)
                - i128::from(previous.total_actual_minutes),
            execution_day_average_delta: diff(
                current.averages.execution_day.average_minutes,
                previous.averages.execution_day.average_minutes,
            ),
            scheduled_day_average_delta: diff(
                current.averages.scheduled_day.average_minutes,
                previous.averages.scheduled_day.average_minutes,
            ),
            calendar_day_average_delta: diff(
                current.averages.calendar_day.average_minutes,
                previous.averages.calendar_day.average_minutes,
            ),
            execution_day_ratio_delta_pct: diff(
                current.averages.execution_day.daily_investment_ratio_pct,
                previous.averages.execution_day.daily_investment_ratio_pct,
            ),
            scheduled_day_ratio_delta_pct: diff(
                current.averages.scheduled_day.daily_investment_ratio_pct,
                previous.averages.scheduled_day.daily_investment_ratio_pct,
            ),
            calendar_day_ratio_delta_pct: diff(
                current.averages.calendar_day.daily_investment_ratio_pct,
                previous.averages.calendar_day.daily_investment_ratio_pct,
            ),
        }
    }

    pub const fn actual_minutes_delta(self) -> i128 {
        self.actual_minutes_delta
    }

    pub const fn execution_day_average_delta(self) -> Option<f64> {
        self.execution_day_average_delta
    }

    pub const fn scheduled_day_average_delta(self) -> Option<f64> {
        self.scheduled_day_average_delta
    }

    pub const fn calendar_day_average_delta(self) -> Option<f64> {
        self.calendar_day_average_delta
    }

    pub const fn execution_day_ratio_delta_pct(self) -> Option<f64> {
        self.execution_day_ratio_delta_pct
    }

    pub const fn scheduled_day_ratio_delta_pct(self) -> Option<f64> {
        self.scheduled_day_ratio_delta_pct
    }

    pub const fn calendar_day_ratio_delta_pct(self) -> Option<f64> {
        self.calendar_day_ratio_delta_pct
    }
}

/// One aggregated trend bucket (weekly or monthly) for long-term average
/// duration and 24-hour time-investment ratio charts.
#[derive(Debug, Clone, PartialEq)]
pub struct RoutineTrendBucket {
    start_date: LocalDate,
    end_date: LocalDate,
    observed_end_date: Option<LocalDate>,
    total_actual_minutes: u64,
    total_planned_minutes: u64,
    scheduled_days: u64,
    executed_days: u64,
    is_partial_period: bool,
    averages: RoutineAverages,
}

impl RoutineTrendBucket {
    pub const fn start_date(&self) -> LocalDate {
        self.start_date
    }

    pub const fn end_date(&self) -> LocalDate {
        self.end_date
    }

    pub const fn observed_end_date(&self) -> Option<LocalDate> {
        self.observed_end_date
    }

    pub const fn total_actual_minutes(&self) -> u64 {
        self.total_actual_minutes
    }

    pub const fn total_planned_minutes(&self) -> u64 {
        self.total_planned_minutes
    }

    pub const fn scheduled_days(&self) -> u64 {
        self.scheduled_days
    }

    pub const fn executed_days(&self) -> u64 {
        self.executed_days
    }

    pub const fn is_partial_period(&self) -> bool {
        self.is_partial_period
    }

    pub const fn averages(&self) -> RoutineAverages {
        self.averages
    }
}

/// Evaluated routine data for a single bounded period.
#[derive(Debug, Clone, PartialEq)]
pub struct RoutineAnalyticsPeriod {
    start_date: LocalDate,
    end_date: LocalDate,
    observed_end_date: Option<LocalDate>,
    summary: RoutineAnalyticsSummary,
    points: Vec<RoutineDayPoint>,
}

impl RoutineAnalyticsPeriod {
    pub const fn start_date(&self) -> LocalDate {
        self.start_date
    }

    pub const fn end_date(&self) -> LocalDate {
        self.end_date
    }

    pub const fn observed_end_date(&self) -> Option<LocalDate> {
        self.observed_end_date
    }

    pub const fn summary(&self) -> RoutineAnalyticsSummary {
        self.summary
    }

    pub fn points(&self) -> &[RoutineDayPoint] {
        &self.points
    }
}

/// Supported observation periods for routine historical analysis.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoutineAnalyticsPeriodKind {
    Week,
    Month,
    Lifetime,
    Custom { start: LocalDate, end: LocalDate },
}

/// Complete authoritative routine analytics payload.
#[derive(Debug, Clone, PartialEq)]
pub struct RoutineAnalytics {
    routine_id: RoutineId,
    period_kind: RoutineAnalyticsPeriodKind,
    as_of_date: LocalDate,
    first_execution_date: Option<LocalDate>,
    current: RoutineAnalyticsPeriod,
    previous: Option<RoutineAnalyticsPeriod>,
    comparison: Option<RoutinePeriodDelta>,
    weekly_change: Option<RoutinePeriodDelta>,
    monthly_change: Option<RoutinePeriodDelta>,
    trend_buckets: Vec<RoutineTrendBucket>,
}

impl RoutineAnalytics {
    pub fn routine_id(&self) -> &RoutineId {
        &self.routine_id
    }

    pub const fn period_kind(&self) -> RoutineAnalyticsPeriodKind {
        self.period_kind
    }

    pub const fn as_of_date(&self) -> LocalDate {
        self.as_of_date
    }

    pub const fn first_execution_date(&self) -> Option<LocalDate> {
        self.first_execution_date
    }

    pub fn current(&self) -> &RoutineAnalyticsPeriod {
        &self.current
    }

    pub fn previous(&self) -> Option<&RoutineAnalyticsPeriod> {
        self.previous.as_ref()
    }

    pub const fn comparison(&self) -> Option<RoutinePeriodDelta> {
        self.comparison
    }

    pub const fn weekly_change(&self) -> Option<RoutinePeriodDelta> {
        self.weekly_change
    }

    pub const fn monthly_change(&self) -> Option<RoutinePeriodDelta> {
        self.monthly_change
    }

    pub fn trend_buckets(&self) -> &[RoutineTrendBucket] {
        &self.trend_buckets
    }
}

/// Time-investment comparison entry for one Routine over a shared period.
#[derive(Debug, Clone, PartialEq)]
pub struct RoutineComparisonItem {
    routine_id: RoutineId,
    total_actual_minutes: u64,
    scheduled_actual_minutes: u64,
    unscheduled_actual_minutes: u64,
    total_planned_minutes: u64,
    scheduled_days: u64,
    executed_days: u64,
    completed_days: u64,
    observed_calendar_days: u64,
    averages: RoutineAverages,
}

impl RoutineComparisonItem {
    pub fn routine_id(&self) -> &RoutineId {
        &self.routine_id
    }

    pub const fn total_actual_minutes(&self) -> u64 {
        self.total_actual_minutes
    }

    pub const fn scheduled_actual_minutes(&self) -> u64 {
        self.scheduled_actual_minutes
    }

    pub const fn unscheduled_actual_minutes(&self) -> u64 {
        self.unscheduled_actual_minutes
    }

    pub const fn total_planned_minutes(&self) -> u64 {
        self.total_planned_minutes
    }

    pub const fn scheduled_days(&self) -> u64 {
        self.scheduled_days
    }

    pub const fn executed_days(&self) -> u64 {
        self.executed_days
    }

    pub const fn completed_days(&self) -> u64 {
        self.completed_days
    }

    pub const fn observed_calendar_days(&self) -> u64 {
        self.observed_calendar_days
    }

    pub const fn averages(&self) -> RoutineAverages {
        self.averages
    }
}

/// Multi-routine time-investment comparison evaluated over a consistent
/// observation window.
#[derive(Debug, Clone, PartialEq)]
pub struct RoutinesComparison {
    start_date: LocalDate,
    end_date: LocalDate,
    observed_end_date: Option<LocalDate>,
    observed_calendar_days: u64,
    is_partial_period: bool,
    includes_current_day: bool,
    items: Vec<RoutineComparisonItem>,
}

impl RoutinesComparison {
    pub const fn start_date(&self) -> LocalDate {
        self.start_date
    }

    pub const fn end_date(&self) -> LocalDate {
        self.end_date
    }

    pub const fn observed_end_date(&self) -> Option<LocalDate> {
        self.observed_end_date
    }

    pub const fn observed_calendar_days(&self) -> u64 {
        self.observed_calendar_days
    }

    pub const fn is_partial_period(&self) -> bool {
        self.is_partial_period
    }

    pub const fn includes_current_day(&self) -> bool {
        self.includes_current_day
    }

    pub fn items(&self) -> &[RoutineComparisonItem] {
        &self.items
    }
}

/// Compute comprehensive historical analytics and time-investment metrics for
/// a single Routine identified by its stable `RoutineId`.
#[allow(clippy::too_many_arguments)]
pub fn analyze_routine(
    target: RoutinePlanTarget<'_>,
    persisted_plans: &[Plan],
    completions: &[Completion],
    sessions: &[Session],
    period_kind: RoutineAnalyticsPeriodKind,
    anchor_date: LocalDate,
    as_of_date: LocalDate,
    now: Timestamp,
    include_previous_period: bool,
) -> RoutineAnalytics {
    let routine_id = target.routine.id().clone();
    let routine_plan_ids = persisted_plans
        .iter()
        .filter(|plan| plan.routine_id() == Some(&routine_id))
        .map(|plan| plan.id().clone())
        .collect::<HashSet<_>>();

    let routine_sessions = sessions
        .iter()
        .filter(|session| session_matches_routine(session, &routine_id, &routine_plan_ids))
        .collect::<Vec<_>>();

    let first_execution_date = routine_sessions
        .iter()
        .filter(|session| {
            session.date() <= as_of_date && session.actual_duration_at(now).minutes() > 0
        })
        .map(|session| session.date())
        .min();

    let (current, previous) = match period_kind {
        RoutineAnalyticsPeriodKind::Week => {
            let start = anchor_date
                .week_start_monday()
                .expect("week start stays in LocalDate range");
            let end = start
                .checked_add_days(6)
                .expect("week end stays in LocalDate range");
            let current = evaluate_period(
                target,
                persisted_plans,
                completions,
                &routine_sessions,
                start,
                end,
                as_of_date,
                now,
            );
            let previous = include_previous_period.then(|| {
                let prev_start = start
                    .checked_add_days(-7)
                    .expect("previous week start stays in LocalDate range");
                let prev_end = equivalent_previous_end(
                    start,
                    end,
                    prev_start,
                    prev_start.checked_add_days(6).expect("prev week end"),
                    as_of_date,
                );
                evaluate_period(
                    target,
                    persisted_plans,
                    completions,
                    &routine_sessions,
                    prev_start,
                    prev_end,
                    prev_end,
                    now,
                )
            });
            (current, previous)
        }
        RoutineAnalyticsPeriodKind::Month => {
            let start = anchor_date.first_of_month();
            let end = anchor_date.last_of_month();
            let current = evaluate_period(
                target,
                persisted_plans,
                completions,
                &routine_sessions,
                start,
                end,
                as_of_date,
                now,
            );
            let previous = include_previous_period.then(|| {
                let prev_anchor = start
                    .checked_add_months(-1)
                    .expect("previous month stays in LocalDate range");
                let prev_start = prev_anchor.first_of_month();
                let prev_full_end = prev_anchor.last_of_month();
                let prev_end =
                    equivalent_previous_end(start, end, prev_start, prev_full_end, as_of_date);
                evaluate_period(
                    target,
                    persisted_plans,
                    completions,
                    &routine_sessions,
                    prev_start,
                    prev_end,
                    prev_end,
                    now,
                )
            });
            (current, previous)
        }
        RoutineAnalyticsPeriodKind::Lifetime => {
            let current = match first_execution_date {
                Some(first) => evaluate_period(
                    target,
                    persisted_plans,
                    completions,
                    &routine_sessions,
                    first,
                    as_of_date,
                    as_of_date,
                    now,
                ),
                None => RoutineAnalyticsPeriod {
                    start_date: as_of_date,
                    end_date: as_of_date,
                    observed_end_date: None,
                    summary: RoutineAnalyticsSummary::default(),
                    points: Vec::new(),
                },
            };
            (current, None)
        }
        RoutineAnalyticsPeriodKind::Custom { start, end } => {
            let current = evaluate_period(
                target,
                persisted_plans,
                completions,
                &routine_sessions,
                start,
                end,
                as_of_date,
                now,
            );
            let previous = if include_previous_period && end >= start {
                let span_days = (start.days_until(end) + 1) as i32;
                let prev_start = start
                    .checked_add_days(-span_days)
                    .expect("previous custom start stays in LocalDate range");
                let prev_full_end = start
                    .checked_add_days(-1)
                    .expect("previous custom end stays in LocalDate range");
                let prev_end =
                    equivalent_previous_end(start, end, prev_start, prev_full_end, as_of_date);
                Some(evaluate_period(
                    target,
                    persisted_plans,
                    completions,
                    &routine_sessions,
                    prev_start,
                    prev_end,
                    prev_end,
                    now,
                ))
            } else {
                None
            };
            (current, previous)
        }
    };

    let comparison = previous
        .as_ref()
        .map(|prev| RoutinePeriodDelta::between(current.summary, prev.summary));

    let weekly_change = compute_weekly_change(
        target,
        persisted_plans,
        completions,
        &routine_sessions,
        anchor_date,
        as_of_date,
        now,
    );
    let monthly_change = compute_monthly_change(
        target,
        persisted_plans,
        completions,
        &routine_sessions,
        anchor_date,
        as_of_date,
        now,
    );

    let trend_buckets = build_trend_buckets(
        target,
        persisted_plans,
        completions,
        &routine_sessions,
        period_kind,
        anchor_date,
        as_of_date,
        first_execution_date,
        now,
    );

    RoutineAnalytics {
        routine_id,
        period_kind,
        as_of_date,
        first_execution_date,
        current,
        previous,
        comparison,
        weekly_change,
        monthly_change,
        trend_buckets,
    }
}

/// An inclusive period and the day it is observed on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ComparisonRange {
    pub start: LocalDate,
    pub end: LocalDate,
    pub as_of_date: LocalDate,
}

/// Compare time investment across multiple Routines over a single consistent
/// inclusive period. Each Routine receives its own execution-day,
/// scheduled-day, and calendar-day metrics evaluated up to `as_of_date`.
pub fn compare_routines_for_range(
    targets: &[RoutinePlanTarget<'_>],
    persisted_plans: &[Plan],
    completions: &[Completion],
    sessions: &[Session],
    range: ComparisonRange,
    now: Timestamp,
) -> RoutinesComparison {
    let ComparisonRange {
        start,
        end,
        as_of_date,
    } = range;
    let observed_end = if end < start || as_of_date < start {
        None
    } else {
        Some(end.min(as_of_date))
    };
    let observed_calendar_days = observed_end
        .map(|obs_end| (start.days_until(obs_end) + 1) as u64)
        .unwrap_or(0);
    let is_partial_period = end >= start && start <= as_of_date && end > as_of_date;
    let includes_current_day = end >= start && start <= as_of_date && as_of_date <= end;

    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for target in targets {
        if !seen.insert(target.routine.id().clone()) {
            continue;
        }
        let routine_id = target.routine.id().clone();
        let routine_plan_ids = persisted_plans
            .iter()
            .filter(|plan| plan.routine_id() == Some(&routine_id))
            .map(|plan| plan.id().clone())
            .collect::<HashSet<_>>();
        let routine_sessions = sessions
            .iter()
            .filter(|session| session_matches_routine(session, &routine_id, &routine_plan_ids))
            .collect::<Vec<_>>();
        let period = evaluate_period(
            *target,
            persisted_plans,
            completions,
            &routine_sessions,
            start,
            end,
            as_of_date,
            now,
        );
        let s = period.summary;
        items.push(RoutineComparisonItem {
            routine_id,
            total_actual_minutes: s.total_actual_minutes,
            scheduled_actual_minutes: s.scheduled_actual_minutes,
            unscheduled_actual_minutes: s.unscheduled_actual_minutes,
            total_planned_minutes: s.total_planned_minutes.unwrap_or(0),
            scheduled_days: s.scheduled_days,
            executed_days: s.executed_days,
            completed_days: s.completed_days,
            observed_calendar_days: s.observed_calendar_days,
            averages: s.averages,
        });
    }

    RoutinesComparison {
        start_date: start,
        end_date: end,
        observed_end_date: observed_end,
        observed_calendar_days,
        is_partial_period,
        includes_current_day,
        items,
    }
}

fn equivalent_previous_end(
    curr_start: LocalDate,
    curr_end: LocalDate,
    prev_start: LocalDate,
    prev_full_end: LocalDate,
    as_of_date: LocalDate,
) -> LocalDate {
    if curr_start <= as_of_date && as_of_date < curr_end {
        let observed_offset = curr_start.days_until(as_of_date) as i32;
        prev_start
            .checked_add_days(observed_offset)
            .map(|candidate| candidate.min(prev_full_end))
            .unwrap_or(prev_full_end)
    } else {
        prev_full_end
    }
}

fn compute_weekly_change(
    target: RoutinePlanTarget<'_>,
    persisted_plans: &[Plan],
    completions: &[Completion],
    routine_sessions: &[&Session],
    anchor_date: LocalDate,
    as_of_date: LocalDate,
    now: Timestamp,
) -> Option<RoutinePeriodDelta> {
    let reference = anchor_date.min(as_of_date);
    let week_start = reference.week_start_monday().ok()?;
    let week_end = week_start.checked_add_days(6).ok()?;
    let curr = evaluate_period(
        target,
        persisted_plans,
        completions,
        routine_sessions,
        week_start,
        week_end,
        as_of_date,
        now,
    );
    let prev_start = week_start.checked_add_days(-7).ok()?;
    let prev_full_end = prev_start.checked_add_days(6).ok()?;
    let prev_end =
        equivalent_previous_end(week_start, week_end, prev_start, prev_full_end, as_of_date);
    let prev = evaluate_period(
        target,
        persisted_plans,
        completions,
        routine_sessions,
        prev_start,
        prev_end,
        prev_end,
        now,
    );
    Some(RoutinePeriodDelta::between(curr.summary, prev.summary))
}

fn compute_monthly_change(
    target: RoutinePlanTarget<'_>,
    persisted_plans: &[Plan],
    completions: &[Completion],
    routine_sessions: &[&Session],
    anchor_date: LocalDate,
    as_of_date: LocalDate,
    now: Timestamp,
) -> Option<RoutinePeriodDelta> {
    let reference = anchor_date.min(as_of_date);
    let month_start = reference.first_of_month();
    let month_end = reference.last_of_month();
    let curr = evaluate_period(
        target,
        persisted_plans,
        completions,
        routine_sessions,
        month_start,
        month_end,
        as_of_date,
        now,
    );
    let prev_anchor = month_start.checked_add_months(-1).ok()?;
    let prev_start = prev_anchor.first_of_month();
    let prev_full_end = prev_anchor.last_of_month();
    let prev_end = equivalent_previous_end(
        month_start,
        month_end,
        prev_start,
        prev_full_end,
        as_of_date,
    );
    let prev = evaluate_period(
        target,
        persisted_plans,
        completions,
        routine_sessions,
        prev_start,
        prev_end,
        prev_end,
        now,
    );
    Some(RoutinePeriodDelta::between(curr.summary, prev.summary))
}

#[allow(clippy::too_many_arguments)]
fn build_trend_buckets(
    target: RoutinePlanTarget<'_>,
    persisted_plans: &[Plan],
    completions: &[Completion],
    routine_sessions: &[&Session],
    period_kind: RoutineAnalyticsPeriodKind,
    anchor_date: LocalDate,
    as_of_date: LocalDate,
    first_execution_date: Option<LocalDate>,
    now: Timestamp,
) -> Vec<RoutineTrendBucket> {
    let mut ranges: Vec<(LocalDate, LocalDate)> = Vec::new();
    match period_kind {
        RoutineAnalyticsPeriodKind::Week => {
            if let Ok(end_week_start) = anchor_date.week_start_monday() {
                for offset in (-7..=0).rev().rev() {
                    if let (Ok(ws), Ok(we)) = (
                        end_week_start.checked_add_days(offset * 7),
                        end_week_start.checked_add_days(offset * 7 + 6),
                    ) {
                        ranges.push((ws, we));
                    }
                }
            }
        }
        RoutineAnalyticsPeriodKind::Month => {
            let anchor_month = anchor_date.first_of_month();
            for offset in -5..=0 {
                if let Ok(ms) = anchor_month.checked_add_months(offset) {
                    ranges.push((ms.first_of_month(), ms.last_of_month()));
                }
            }
        }
        RoutineAnalyticsPeriodKind::Lifetime => {
            let Some(first) = first_execution_date else {
                return Vec::new();
            };
            let span_days = first.days_until(as_of_date) + 1;
            if span_days <= 180 {
                let mut cursor = first.week_start_monday().unwrap_or(first);
                while cursor <= as_of_date {
                    let bucket_start = cursor.max(first);
                    let bucket_end = cursor
                        .checked_add_days(6)
                        .unwrap_or(as_of_date)
                        .min(as_of_date);
                    ranges.push((bucket_start, bucket_end));
                    match cursor.checked_add_days(7) {
                        Ok(next) => cursor = next,
                        Err(_) => break,
                    }
                }
            } else {
                let mut cursor = first.first_of_month();
                while cursor <= as_of_date {
                    let bucket_start = cursor.max(first);
                    let bucket_end = cursor.last_of_month().min(as_of_date);
                    ranges.push((bucket_start, bucket_end));
                    match cursor.checked_add_months(1) {
                        Ok(next) => cursor = next.first_of_month(),
                        Err(_) => break,
                    }
                }
            }
        }
        RoutineAnalyticsPeriodKind::Custom { start, end } => {
            if end >= start {
                let span_days = start.days_until(end) + 1;
                if span_days <= 120 {
                    let mut cursor = start.week_start_monday().unwrap_or(start);
                    while cursor <= end {
                        let bucket_start = cursor.max(start);
                        let bucket_end = cursor.checked_add_days(6).unwrap_or(end).min(end);
                        ranges.push((bucket_start, bucket_end));
                        match cursor.checked_add_days(7) {
                            Ok(next) => cursor = next,
                            Err(_) => break,
                        }
                    }
                } else {
                    let mut cursor = start.first_of_month();
                    while cursor <= end {
                        let bucket_start = cursor.max(start);
                        let bucket_end = cursor.last_of_month().min(end);
                        ranges.push((bucket_start, bucket_end));
                        match cursor.checked_add_months(1) {
                            Ok(next) => cursor = next.first_of_month(),
                            Err(_) => break,
                        }
                    }
                }
            }
        }
    }

    ranges
        .into_iter()
        .map(|(start, end)| {
            let eval = evaluate_period(
                target,
                persisted_plans,
                completions,
                routine_sessions,
                start,
                end,
                as_of_date,
                now,
            );
            RoutineTrendBucket {
                start_date: start,
                end_date: end,
                observed_end_date: eval.observed_end_date,
                total_actual_minutes: eval.summary.total_actual_minutes,
                total_planned_minutes: eval.summary.total_planned_minutes.unwrap_or(0),
                scheduled_days: eval.summary.scheduled_days,
                executed_days: eval.summary.executed_days,
                is_partial_period: eval.summary.is_partial_period,
                averages: eval.summary.averages,
            }
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn evaluate_period(
    target: RoutinePlanTarget<'_>,
    persisted_plans: &[Plan],
    completions: &[Completion],
    routine_sessions: &[&Session],
    start: LocalDate,
    end: LocalDate,
    as_of_date: LocalDate,
    now: Timestamp,
) -> RoutineAnalyticsPeriod {
    if end < start {
        return RoutineAnalyticsPeriod {
            start_date: start,
            end_date: end,
            observed_end_date: None,
            summary: RoutineAnalyticsSummary::default(),
            points: Vec::new(),
        };
    }

    let routine_id = target.routine.id();
    let resolved_plans = resolve_plans(
        std::slice::from_ref(&target),
        persisted_plans,
        completions,
        start,
        end,
    );

    let mut plan_by_date: BTreeMap<LocalDate, &Plan> = BTreeMap::new();
    for plan in &resolved_plans {
        if plan.effective_date() >= start && plan.effective_date() <= end {
            plan_by_date.insert(plan.effective_date(), plan);
        }
    }

    // Track dates that had a persisted plan explicitly skipped on that date.
    let skipped_dates: HashSet<LocalDate> = resolved_plans
        .iter()
        .filter(|plan| plan.status() == PlanStatus::Skipped)
        .map(Plan::effective_date)
        .collect();

    // Group sessions by local tracking date.
    let mut sessions_by_date: BTreeMap<LocalDate, Vec<&Session>> = BTreeMap::new();
    for session in routine_sessions {
        if session.date() >= start && session.date() <= end {
            sessions_by_date
                .entry(session.date())
                .or_default()
                .push(*session);
        }
    }

    let observed_end_date = (as_of_date >= start).then(|| end.min(as_of_date));
    let observed_calendar_days = observed_end_date
        .map(|obs| (start.days_until(obs) + 1) as u64)
        .unwrap_or(0);
    let is_partial_period = start <= as_of_date && end > as_of_date;
    let includes_current_day = start <= as_of_date && as_of_date <= end;

    let mut points = Vec::new();
    let mut total_actual_minutes = 0_u64;
    let mut scheduled_actual_minutes = 0_u64;
    let mut targeted_actual_minutes = 0_u64;
    let mut untargeted_actual_minutes = 0_u64;
    let mut unscheduled_actual_minutes = 0_u64;
    let mut total_planned_minutes = 0_u64;
    let mut target_achieved_days = 0_u64;
    let mut targeted_scheduled_days = 0_u64;
    let mut executed_days = 0_u64;
    let mut scheduled_executed_days = 0_u64;
    let mut unscheduled_execution_days = 0_u64;
    let mut scheduled_days = 0_u64;
    let mut skipped_days = 0_u64;
    let mut completed_days = 0_u64;
    let mut zero_duration_recorded_days = 0_u64;
    let mut incomplete_session_days = 0_u64;
    let mut overtime_days = 0_u64;
    let mut overtime_minutes = 0_u64;
    let mut overlapping_sessions_detected = 0_u64;

    let mut date = start;
    loop {
        let is_future = date > as_of_date;
        let is_current_day = date == as_of_date;
        let plan = plan_by_date.get(&date).copied();
        let is_skipped = skipped_dates.contains(&date)
            || plan.is_some_and(|candidate| candidate.status() == PlanStatus::Skipped);
        let is_scheduled_slot = plan.is_some_and(Plan::is_executable) && !is_skipped;
        let planned_minutes = if is_scheduled_slot {
            plan.and_then(|candidate| {
                candidate
                    .planned_duration()
                    .map(|duration| u64::from(duration.minutes()))
            })
        } else {
            None
        };
        let has_target_duration = planned_minutes.is_some();

        let day_sessions = sessions_by_date
            .get(&date)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let agg = aggregate_day_sessions(day_sessions, now);
        let actual_minutes = agg.actual_minutes;
        let session_count = day_sessions.len() as u64;
        let has_incomplete_session = agg.has_incomplete_session;

        let is_completed = completions.iter().any(|completion| {
            completion.matches_routine_on(routine_id, date)
                || plan.is_some_and(|candidate| completion.matches_plan_on(candidate.id(), date))
        });

        let day_scheduled_actual = if is_scheduled_slot { actual_minutes } else { 0 };
        let day_unscheduled_actual = if is_scheduled_slot { 0 } else { actual_minutes };
        let day_overtime = match planned_minutes {
            Some(target_mins) if is_scheduled_slot && target_mins > 0 => {
                actual_minutes.saturating_sub(target_mins)
            }
            _ => 0,
        };
        let target_achieved = !is_future
            && is_scheduled_slot
            && planned_minutes
                .is_some_and(|target_mins| target_mins > 0 && actual_minutes >= target_mins);

        let status = if is_future {
            RoutineDayStatus::Future
        } else if has_incomplete_session {
            RoutineDayStatus::IncompleteSession
        } else if is_skipped {
            RoutineDayStatus::Skipped
        } else if is_scheduled_slot {
            if actual_minutes > 0 {
                RoutineDayStatus::Executed
            } else if session_count > 0 {
                RoutineDayStatus::ZeroDurationRecorded
            } else {
                RoutineDayStatus::NoRecord
            }
        } else if actual_minutes > 0 {
            RoutineDayStatus::UnscheduledExecution
        } else {
            RoutineDayStatus::NotScheduled
        };

        if !is_future {
            overlapping_sessions_detected =
                overlapping_sessions_detected.saturating_add(agg.overlapping_sessions_detected);
            total_actual_minutes = total_actual_minutes.saturating_add(actual_minutes);
            scheduled_actual_minutes =
                scheduled_actual_minutes.saturating_add(day_scheduled_actual);
            unscheduled_actual_minutes =
                unscheduled_actual_minutes.saturating_add(day_unscheduled_actual);

            if is_scheduled_slot {
                scheduled_days = scheduled_days.saturating_add(1);
                if let Some(target_mins) = planned_minutes {
                    targeted_scheduled_days = targeted_scheduled_days.saturating_add(1);
                    total_planned_minutes = total_planned_minutes.saturating_add(target_mins);
                    targeted_actual_minutes =
                        targeted_actual_minutes.saturating_add(actual_minutes);
                } else {
                    untargeted_actual_minutes =
                        untargeted_actual_minutes.saturating_add(actual_minutes);
                }
                if actual_minutes > 0 {
                    scheduled_executed_days = scheduled_executed_days.saturating_add(1);
                }
                if target_achieved {
                    target_achieved_days = target_achieved_days.saturating_add(1);
                }
                if day_overtime > 0 {
                    overtime_days = overtime_days.saturating_add(1);
                    overtime_minutes = overtime_minutes.saturating_add(day_overtime);
                }
                if actual_minutes == 0 && session_count > 0 && !has_incomplete_session {
                    zero_duration_recorded_days = zero_duration_recorded_days.saturating_add(1);
                }
            } else if actual_minutes > 0 {
                unscheduled_execution_days = unscheduled_execution_days.saturating_add(1);
            }

            if is_skipped {
                skipped_days = skipped_days.saturating_add(1);
            }
            if actual_minutes > 0 {
                executed_days = executed_days.saturating_add(1);
            }
            if is_completed {
                completed_days = completed_days.saturating_add(1);
            }
            if has_incomplete_session {
                incomplete_session_days = incomplete_session_days.saturating_add(1);
            }
        }

        points.push(RoutineDayPoint {
            date,
            planned_minutes,
            has_target_duration,
            actual_minutes,
            scheduled_actual_minutes: day_scheduled_actual,
            unscheduled_actual_minutes: day_unscheduled_actual,
            overtime_minutes: day_overtime,
            session_count,
            has_incomplete_session,
            is_scheduled: is_scheduled_slot && !is_future,
            is_skipped,
            is_completed,
            target_achieved,
            is_future,
            is_current_day,
            status,
        });

        if date == end {
            break;
        }
        date = date.checked_add_days(1).expect("bounded date range");
    }

    let total_planned_opt = (targeted_scheduled_days > 0).then_some(total_planned_minutes);
    let variance_minutes =
        total_planned_opt.map(|planned| i128::from(targeted_actual_minutes) - i128::from(planned));
    let time_attainment_ratio = total_planned_opt
        .filter(|&planned| planned > 0)
        .map(|planned| targeted_actual_minutes as f64 / planned as f64);
    let target_attainment_rate_pct = (targeted_scheduled_days > 0)
        .then_some((target_achieved_days as f64 / targeted_scheduled_days as f64) * 100.0);

    let averages = RoutineAverages {
        execution_day: AverageMetric::calculate(total_actual_minutes, executed_days),
        scheduled_day: AverageMetric::calculate(scheduled_actual_minutes, scheduled_days),
        calendar_day: AverageMetric::calculate(total_actual_minutes, observed_calendar_days),
    };

    let summary = RoutineAnalyticsSummary {
        total_actual_minutes,
        scheduled_actual_minutes,
        targeted_actual_minutes,
        untargeted_actual_minutes,
        unscheduled_actual_minutes,
        total_planned_minutes: total_planned_opt,
        variance_minutes,
        time_attainment_ratio,
        target_achieved_days,
        targeted_scheduled_days,
        target_attainment_rate_pct,
        executed_days,
        scheduled_executed_days,
        unscheduled_execution_days,
        scheduled_days,
        skipped_days,
        completed_days,
        zero_duration_recorded_days,
        incomplete_session_days,
        overtime_days,
        overtime_minutes,
        overlapping_sessions_detected,
        observed_calendar_days,
        is_partial_period,
        includes_current_day,
        averages,
    };

    RoutineAnalyticsPeriod {
        start_date: start,
        end_date: end,
        observed_end_date,
        summary,
        points,
    }
}

struct DaySessionAggregation {
    actual_minutes: u64,
    has_incomplete_session: bool,
    overlapping_sessions_detected: u64,
}

/// Aggregate all Sessions for one Routine on a single local date.
///
/// Sequential non-overlapping Sessions sum cleanly without duplication.
/// Overlapping wall-clock intervals are detected explicitly and capped to the
/// union interval span so overlapping or duplicate Sessions never inflate
/// tracked duration while paused time stays excluded.
fn aggregate_day_sessions(sessions: &[&Session], now: Timestamp) -> DaySessionAggregation {
    if sessions.is_empty() {
        return DaySessionAggregation {
            actual_minutes: 0,
            has_incomplete_session: false,
            overlapping_sessions_detected: 0,
        };
    }

    let has_incomplete_session = sessions.iter().any(|session| session.is_open());

    let mut spans = sessions
        .iter()
        .map(|session| {
            let start_ms = session.started_at().unix_millis();
            let end_ms = session
                .ended_at()
                .or_else(|| session.paused_at())
                .map(Timestamp::unix_millis)
                .unwrap_or_else(|| now.unix_millis().max(start_ms))
                .max(start_ms);
            let active_ms = session_active_millis(session, now);
            (start_ms, end_ms, active_ms)
        })
        .collect::<Vec<_>>();

    spans.sort_by_key(|&(start_ms, end_ms, _)| (start_ms, end_ms));

    let mut overlapping_sessions_detected = 0_u64;
    let mut total_minutes = 0_u64;

    let mut cluster_start = spans[0].0;
    let mut cluster_end = spans[0].1;
    let mut cluster_active_ms = spans[0].2;

    for &(start_ms, end_ms, active_ms) in &spans[1..] {
        if start_ms < cluster_end {
            overlapping_sessions_detected = overlapping_sessions_detected.saturating_add(1);
            cluster_end = cluster_end.max(end_ms);
            cluster_active_ms = cluster_active_ms.saturating_add(active_ms);
        } else {
            let cluster_union_ms = u64::try_from(cluster_end - cluster_start).unwrap_or(0);
            total_minutes =
                total_minutes.saturating_add(cluster_active_ms.min(cluster_union_ms) / 60_000);
            cluster_start = start_ms;
            cluster_end = end_ms;
            cluster_active_ms = active_ms;
        }
    }

    let cluster_union_ms = u64::try_from(cluster_end - cluster_start).unwrap_or(0);
    total_minutes = total_minutes.saturating_add(cluster_active_ms.min(cluster_union_ms) / 60_000);

    DaySessionAggregation {
        actual_minutes: total_minutes,
        has_incomplete_session,
        overlapping_sessions_detected,
    }
}

fn session_active_millis(session: &Session, now: Timestamp) -> u64 {
    let active_segment = session
        .active_started_at()
        .map(|started| started.elapsed_millis_until(now))
        .unwrap_or(0);
    session.accumulated_millis().saturating_add(active_segment)
}

fn session_matches_routine(
    session: &Session,
    routine_id: &RoutineId,
    routine_plan_ids: &HashSet<crate::PlanId>,
) -> bool {
    session.routine_id() == Some(routine_id)
        || session
            .plan_id()
            .is_some_and(|plan_id| routine_plan_ids.contains(plan_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{PlanId, PlannedDuration, Routine, ScheduleRule, SessionId, Weekday};

    fn d(value: &str) -> LocalDate {
        LocalDate::parse(value).unwrap()
    }

    fn make_routine(id: &str, title: &str, minutes: u32, schedule: ScheduleRule) -> Routine {
        Routine::new(
            RoutineId::new(id).unwrap(),
            title,
            "",
            PlannedDuration::from_minutes(minutes).unwrap(),
            schedule,
            Timestamp::from_unix_seconds(1_767_225_600), // 2026-01-01T00:00:00Z
        )
        .unwrap()
    }

    fn finished_session(
        id: &str,
        routine_id: &RoutineId,
        plan_id: Option<PlanId>,
        date: LocalDate,
        start_sec: i64,
        duration_sec: i64,
    ) -> Session {
        Session::new(
            SessionId::new(id).unwrap(),
            Some(routine_id.clone()),
            plan_id,
            date,
            Timestamp::from_unix_seconds(start_sec),
            Some(Timestamp::from_unix_seconds(start_sec + duration_sec)),
        )
        .unwrap()
    }

    fn approx_eq(actual: Option<f64>, expected: f64) {
        let value = actual.expect("expected Some(f64)");
        assert!(
            (value - expected).abs() < 1e-6,
            "expected {expected}, got {value}"
        );
    }

    #[test]
    fn daily_routine_computes_all_three_average_modes_and_24h_ratios() {
        let routine = make_routine("r-daily", "English Study", 30, ScheduleRule::Daily);
        let created = d("2026-01-01");
        // Full week: Mon 2026-01-05 .. Sun 2026-01-11
        let sessions = vec![
            finished_session(
                "s1",
                routine.id(),
                None,
                d("2026-01-05"),
                1_767_600_000,
                30 * 60,
            ),
            finished_session(
                "s2",
                routine.id(),
                None,
                d("2026-01-06"),
                1_767_686_400,
                60 * 60,
            ),
            finished_session(
                "s3",
                routine.id(),
                None,
                d("2026-01-08"),
                1_767_859_200,
                45 * 60,
            ),
            finished_session(
                "s4",
                routine.id(),
                None,
                d("2026-01-10"),
                1_768_032_000,
                15 * 60,
            ),
        ];
        // Total = 150m across 4 execution days, 7 scheduled days, 7 calendar days.
        let analytics = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Week,
            d("2026-01-07"),
            d("2026-01-11"),
            Timestamp::from_unix_seconds(1_768_150_000),
            false,
        );

        let s = analytics.current().summary();
        assert_eq!(s.total_actual_minutes(), 150);
        assert_eq!(s.total_planned_minutes(), Some(210));
        assert_eq!(s.variance_minutes(), Some(-60));
        assert_eq!(s.executed_days(), 4);
        assert_eq!(s.scheduled_days(), 7);
        assert_eq!(s.target_achieved_days(), 3); // 30>=30, 60>=30, 45>=30; 15<30
        assert_eq!(s.overtime_days(), 2);
        assert_eq!(s.overtime_minutes(), 45); // 30 + 15

        // Execution-day average: 150 / 4 = 37.5m -> 37.5 / 1440 * 100
        assert_eq!(s.averages().execution_day().denominator_days(), 4);
        approx_eq(s.averages().execution_day().average_minutes(), 37.5);
        approx_eq(
            s.averages().execution_day().daily_investment_ratio_pct(),
            (37.5 / 1440.0) * 100.0,
        );

        // Scheduled-day average: 150 / 7
        assert_eq!(s.averages().scheduled_day().denominator_days(), 7);
        approx_eq(s.averages().scheduled_day().average_minutes(), 150.0 / 7.0);
        approx_eq(
            s.averages().scheduled_day().daily_investment_ratio_pct(),
            (150.0 / 7.0 / 1440.0) * 100.0,
        );

        // Calendar-day average: 150 / 7
        assert_eq!(s.averages().calendar_day().denominator_days(), 7);
        approx_eq(s.averages().calendar_day().average_minutes(), 150.0 / 7.0);
    }

    #[test]
    fn mwf_routine_excludes_non_scheduled_weekdays_and_reports_unscheduled_separately() {
        let routine = make_routine(
            "r-mwf",
            "Exercise",
            60,
            ScheduleRule::custom([Weekday::Mon, Weekday::Wed, Weekday::Fri]).unwrap(),
        );
        let created = d("2026-01-01");
        let sessions = vec![
            // Mon (scheduled): 60m
            finished_session(
                "s-mon",
                routine.id(),
                None,
                d("2026-01-05"),
                1_767_600_000,
                60 * 60,
            ),
            // Wed (scheduled): 30m
            finished_session(
                "s-wed",
                routine.id(),
                None,
                d("2026-01-07"),
                1_767_772_800,
                30 * 60,
            ),
            // Fri (scheduled): missed (0m)
            // Sat (NOT scheduled): 45m unscheduled execution
            finished_session(
                "s-sat",
                routine.id(),
                None,
                d("2026-01-10"),
                1_768_032_000,
                45 * 60,
            ),
        ];

        let analytics = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Week,
            d("2026-01-05"),
            d("2026-01-11"),
            Timestamp::from_unix_seconds(1_768_150_000),
            false,
        );

        let s = analytics.current().summary();
        assert_eq!(s.scheduled_days(), 3); // Mon, Wed, Fri ONLY
        assert_eq!(s.total_actual_minutes(), 135);
        assert_eq!(s.scheduled_actual_minutes(), 90);
        assert_eq!(s.unscheduled_actual_minutes(), 45);
        assert_eq!(s.executed_days(), 3); // Mon, Wed, Sat
        assert_eq!(s.scheduled_executed_days(), 2); // Mon, Wed
        assert_eq!(s.unscheduled_execution_days(), 1); // Sat

        // Scheduled-day average: 90 / 3 = 30.0 (unscheduled Sat 45m is NOT silently added!)
        assert_eq!(s.averages().scheduled_day().numerator_minutes(), 90);
        assert_eq!(s.averages().scheduled_day().denominator_days(), 3);
        approx_eq(s.averages().scheduled_day().average_minutes(), 30.0);

        // Execution-day average: 135 / 3 = 45.0
        approx_eq(s.averages().execution_day().average_minutes(), 45.0);

        // Calendar-day average: 135 / 7
        approx_eq(s.averages().calendar_day().average_minutes(), 135.0 / 7.0);

        // Verify non-scheduled days are NotScheduled, not NoRecord (missed)
        let points = analytics.current().points();
        assert_eq!(points[1].status(), RoutineDayStatus::NotScheduled); // Tue
        assert_eq!(points[3].status(), RoutineDayStatus::NotScheduled); // Thu
        assert_eq!(points[4].status(), RoutineDayStatus::NoRecord); // Fri missed
        assert_eq!(points[5].status(), RoutineDayStatus::UnscheduledExecution); // Sat
        assert_eq!(points[6].status(), RoutineDayStatus::NotScheduled); // Sun
    }

    #[test]
    fn multiple_sessions_per_day_count_as_one_execution_day_and_overlaps_are_deduplicated() {
        let routine = make_routine("r-multi", "Development Study", 60, ScheduleRule::Weekdays);
        let created = d("2026-01-01");
        let sessions = vec![
            // Mon: two sequential non-overlapping sessions: 20m + 40m = 60m on 1 day
            finished_session(
                "m1",
                routine.id(),
                None,
                d("2026-01-05"),
                1_767_600_000,
                20 * 60,
            ),
            finished_session(
                "m2",
                routine.id(),
                None,
                d("2026-01-05"),
                1_767_603_600,
                40 * 60,
            ),
            // Tue: two overlapping sessions: [10:00..10:30] and [10:15..10:45] -> union 45m, 1 overlap
            finished_session(
                "t1",
                routine.id(),
                None,
                d("2026-01-06"),
                1_767_686_400,
                30 * 60,
            ),
            finished_session(
                "t2",
                routine.id(),
                None,
                d("2026-01-06"),
                1_767_687_300,
                30 * 60,
            ),
        ];

        let analytics = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Week,
            d("2026-01-05"),
            d("2026-01-11"),
            Timestamp::from_unix_seconds(1_768_150_000),
            false,
        );

        let points = analytics.current().points();
        assert_eq!(points[0].actual_minutes(), 60);
        assert_eq!(points[0].session_count(), 2);
        assert_eq!(points[1].actual_minutes(), 45);
        assert_eq!(points[1].session_count(), 2);

        let s = analytics.current().summary();
        assert_eq!(s.total_actual_minutes(), 105);
        assert_eq!(s.executed_days(), 2); // distinct dates, NOT 4
        assert_eq!(s.overlapping_sessions_detected(), 1);
        approx_eq(s.averages().execution_day().average_minutes(), 52.5);
    }

    #[test]
    fn skipped_and_rescheduled_occurrences_and_completion_independence() {
        let routine = make_routine(
            "r-sched",
            "Reading",
            30,
            ScheduleRule::custom([Weekday::Mon, Weekday::Wed, Weekday::Fri]).unwrap(),
        );
        let created = d("2026-01-01");
        // Skip Mon; move Wed -> Thu; Fri normal.
        let mut skipped_mon = Plan::from_routine(&routine, d("2026-01-05"), created).unwrap();
        skipped_mon.skip();
        let mut moved_wed = Plan::from_routine(&routine, d("2026-01-07"), created).unwrap();
        moved_wed.move_to(d("2026-01-08"));

        // Mark Fri completed WITHOUT tracking any time (completion != execution).
        let completions = vec![Completion::for_routine(
            routine.id().clone(),
            d("2026-01-09"),
        )];
        // Track 30m on Thu (the moved destination) and 10m on skipped Mon (unscheduled).
        let sessions = vec![
            finished_session(
                "s-mon-skip",
                routine.id(),
                Some(skipped_mon.id().clone()),
                d("2026-01-05"),
                1_767_600_000,
                10 * 60,
            ),
            finished_session(
                "s-thu-moved",
                routine.id(),
                Some(moved_wed.id().clone()),
                d("2026-01-08"),
                1_767_859_200,
                30 * 60,
            ),
        ];

        let analytics = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[skipped_mon, moved_wed],
            &completions,
            &sessions,
            RoutineAnalyticsPeriodKind::Week,
            d("2026-01-05"),
            d("2026-01-11"),
            Timestamp::from_unix_seconds(1_768_150_000),
            false,
        );

        let s = analytics.current().summary();
        assert_eq!(s.scheduled_days(), 2); // Thu (moved) + Fri; Mon skipped, Wed moved away
        assert_eq!(s.skipped_days(), 1);
        assert_eq!(s.scheduled_actual_minutes(), 30);
        assert_eq!(s.unscheduled_actual_minutes(), 10);
        assert_eq!(s.completed_days(), 1); // Fri completed
        assert_eq!(s.scheduled_executed_days(), 1); // Only Thu executed
        approx_eq(s.averages().scheduled_day().average_minutes(), 15.0); // 30 / 2

        let points = analytics.current().points();
        assert_eq!(points[0].status(), RoutineDayStatus::Skipped); // Mon
        assert_eq!(points[2].status(), RoutineDayStatus::NotScheduled); // Wed moved away
        assert_eq!(points[3].status(), RoutineDayStatus::Executed); // Thu destination
        assert_eq!(points[4].status(), RoutineDayStatus::NoRecord); // Fri completed but 0 tracked
        assert!(points[4].is_completed());
    }

    #[test]
    fn historical_goal_rename_archive_and_recurrence_changes_preserve_snapshots() {
        let routine = make_routine(
            "r-hist",
            "Old Name",
            30,
            ScheduleRule::custom([Weekday::Mon, Weekday::Wed]).unwrap(),
        );
        let created = d("2026-01-01");
        // Historical persisted plans captured before rename/goal/recurrence/archive changes:
        let mon_plan = Plan::from_routine(&routine, d("2026-01-05"), created).unwrap();
        let mut wed_plan = Plan::from_routine(&routine, d("2026-01-07"), created).unwrap();
        wed_plan.set_duration_override(Some(PlannedDuration::from_minutes(45).unwrap()));

        let sessions = vec![
            finished_session(
                "h1",
                routine.id(),
                Some(mon_plan.id().clone()),
                d("2026-01-05"),
                1_767_600_000,
                30 * 60,
            ),
            finished_session(
                "h2",
                routine.id(),
                Some(wed_plan.id().clone()),
                d("2026-01-07"),
                1_767_772_800,
                40 * 60,
            ),
        ];

        // Later: same stable RoutineId with renamed title, 90m default goal, weekend schedule, and archived!
        let mut updated_routine =
            make_routine("r-hist", "Renamed Exercise", 90, ScheduleRule::Weekends);
        updated_routine.archive();

        let analytics = analyze_routine(
            RoutinePlanTarget {
                routine: &updated_routine,
                created_local_date: created,
            },
            &[mon_plan, wed_plan],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Week,
            d("2026-01-05"),
            d("2026-01-11"),
            Timestamp::from_unix_seconds(1_768_150_000),
            false,
        );

        let points = analytics.current().points();
        // Historical planned durations remain 30m (Mon) and 45m (Wed), NOT 90m!
        assert_eq!(points[0].planned_minutes(), Some(30));
        assert!(points[0].target_achieved());
        assert_eq!(points[2].planned_minutes(), Some(45));
        assert!(!points[2].target_achieved()); // 40m < 45m
        // Archived routine generates no virtual Sat/Sun plans!
        assert_eq!(points[5].planned_minutes(), None);
        assert_eq!(points[6].planned_minutes(), None);
        assert_eq!(analytics.current().summary().scheduled_days(), 2);
        assert_eq!(
            analytics.current().summary().total_planned_minutes(),
            Some(75)
        );
    }

    #[test]
    fn partial_current_period_excludes_future_dates_and_compares_equivalent_previous_span() {
        let routine = make_routine("r-part", "English", 30, ScheduleRule::Daily);
        let created = d("2026-01-01");
        // Current week starts Mon 2026-01-12; today is Wed 2026-01-14 (3 observed days: Mon, Tue, Wed).
        // Previous week starts Mon 2026-01-05; equivalent span is Mon..Wed (2026-01-05..07).
        // Put a big session on previous Fri 2026-01-09 to prove equivalent-period clipping excludes it!
        let sessions = vec![
            finished_session(
                "p-mon",
                routine.id(),
                None,
                d("2026-01-05"),
                1_767_600_000,
                20 * 60,
            ),
            finished_session(
                "p-fri",
                routine.id(),
                None,
                d("2026-01-09"),
                1_767_945_600,
                120 * 60,
            ),
            finished_session(
                "c-mon",
                routine.id(),
                None,
                d("2026-01-12"),
                1_768_204_800,
                30 * 60,
            ),
            finished_session(
                "c-wed",
                routine.id(),
                None,
                d("2026-01-14"),
                1_768_377_600,
                30 * 60,
            ),
        ];

        let analytics = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Week,
            d("2026-01-14"),
            d("2026-01-14"),
            Timestamp::from_unix_seconds(1_768_400_000),
            true,
        );

        let curr = analytics.current();
        assert!(curr.summary().is_partial_period());
        assert!(curr.summary().includes_current_day());
        assert_eq!(curr.observed_end_date(), Some(d("2026-01-14")));
        assert_eq!(curr.summary().observed_calendar_days(), 3);
        assert_eq!(curr.summary().scheduled_days(), 3); // Thu..Sun are Future, NOT missed
        assert_eq!(curr.points()[3].status(), RoutineDayStatus::Future);
        assert!(curr.points()[2].is_current_day());

        let prev = analytics.previous().expect("previous period requested");
        assert_eq!(prev.start_date(), d("2026-01-05"));
        assert_eq!(prev.end_date(), d("2026-01-07")); // equivalent 3-day span!
        assert_eq!(prev.summary().total_actual_minutes(), 20); // Fri 120m excluded

        let cmp = analytics.comparison().expect("comparison delta");
        assert_eq!(cmp.actual_minutes_delta(), 40); // 60 - 20
    }

    #[test]
    fn zero_duration_incomplete_session_and_zero_denominators_are_distinct_and_safe() {
        let routine = make_routine("r-edge", "Focus", 30, ScheduleRule::Weekdays);
        let created = d("2026-01-01");
        let now = Timestamp::from_unix_seconds(1_767_690_000);
        // Mon: finished session with 20 seconds -> 0m recorded
        // Tue: open running session (incomplete)
        let sessions = vec![
            finished_session(
                "s-zero",
                routine.id(),
                None,
                d("2026-01-05"),
                1_767_600_000,
                20,
            ),
            Session::start(
                SessionId::new("s-open").unwrap(),
                Some(routine.id().clone()),
                None,
                d("2026-01-06"),
                Timestamp::from_unix_seconds(1_767_689_400), // 10m running
            )
            .unwrap(),
        ];

        let analytics = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Week,
            d("2026-01-06"),
            d("2026-01-06"),
            now,
            false,
        );

        let points = analytics.current().points();
        assert_eq!(points[0].status(), RoutineDayStatus::ZeroDurationRecorded);
        assert_eq!(points[1].status(), RoutineDayStatus::IncompleteSession);
        assert_eq!(
            analytics.current().summary().zero_duration_recorded_days(),
            1
        );
        assert_eq!(analytics.current().summary().incomplete_session_days(), 1);

        // Zero denominators: routine with no recorded executions in Lifetime returns None averages.
        let empty = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &[],
            RoutineAnalyticsPeriodKind::Lifetime,
            d("2026-01-10"),
            d("2026-01-10"),
            now,
            false,
        );
        assert_eq!(empty.first_execution_date(), None);
        assert_eq!(
            empty
                .current()
                .summary()
                .averages()
                .execution_day()
                .average_minutes(),
            None
        );
        assert_eq!(
            empty
                .current()
                .summary()
                .averages()
                .scheduled_day()
                .average_minutes(),
            None
        );
        assert_eq!(
            empty
                .current()
                .summary()
                .averages()
                .calendar_day()
                .average_minutes(),
            None
        );
        assert_eq!(
            empty
                .current()
                .summary()
                .averages()
                .calendar_day()
                .daily_investment_ratio_pct(),
            None
        );
    }

    #[test]
    fn lifetime_starts_at_first_execution_and_preserves_elapsed_duration_across_dst_and_date_boundaries()
     {
        let routine = make_routine("r-life", "Study", 60, ScheduleRule::Daily);
        let created = d("2025-11-01");
        // First execution is NOT until 2026-03-08 (US DST spring-forward date; 23h local day).
        // Elapsed duration is still 90 exact UTC minutes; ratio still uses nominal 1440m day!
        // Also an overnight session started 2026-03-09 23:30 UTC lasting 60m stays on 2026-03-09.
        let sessions = vec![
            finished_session(
                "dst-1",
                routine.id(),
                None,
                d("2026-03-08"),
                1_772_953_200,
                90 * 60,
            ),
            finished_session(
                "overnight",
                routine.id(),
                None,
                d("2026-03-09"),
                1_773_099_000,
                60 * 60,
            ),
        ];

        let analytics = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Lifetime,
            d("2026-03-10"),
            d("2026-03-10"),
            Timestamp::from_unix_seconds(1_773_180_000),
            false,
        );

        assert_eq!(analytics.first_execution_date(), Some(d("2026-03-08")));
        assert_eq!(analytics.current().start_date(), d("2026-03-08"));
        assert_eq!(analytics.current().end_date(), d("2026-03-10"));
        assert_eq!(analytics.current().summary().observed_calendar_days(), 3); // 08, 09, 10 (not Nov..Mar!)
        assert_eq!(analytics.current().summary().total_actual_minutes(), 150);
        // Calendar average: 150 / 3 = 50.0m; nominal 1440m ratio = 50 / 1440 * 100
        approx_eq(
            analytics
                .current()
                .summary()
                .averages()
                .calendar_day()
                .average_minutes(),
            50.0,
        );
        approx_eq(
            analytics
                .current()
                .summary()
                .averages()
                .calendar_day()
                .daily_investment_ratio_pct(),
            (50.0 / 1440.0) * 100.0,
        );
        assert!(!analytics.trend_buckets().is_empty());
    }

    #[test]
    fn multi_routine_comparison_uses_consistent_period_denominators() {
        let daily = make_routine("r-1", "English", 30, ScheduleRule::Daily);
        let mwf = make_routine(
            "r-2",
            "Exercise",
            60,
            ScheduleRule::custom([Weekday::Mon, Weekday::Wed, Weekday::Fri]).unwrap(),
        );
        let created = d("2026-01-01");
        let sessions = vec![
            finished_session(
                "s1",
                daily.id(),
                None,
                d("2026-01-05"),
                1_767_600_000,
                35 * 60,
            ),
            finished_session(
                "s2",
                mwf.id(),
                None,
                d("2026-01-05"),
                1_767_610_000,
                60 * 60,
            ),
        ];
        let comparison = compare_routines_for_range(
            &[
                RoutinePlanTarget {
                    routine: &daily,
                    created_local_date: created,
                },
                RoutinePlanTarget {
                    routine: &mwf,
                    created_local_date: created,
                },
            ],
            &[],
            &[],
            &sessions,
            ComparisonRange {
                start: d("2026-01-05"),
                end: d("2026-01-11"),
                as_of_date: d("2026-01-11"),
            },
            Timestamp::from_unix_seconds(1_768_150_000),
        );

        assert_eq!(comparison.observed_calendar_days(), 7);
        assert_eq!(comparison.items().len(), 2);
        // Both share 7 calendar days while preserving each routine's own scheduled denominator (7 vs 3).
        assert_eq!(
            comparison.items()[0]
                .averages()
                .calendar_day()
                .denominator_days(),
            7
        );
        assert_eq!(
            comparison.items()[1]
                .averages()
                .calendar_day()
                .denominator_days(),
            7
        );
        assert_eq!(
            comparison.items()[0]
                .averages()
                .scheduled_day()
                .denominator_days(),
            7
        );
        assert_eq!(
            comparison.items()[1]
                .averages()
                .scheduled_day()
                .denominator_days(),
            3
        );
        approx_eq(
            comparison.items()[0]
                .averages()
                .calendar_day()
                .average_minutes(),
            5.0,
        );
        approx_eq(
            comparison.items()[1]
                .averages()
                .scheduled_day()
                .average_minutes(),
            20.0,
        );
    }

    #[test]
    fn long_term_lifetime_switches_to_monthly_buckets_and_monthly_comparison_clamps_short_months() {
        let routine = make_routine("r-long", "Reading", 30, ScheduleRule::Daily);
        let created = d("2025-01-01");
        let sessions = vec![
            finished_session(
                "s-feb-1",
                routine.id(),
                None,
                d("2026-02-01"),
                1_769_904_000,
                30 * 60,
            ),
            finished_session(
                "s-feb-28",
                routine.id(),
                None,
                d("2026-02-28"),
                1_772_236_800,
                30 * 60,
            ),
            finished_session(
                "s-mar-1",
                routine.id(),
                None,
                d("2026-03-01"),
                1_772_323_200,
                45 * 60,
            ),
            finished_session(
                "s-mar-31",
                routine.id(),
                None,
                d("2026-03-31"),
                1_774_915_200,
                45 * 60,
            ),
            finished_session(
                "s-oct-1",
                routine.id(),
                None,
                d("2026-10-01"),
                1_790_812_800,
                60 * 60,
            ),
        ];

        // Full March compared against February (28 days).
        let march = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Month,
            d("2026-03-15"),
            d("2026-03-31"),
            Timestamp::from_unix_seconds(1_774_999_000),
            true,
        );
        let prev = march.previous().expect("previous month");
        assert_eq!(prev.start_date(), d("2026-02-01"));
        assert_eq!(prev.end_date(), d("2026-02-28"));
        assert_eq!(march.current().summary().total_actual_minutes(), 90);
        assert_eq!(prev.summary().total_actual_minutes(), 60);

        // Long-term lifetime spanning >180 days (Feb 1 -> Oct 1 = 243 days) produces monthly buckets.
        let lifetime = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Lifetime,
            d("2026-10-01"),
            d("2026-10-01"),
            Timestamp::from_unix_seconds(1_790_899_000),
            false,
        );
        assert_eq!(lifetime.first_execution_date(), Some(d("2026-02-01")));
        assert_eq!(lifetime.trend_buckets().len(), 9); // Feb..Oct inclusive
        assert_eq!(lifetime.trend_buckets()[0].start_date(), d("2026-02-01"));
        assert_eq!(lifetime.trend_buckets()[8].end_date(), d("2026-10-01"));
    }

    #[test]
    fn open_ended_recurring_routine_tracks_averages_and_excludes_target_attainment() {
        let routine = Routine::new(
            RoutineId::new("r-open").unwrap(),
            "Free Reading",
            "",
            None,
            ScheduleRule::custom([Weekday::Mon, Weekday::Wed, Weekday::Fri]).unwrap(),
            Timestamp::from_unix_seconds(1_767_225_600),
        )
        .unwrap();
        let created = d("2026-01-01");
        let sessions = vec![
            finished_session(
                "s1",
                routine.id(),
                None,
                d("2026-01-05"),
                1_767_600_000,
                90 * 60,
            ),
            finished_session(
                "s2",
                routine.id(),
                None,
                d("2026-01-07"),
                1_767_772_800,
                30 * 60,
            ),
        ];

        // Open-ended running session must NEVER trigger target-reached notifications.
        let running = Session::start(
            SessionId::new("s-running").unwrap(),
            Some(routine.id().clone()),
            None,
            d("2026-01-09"),
            Timestamp::from_unix_seconds(1_767_945_600),
        )
        .unwrap();
        assert!(
            crate::target_reached_sessions_at_with_plans(
                &[running],
                std::slice::from_ref(&routine),
                &[],
                Timestamp::from_unix_seconds(1_767_956_400), // 3 hours running!
            )
            .unwrap()
            .is_empty()
        );

        let analytics = analyze_routine(
            RoutinePlanTarget {
                routine: &routine,
                created_local_date: created,
            },
            &[],
            &[],
            &sessions,
            RoutineAnalyticsPeriodKind::Week,
            d("2026-01-05"),
            d("2026-01-11"),
            Timestamp::from_unix_seconds(1_768_150_000),
            false,
        );

        let s = analytics.current().summary();
        assert_eq!(s.total_actual_minutes(), 120);
        assert_eq!(s.targeted_actual_minutes(), 0);
        assert_eq!(s.untargeted_actual_minutes(), 120);
        assert_eq!(s.total_planned_minutes(), None);
        assert_eq!(s.variance_minutes(), None);
        assert_eq!(s.time_attainment_ratio(), None);
        assert_eq!(s.target_attainment_rate_pct(), None);
        assert_eq!(s.targeted_scheduled_days(), 0);
        assert_eq!(s.overtime_days(), 0);
        assert_eq!(s.overtime_minutes(), 0);
        assert_eq!(s.scheduled_days(), 3); // Mon, Wed, Fri still count for scheduled-day average!
        approx_eq(s.averages().execution_day().average_minutes(), 60.0);
        approx_eq(s.averages().scheduled_day().average_minutes(), 40.0);
        approx_eq(s.averages().calendar_day().average_minutes(), 120.0 / 7.0);
        approx_eq(
            s.averages().execution_day().daily_investment_ratio_pct(),
            (60.0 / 1440.0) * 100.0,
        );
    }
}
