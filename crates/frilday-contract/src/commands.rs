//! Transport-neutral command logic over the FrilDay domain core.
//!
//! Desktop IPC and the iPhone WASM bridge both call these functions, so a
//! client never owns a second copy of a planning, timer or review rule.

use std::collections::{HashMap, HashSet};

use frilday_core::{
    actual_minutes_for_routine, aggregate_for_date, analyze_routine, compare_routines_for_range,
    completed_dates_between, completion_count_for_routine, completion_stats_between_with_plans,
    completion_stats_for_week_with_plans, eligible_dates_between, pause_session_for_routine,
    resolve_standalone_plans, resume_session_for_routine, review_for_range, running_routine_id,
    start_session, stop_session_for_routine, target_reached_sessions_at_with_plans,
    toggle_routine_completion_for_plan, AverageMetric, ComparisonRange, Completion,
    ExternalPlanAvailability, ExternalPlanIdentity, LocalDate, Plan, PlanId, PlanSource,
    PlanStatus, PlannedDuration, ReviewDay, ReviewPeriod, ReviewTotals, Routine, RoutineAnalytics,
    RoutineAnalyticsPeriod, RoutineAnalyticsPeriodKind, RoutineAnalyticsSummary, RoutineAverages,
    RoutineCategory, RoutineComparisonItem, RoutineDayPoint, RoutineDayStatus, RoutineId,
    RoutinePeriodDelta, RoutinePlanTarget, RoutineStatsTarget, RoutineTrendBucket,
    RoutinesComparison, ScheduleRule, Session, SessionId, Timestamp,
};
use serde::{Deserialize, Serialize};

use crate::records::{PlanRecord, TaskRecord};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskInput {
    id: String,
    title: String,
    days_of_week: Vec<String>,
    duration_minutes: Option<u32>,
    #[serde(default)]
    scheduled_minute: Option<u16>,
    start_ymd: Option<String>,
    completion_limit: Option<u32>,
    occurrence_limit: Option<u32>,
    is_active: bool,
    created_at_millis: i64,
    created_local_date: String,
    category: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionInput {
    task_id: String,
    #[serde(default)]
    plan_id: Option<String>,
    date: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionOutput {
    task_id: String,
    plan_id: Option<String>,
    date: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanInput {
    id: String,
    routine_id: Option<String>,
    #[serde(default)]
    title: Option<String>,
    date: String,
    baseline_duration_minutes: Option<u32>,
    duration_override_minutes: Option<u32>,
    #[serde(default)]
    scheduled_minute: Option<u16>,
    status: String,
    moved_to_ymd: Option<String>,
    #[serde(default)]
    source: Option<PlanSourceInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanSourceInput {
    kind: String,
    #[serde(default)]
    provider_id: Option<String>,
    #[serde(default)]
    calendar_id: Option<String>,
    #[serde(default)]
    event_id: Option<String>,
    #[serde(default)]
    occurrence_id: Option<String>,
    #[serde(default = "default_source_availability")]
    availability: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanOutput {
    id: String,
    routine_id: Option<String>,
    title: Option<String>,
    date: String,
    baseline_duration_minutes: Option<u32>,
    duration_override_minutes: Option<u32>,
    planned_duration_minutes: Option<u32>,
    scheduled_minute: Option<u16>,
    status: String,
    moved_to_ymd: Option<String>,
    effective_date: String,
    executable: bool,
    source: PlanSourceOutput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanSourceOutput {
    kind: String,
    provider_id: Option<String>,
    calendar_id: Option<String>,
    event_id: Option<String>,
    occurrence_id: Option<String>,
    availability: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeEntryInput {
    id: String,
    task_id: String,
    #[serde(default)]
    plan_id: Option<String>,
    date: String,
    started_at: String,
    ended_at: Option<String>,
    #[serde(default)]
    paused_at: Option<String>,
    #[serde(default)]
    active_started_at: Option<String>,
    #[serde(default)]
    accumulated_millis: u64,
    started_at_millis: i64,
    ended_at_millis: Option<i64>,
    #[serde(default)]
    paused_at_millis: Option<i64>,
    #[serde(default)]
    active_started_at_millis: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeEntryOutput {
    id: String,
    task_id: String,
    plan_id: Option<String>,
    date: String,
    started_at: String,
    ended_at: Option<String>,
    paused_at: Option<String>,
    active_started_at: Option<String>,
    accumulated_millis: u64,
    minutes: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleRequest {
    tasks: Vec<TaskInput>,
    completions: Vec<CompletionInput>,
    #[serde(default)]
    plans: Vec<PlanInput>,
    week_start_ymd: String,
    include_archived: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleSlotsOutput {
    task_id: String,
    dates: Vec<String>,
    scheduled_dates: Vec<String>,
    completed_dates: Vec<String>,
    completion_count: usize,
    plans: Vec<PlanOutput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualPlanRequest {
    tasks: Vec<TaskInput>,
    completions: Vec<CompletionInput>,
    task_id: String,
    date_ymd: String,
}

pub fn core_visible_schedule(request: ScheduleRequest) -> Result<Vec<ScheduleSlotsOutput>, String> {
    let start = parse_date(&request.week_start_ymd)?;
    let end = start
        .checked_add_days(6)
        .map_err(|error| error.to_string())?;
    let completions = request
        .completions
        .iter()
        .map(completion_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let persisted_plans = request
        .plans
        .iter()
        .map(plan_from_input)
        .collect::<Result<Vec<_>, _>>()?;

    let mut slots = request
        .tasks
        .iter()
        .filter(|task| request.include_archived || task.is_active)
        .map(|task| {
            let routine = routine_from_task(task)?;
            let created_local_date = parse_date(&task.created_local_date)?;
            let target = RoutinePlanTarget {
                routine: &routine,
                created_local_date,
            };
            let plans =
                frilday_core::resolve_plans(&[target], &persisted_plans, &completions, start, end);
            let dates = plans
                .iter()
                .filter(|plan| plan.is_executable())
                .map(|plan| plan.effective_date())
                .filter(|date| *date >= start && *date <= end)
                .map(|date| date.to_string())
                .collect::<Vec<_>>();
            let scheduled_dates = eligible_dates_between(&routine, start, end, created_local_date)
                .into_iter()
                .map(|date| date.to_string())
                .collect();
            let completed_dates = completed_dates_between(&routine, start, end, &completions)
                .into_iter()
                .map(|date| date.to_string())
                .collect();

            Ok(ScheduleSlotsOutput {
                task_id: task.id.clone(),
                dates,
                scheduled_dates,
                completed_dates,
                completion_count: completion_count_for_routine(&completions, routine.id()),
                plans: plans.iter().map(plan_to_output).collect(),
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    for plan in frilday_core::resolve_standalone_plans(&persisted_plans, start, end) {
        let effective_date = plan.effective_date();
        let executable = plan.is_executable();
        let completed = completions
            .iter()
            .any(|completion| completion.matches_plan_on(plan.id(), effective_date));
        slots.push(ScheduleSlotsOutput {
            task_id: plan.id().to_string(),
            dates: executable
                .then_some(vec![effective_date.to_string()])
                .unwrap_or_default(),
            scheduled_dates: executable
                .then_some(vec![effective_date.to_string()])
                .unwrap_or_default(),
            completed_dates: completed
                .then_some(vec![effective_date.to_string()])
                .unwrap_or_default(),
            completion_count: usize::from(completed),
            plans: vec![plan_to_output(&plan)],
        });
    }

    Ok(slots)
}

pub fn core_virtual_plan_exists(request: VirtualPlanRequest) -> Result<bool, String> {
    let task = request
        .tasks
        .iter()
        .find(|task| task.id == request.task_id)
        .ok_or_else(|| "task not found".to_owned())?;
    let routine = routine_from_task(task)?;
    let completions = request
        .completions
        .iter()
        .map(completion_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let target = RoutinePlanTarget {
        routine: &routine,
        created_local_date: parse_date(&task.created_local_date)?,
    };

    Ok(frilday_core::has_virtual_plan_on_date(
        target,
        &completions,
        parse_date(&request.date_ymd)?,
    ))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleCompletionRequest {
    tasks: Vec<TaskInput>,
    completions: Vec<CompletionInput>,
    #[serde(default)]
    plans: Vec<PlanInput>,
    task_id: String,
    date: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleCompletionOutput {
    completions: Vec<CompletionOutput>,
    auto_archived: bool,
}

pub fn core_toggle_completion(
    request: ToggleCompletionRequest,
) -> Result<ToggleCompletionOutput, String> {
    let task = request
        .tasks
        .iter()
        .find(|task| task.id == request.task_id)
        .ok_or_else(|| "task not found".to_owned())?;
    let routine = routine_from_task(task)?;
    let routine_id = routine.id().clone();
    let date = parse_date(&request.date)?;
    let completions = request
        .completions
        .iter()
        .map(completion_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let persisted_plans = request
        .plans
        .iter()
        .map(plan_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let target = RoutinePlanTarget {
        routine: &routine,
        created_local_date: parse_date(&task.created_local_date)?,
    };
    let plan_id =
        frilday_core::resolve_plans(&[target], &persisted_plans, &completions, date, date)
            .into_iter()
            .find(|plan| plan.effective_date() == date && plan.is_executable())
            .map(|plan| plan.id().clone())
            .unwrap_or_else(|| Plan::id_for_routine(&routine_id, date));
    let next = toggle_routine_completion_for_plan(&completions, routine_id, plan_id, date);
    let auto_archived = routine.is_active() && routine.should_auto_archive(&next);

    Ok(ToggleCompletionOutput {
        completions: next.iter().filter_map(completion_to_output).collect(),
        auto_archived,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsRequest {
    tasks: Vec<TaskInput>,
    completions: Vec<CompletionInput>,
    #[serde(default)]
    plans: Vec<PlanInput>,
    week_start_ymd: String,
    today_ymd: String,
    month_start_ymd: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RateOutput {
    scheduled_count: u64,
    completed_count: u64,
    rate: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyRateOutput {
    week_start: String,
    total_rate: f64,
    weekday_rate: f64,
    weekend_rate: f64,
    daily_rate: f64,
    custom_rate: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsOutput {
    week: WeeklyRateOutput,
    week_range: RateOutput,
    today: RateOutput,
    month: RateOutput,
    all_time: RateOutput,
    today_ymd: String,
    month_start_ymd: String,
    all_start_ymd: String,
    week_end_ymd: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRequest {
    tasks: Vec<TaskInput>,
    completions: Vec<CompletionInput>,
    #[serde(default)]
    plans: Vec<PlanInput>,
    time_entries: Vec<TimeEntryInput>,
    start_ymd: String,
    end_ymd: String,
    now_millis: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTotalsOutput {
    planned_minutes: u64,
    actual_minutes: u64,
    targeted_actual_minutes: u64,
    untargeted_actual_minutes: u64,
    variance_minutes: i64,
    targeted_variance_minutes: Option<i64>,
    execution_ratio: Option<f64>,
    planned_occurrences: u64,
    targeted_planned_occurrences: u64,
    open_ended_occurrences: u64,
    completed_occurrences: u64,
    unplanned_actual_minutes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineReviewOutput {
    routine_id: String,
    totals: ReviewTotalsOutput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewDayOutput {
    date: String,
    totals: ReviewTotalsOutput,
    routines: Vec<RoutineReviewOutput>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewOutput {
    start_date: String,
    end_date: String,
    totals: ReviewTotalsOutput,
    routines: Vec<RoutineReviewOutput>,
    days: Vec<ReviewDayOutput>,
}

pub fn core_review(request: ReviewRequest) -> Result<ReviewOutput, String> {
    let start = parse_date(&request.start_ymd)?;
    let end = parse_date(&request.end_ymd)?;
    let completions = request
        .completions
        .iter()
        .map(completion_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let persisted_plans = request
        .plans
        .iter()
        .map(plan_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let standalone_plan_ids = persisted_plans
        .iter()
        .filter(|plan| plan.routine_id().is_none())
        .map(|plan| plan.id().as_str())
        .collect::<HashSet<_>>();
    let sessions = request
        .time_entries
        .iter()
        .map(|entry| {
            // Desktop timer controls use a standalone Plan id as a task key.
            // Strip that alias when mapping the Session into Review.
            if entry.plan_id.as_deref() == Some(entry.task_id.as_str())
                && standalone_plan_ids.contains(entry.task_id.as_str())
            {
                session_from_input_with_routine(entry, None)
            } else {
                session_from_input(entry)
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    let routines = request
        .tasks
        .iter()
        .map(routine_from_task)
        .collect::<Result<Vec<_>, _>>()?;
    let targets = request
        .tasks
        .iter()
        .zip(routines.iter())
        .map(|(task, routine)| {
            Ok(RoutinePlanTarget {
                routine,
                created_local_date: parse_date(&task.created_local_date)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let review = review_for_range(
        &targets,
        &persisted_plans,
        &completions,
        &sessions,
        start,
        end,
        Timestamp::from_unix_millis(request.now_millis),
    );

    Ok(review_to_output(&review))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineAnalyticsRequest {
    tasks: Vec<TaskInput>,
    completions: Vec<CompletionInput>,
    #[serde(default)]
    plans: Vec<PlanInput>,
    time_entries: Vec<TimeEntryInput>,
    routine_id: String,
    period_kind: String,
    anchor_date_ymd: String,
    #[serde(default)]
    start_ymd: Option<String>,
    #[serde(default)]
    end_ymd: Option<String>,
    today_ymd: String,
    now_millis: i64,
    #[serde(default)]
    include_previous_period: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AverageMetricOutput {
    numerator_minutes: u64,
    denominator_days: u64,
    average_minutes: Option<f64>,
    daily_investment_ratio_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineAveragesOutput {
    execution_day: AverageMetricOutput,
    scheduled_day: AverageMetricOutput,
    calendar_day: AverageMetricOutput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineDayPointOutput {
    date: String,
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
    status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineAnalyticsSummaryOutput {
    total_actual_minutes: u64,
    scheduled_actual_minutes: u64,
    targeted_actual_minutes: u64,
    untargeted_actual_minutes: u64,
    unscheduled_actual_minutes: u64,
    total_planned_minutes: Option<u64>,
    variance_minutes: Option<i64>,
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
    averages: RoutineAveragesOutput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutinePeriodDeltaOutput {
    actual_minutes_delta: i64,
    execution_day_average_delta: Option<f64>,
    scheduled_day_average_delta: Option<f64>,
    calendar_day_average_delta: Option<f64>,
    execution_day_ratio_delta_pct: Option<f64>,
    scheduled_day_ratio_delta_pct: Option<f64>,
    calendar_day_ratio_delta_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineTrendBucketOutput {
    start_date: String,
    end_date: String,
    observed_end_date: Option<String>,
    total_actual_minutes: u64,
    total_planned_minutes: u64,
    scheduled_days: u64,
    executed_days: u64,
    is_partial_period: bool,
    averages: RoutineAveragesOutput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineAnalyticsPeriodOutput {
    start_date: String,
    end_date: String,
    observed_end_date: Option<String>,
    summary: RoutineAnalyticsSummaryOutput,
    points: Vec<RoutineDayPointOutput>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineAnalyticsOutput {
    routine_id: String,
    period_kind: String,
    as_of_date: String,
    first_execution_date: Option<String>,
    current: RoutineAnalyticsPeriodOutput,
    previous: Option<RoutineAnalyticsPeriodOutput>,
    comparison: Option<RoutinePeriodDeltaOutput>,
    weekly_change: Option<RoutinePeriodDeltaOutput>,
    monthly_change: Option<RoutinePeriodDeltaOutput>,
    trend_buckets: Vec<RoutineTrendBucketOutput>,
}

pub fn core_routine_analytics(
    request: RoutineAnalyticsRequest,
) -> Result<RoutineAnalyticsOutput, String> {
    let task = request
        .tasks
        .iter()
        .find(|candidate| candidate.id == request.routine_id)
        .ok_or_else(|| "routine not found".to_owned())?;
    let routine = routine_from_task(task)?;
    let target = RoutinePlanTarget {
        routine: &routine,
        created_local_date: parse_date(&task.created_local_date)?,
    };
    let completions = request
        .completions
        .iter()
        .map(completion_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let persisted_plans = request
        .plans
        .iter()
        .map(plan_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let sessions = map_review_sessions(&request.time_entries, &persisted_plans)?;
    let anchor = parse_date(&request.anchor_date_ymd)?;
    let today = parse_date(&request.today_ymd)?;
    let period_kind = match request.period_kind.as_str() {
        "week" => RoutineAnalyticsPeriodKind::Week,
        "month" => RoutineAnalyticsPeriodKind::Month,
        "lifetime" => RoutineAnalyticsPeriodKind::Lifetime,
        "custom" => RoutineAnalyticsPeriodKind::Custom {
            start: parse_date(
                request
                    .start_ymd
                    .as_deref()
                    .ok_or_else(|| "custom start date is required".to_owned())?,
            )?,
            end: parse_date(
                request
                    .end_ymd
                    .as_deref()
                    .ok_or_else(|| "custom end date is required".to_owned())?,
            )?,
        },
        other => return Err(format!("unknown routine analytics period: {other}")),
    };

    let result = analyze_routine(
        target,
        &persisted_plans,
        &completions,
        &sessions,
        period_kind,
        anchor,
        today,
        Timestamp::from_unix_millis(request.now_millis),
        request.include_previous_period,
    );
    Ok(routine_analytics_to_output(&result))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutinesComparisonRequest {
    tasks: Vec<TaskInput>,
    completions: Vec<CompletionInput>,
    #[serde(default)]
    plans: Vec<PlanInput>,
    time_entries: Vec<TimeEntryInput>,
    start_ymd: String,
    end_ymd: String,
    today_ymd: String,
    now_millis: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineComparisonItemOutput {
    routine_id: String,
    total_actual_minutes: u64,
    scheduled_actual_minutes: u64,
    unscheduled_actual_minutes: u64,
    total_planned_minutes: u64,
    scheduled_days: u64,
    executed_days: u64,
    completed_days: u64,
    observed_calendar_days: u64,
    averages: RoutineAveragesOutput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutinesComparisonOutput {
    start_date: String,
    end_date: String,
    observed_end_date: Option<String>,
    observed_calendar_days: u64,
    is_partial_period: bool,
    includes_current_day: bool,
    items: Vec<RoutineComparisonItemOutput>,
}

pub fn core_routines_comparison(
    request: RoutinesComparisonRequest,
) -> Result<RoutinesComparisonOutput, String> {
    let start = parse_date(&request.start_ymd)?;
    let end = parse_date(&request.end_ymd)?;
    let today = parse_date(&request.today_ymd)?;
    let completions = request
        .completions
        .iter()
        .map(completion_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let persisted_plans = request
        .plans
        .iter()
        .map(plan_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let sessions = map_review_sessions(&request.time_entries, &persisted_plans)?;
    let routines = request
        .tasks
        .iter()
        .map(routine_from_task)
        .collect::<Result<Vec<_>, _>>()?;
    let targets = request
        .tasks
        .iter()
        .zip(routines.iter())
        .map(|(task, routine)| {
            Ok(RoutinePlanTarget {
                routine,
                created_local_date: parse_date(&task.created_local_date)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    let comparison = compare_routines_for_range(
        &targets,
        &persisted_plans,
        &completions,
        &sessions,
        ComparisonRange {
            start,
            end,
            as_of_date: today,
        },
        Timestamp::from_unix_millis(request.now_millis),
    );
    Ok(routines_comparison_to_output(&comparison))
}

fn map_review_sessions(
    time_entries: &[TimeEntryInput],
    persisted_plans: &[Plan],
) -> Result<Vec<Session>, String> {
    let standalone_plan_ids = persisted_plans
        .iter()
        .filter(|plan| plan.routine_id().is_none())
        .map(|plan| plan.id().as_str())
        .collect::<HashSet<_>>();
    time_entries
        .iter()
        .map(|entry| {
            if entry.plan_id.as_deref() == Some(entry.task_id.as_str())
                && standalone_plan_ids.contains(entry.task_id.as_str())
            {
                session_from_input_with_routine(entry, None)
            } else {
                session_from_input(entry)
            }
        })
        .collect()
}

fn average_metric_output(metric: AverageMetric) -> AverageMetricOutput {
    AverageMetricOutput {
        numerator_minutes: metric.numerator_minutes(),
        denominator_days: metric.denominator_days(),
        average_minutes: metric.average_minutes(),
        daily_investment_ratio_pct: metric.daily_investment_ratio_pct(),
    }
}

fn routine_averages_output(averages: RoutineAverages) -> RoutineAveragesOutput {
    RoutineAveragesOutput {
        execution_day: average_metric_output(averages.execution_day()),
        scheduled_day: average_metric_output(averages.scheduled_day()),
        calendar_day: average_metric_output(averages.calendar_day()),
    }
}

fn routine_day_status_str(status: RoutineDayStatus) -> &'static str {
    match status {
        RoutineDayStatus::Future => "future",
        RoutineDayStatus::IncompleteSession => "incompleteSession",
        RoutineDayStatus::Executed => "executed",
        RoutineDayStatus::ZeroDurationRecorded => "zeroDurationRecorded",
        RoutineDayStatus::NoRecord => "noRecord",
        RoutineDayStatus::Skipped => "skipped",
        RoutineDayStatus::UnscheduledExecution => "unscheduledExecution",
        RoutineDayStatus::NotScheduled => "notScheduled",
    }
}

fn routine_day_point_output(point: &RoutineDayPoint) -> RoutineDayPointOutput {
    RoutineDayPointOutput {
        date: point.date().to_string(),
        planned_minutes: point.planned_minutes(),
        has_target_duration: point.has_target_duration(),
        actual_minutes: point.actual_minutes(),
        scheduled_actual_minutes: point.scheduled_actual_minutes(),
        unscheduled_actual_minutes: point.unscheduled_actual_minutes(),
        overtime_minutes: point.overtime_minutes(),
        session_count: point.session_count(),
        has_incomplete_session: point.has_incomplete_session(),
        is_scheduled: point.is_scheduled(),
        is_skipped: point.is_skipped(),
        is_completed: point.is_completed(),
        target_achieved: point.target_achieved(),
        is_future: point.is_future(),
        is_current_day: point.is_current_day(),
        status: routine_day_status_str(point.status()).to_owned(),
    }
}

fn routine_summary_output(summary: RoutineAnalyticsSummary) -> RoutineAnalyticsSummaryOutput {
    let variance_minutes = summary
        .variance_minutes()
        .map(|variance| variance.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64);
    RoutineAnalyticsSummaryOutput {
        total_actual_minutes: summary.total_actual_minutes(),
        scheduled_actual_minutes: summary.scheduled_actual_minutes(),
        targeted_actual_minutes: summary.targeted_actual_minutes(),
        untargeted_actual_minutes: summary.untargeted_actual_minutes(),
        unscheduled_actual_minutes: summary.unscheduled_actual_minutes(),
        total_planned_minutes: summary.total_planned_minutes(),
        variance_minutes,
        time_attainment_ratio: summary.time_attainment_ratio(),
        target_achieved_days: summary.target_achieved_days(),
        targeted_scheduled_days: summary.targeted_scheduled_days(),
        target_attainment_rate_pct: summary.target_attainment_rate_pct(),
        executed_days: summary.executed_days(),
        scheduled_executed_days: summary.scheduled_executed_days(),
        unscheduled_execution_days: summary.unscheduled_execution_days(),
        scheduled_days: summary.scheduled_days(),
        skipped_days: summary.skipped_days(),
        completed_days: summary.completed_days(),
        zero_duration_recorded_days: summary.zero_duration_recorded_days(),
        incomplete_session_days: summary.incomplete_session_days(),
        overtime_days: summary.overtime_days(),
        overtime_minutes: summary.overtime_minutes(),
        overlapping_sessions_detected: summary.overlapping_sessions_detected(),
        observed_calendar_days: summary.observed_calendar_days(),
        is_partial_period: summary.is_partial_period(),
        includes_current_day: summary.includes_current_day(),
        averages: routine_averages_output(summary.averages()),
    }
}

fn routine_period_delta_output(delta: RoutinePeriodDelta) -> RoutinePeriodDeltaOutput {
    let actual = delta
        .actual_minutes_delta()
        .clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64;
    RoutinePeriodDeltaOutput {
        actual_minutes_delta: actual,
        execution_day_average_delta: delta.execution_day_average_delta(),
        scheduled_day_average_delta: delta.scheduled_day_average_delta(),
        calendar_day_average_delta: delta.calendar_day_average_delta(),
        execution_day_ratio_delta_pct: delta.execution_day_ratio_delta_pct(),
        scheduled_day_ratio_delta_pct: delta.scheduled_day_ratio_delta_pct(),
        calendar_day_ratio_delta_pct: delta.calendar_day_ratio_delta_pct(),
    }
}

fn routine_trend_bucket_output(bucket: &RoutineTrendBucket) -> RoutineTrendBucketOutput {
    RoutineTrendBucketOutput {
        start_date: bucket.start_date().to_string(),
        end_date: bucket.end_date().to_string(),
        observed_end_date: bucket.observed_end_date().map(|date| date.to_string()),
        total_actual_minutes: bucket.total_actual_minutes(),
        total_planned_minutes: bucket.total_planned_minutes(),
        scheduled_days: bucket.scheduled_days(),
        executed_days: bucket.executed_days(),
        is_partial_period: bucket.is_partial_period(),
        averages: routine_averages_output(bucket.averages()),
    }
}

fn routine_period_output(period: &RoutineAnalyticsPeriod) -> RoutineAnalyticsPeriodOutput {
    RoutineAnalyticsPeriodOutput {
        start_date: period.start_date().to_string(),
        end_date: period.end_date().to_string(),
        observed_end_date: period.observed_end_date().map(|date| date.to_string()),
        summary: routine_summary_output(period.summary()),
        points: period
            .points()
            .iter()
            .map(routine_day_point_output)
            .collect(),
    }
}

fn routine_analytics_to_output(analytics: &RoutineAnalytics) -> RoutineAnalyticsOutput {
    let period_kind = match analytics.period_kind() {
        RoutineAnalyticsPeriodKind::Week => "week",
        RoutineAnalyticsPeriodKind::Month => "month",
        RoutineAnalyticsPeriodKind::Lifetime => "lifetime",
        RoutineAnalyticsPeriodKind::Custom { .. } => "custom",
    };
    RoutineAnalyticsOutput {
        routine_id: analytics.routine_id().to_string(),
        period_kind: period_kind.to_owned(),
        as_of_date: analytics.as_of_date().to_string(),
        first_execution_date: analytics
            .first_execution_date()
            .map(|date| date.to_string()),
        current: routine_period_output(analytics.current()),
        previous: analytics.previous().map(routine_period_output),
        comparison: analytics.comparison().map(routine_period_delta_output),
        weekly_change: analytics.weekly_change().map(routine_period_delta_output),
        monthly_change: analytics.monthly_change().map(routine_period_delta_output),
        trend_buckets: analytics
            .trend_buckets()
            .iter()
            .map(routine_trend_bucket_output)
            .collect(),
    }
}

fn routine_comparison_item_output(item: &RoutineComparisonItem) -> RoutineComparisonItemOutput {
    RoutineComparisonItemOutput {
        routine_id: item.routine_id().to_string(),
        total_actual_minutes: item.total_actual_minutes(),
        scheduled_actual_minutes: item.scheduled_actual_minutes(),
        unscheduled_actual_minutes: item.unscheduled_actual_minutes(),
        total_planned_minutes: item.total_planned_minutes(),
        scheduled_days: item.scheduled_days(),
        executed_days: item.executed_days(),
        completed_days: item.completed_days(),
        observed_calendar_days: item.observed_calendar_days(),
        averages: routine_averages_output(item.averages()),
    }
}

fn routines_comparison_to_output(comparison: &RoutinesComparison) -> RoutinesComparisonOutput {
    RoutinesComparisonOutput {
        start_date: comparison.start_date().to_string(),
        end_date: comparison.end_date().to_string(),
        observed_end_date: comparison.observed_end_date().map(|date| date.to_string()),
        observed_calendar_days: comparison.observed_calendar_days(),
        is_partial_period: comparison.is_partial_period(),
        includes_current_day: comparison.includes_current_day(),
        items: comparison
            .items()
            .iter()
            .map(routine_comparison_item_output)
            .collect(),
    }
}

pub fn core_statistics(request: StatisticsRequest) -> Result<StatisticsOutput, String> {
    let week_start = parse_date(&request.week_start_ymd)?;
    let today = parse_date(&request.today_ymd)?;
    let month_start = parse_date(&request.month_start_ymd)?;
    let completions = request
        .completions
        .iter()
        .map(completion_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let persisted_plans = request
        .plans
        .iter()
        .map(plan_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let all_start = completions
        .iter()
        .map(Completion::date)
        .min()
        .unwrap_or(today);
    let routines = request
        .tasks
        .iter()
        .map(routine_from_task)
        .collect::<Result<Vec<_>, _>>()?;
    let targets = request
        .tasks
        .iter()
        .zip(routines.iter())
        .map(|(task, routine)| {
            Ok(RoutineStatsTarget {
                routine,
                created_local_date: parse_date(&task.created_local_date)?,
                category: category_from_task(task)?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let target_refs = targets;
    let weekly = completion_stats_for_week_with_plans(
        &target_refs,
        &persisted_plans,
        &completions,
        week_start,
    );
    let week_end = week_start
        .checked_add_days(6)
        .map_err(|error| error.to_string())?;

    Ok(StatisticsOutput {
        week: WeeklyRateOutput {
            week_start: weekly.week_start().to_string(),
            total_rate: weekly.total().rate(),
            weekday_rate: weekly.weekday().rate(),
            weekend_rate: weekly.weekend().rate(),
            daily_rate: weekly.daily().rate(),
            custom_rate: weekly.custom().rate(),
        },
        week_range: rate_output(completion_stats_between_with_plans(
            &target_refs,
            &persisted_plans,
            &completions,
            week_start,
            week_end,
        )),
        today: rate_output(completion_stats_between_with_plans(
            &target_refs,
            &persisted_plans,
            &completions,
            today,
            today,
        )),
        month: rate_output(completion_stats_between_with_plans(
            &target_refs,
            &persisted_plans,
            &completions,
            month_start,
            today,
        )),
        all_time: rate_output(completion_stats_between_with_plans(
            &target_refs,
            &persisted_plans,
            &completions,
            all_start,
            today,
        )),
        today_ymd: today.to_string(),
        month_start_ymd: month_start.to_string(),
        all_start_ymd: all_start.to_string(),
        week_end_ymd: week_end.to_string(),
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeTotalsRequest {
    tasks: Vec<TaskInput>,
    #[serde(default)]
    plans: Vec<PlanInput>,
    time_entries: Vec<TimeEntryInput>,
    date_ymd: String,
    now_millis: i64,
    task_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskTimeOutput {
    task_id: String,
    actual_minutes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeTotalsOutput {
    planned_minutes: u64,
    actual_minutes: u64,
    by_task: Vec<TaskTimeOutput>,
}

pub fn core_time_totals(request: TimeTotalsRequest) -> Result<TimeTotalsOutput, String> {
    let date = parse_date(&request.date_ymd)?;
    let now = Timestamp::from_unix_millis(request.now_millis);
    let sessions = request
        .time_entries
        .iter()
        .map(session_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let routines = request
        .tasks
        .iter()
        .map(routine_from_task)
        .collect::<Result<Vec<_>, _>>()?;
    let persisted_plans = request
        .plans
        .iter()
        .map(plan_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let selected = request
        .task_ids
        .iter()
        .map(String::as_str)
        .collect::<HashSet<_>>();
    let mut plans = Vec::new();
    let mut selected_sessions = Vec::new();
    let mut by_task = Vec::new();

    for (task, routine) in request.tasks.iter().zip(routines.iter()) {
        if selected.contains(task.id.as_str()) {
            let target = RoutinePlanTarget {
                routine,
                created_local_date: parse_date(&task.created_local_date)?,
            };
            plans.extend(frilday_core::resolve_plans(
                &[target],
                &persisted_plans,
                &[],
                date,
                date,
            ));
        }
        let actual_minutes = actual_minutes_for_routine(&sessions, routine.id(), date, now);
        by_task.push(TaskTimeOutput {
            task_id: task.id.clone(),
            actual_minutes,
        });
    }

    let standalone_plans = resolve_standalone_plans(&persisted_plans, date, date);
    let mut standalone_plan_ids = HashSet::new();
    for plan in standalone_plans {
        let task_id = plan.id().to_string();
        if !selected.contains(task_id.as_str()) && plan.source().is_available() {
            continue;
        }
        // Unavailable imports are hidden from Today, but their tracked time
        // still contributes to the day's actual total.
        standalone_plan_ids.insert(plan.id().clone());
        let actual_minutes = sessions
            .iter()
            .filter(|session| session.date() == date && session.plan_id() == Some(plan.id()))
            .map(|session| session.actual_duration_at(now).minutes())
            .fold(0, u64::saturating_add);
        plans.push(plan);
        by_task.push(TaskTimeOutput {
            task_id,
            actual_minutes,
        });
    }

    for session in sessions {
        if session
            .routine_id()
            .is_some_and(|id| selected.contains(id.as_str()))
            || session
                .plan_id()
                .is_some_and(|id| standalone_plan_ids.contains(id))
        {
            selected_sessions.push(session);
        }
    }

    let totals = aggregate_for_date(&plans, &selected_sessions, date, now);
    Ok(TimeTotalsOutput {
        planned_minutes: totals.planned_minutes(),
        actual_minutes: totals.actual_minutes(),
        by_task,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningSessionsRequest {
    time_entries: Vec<TimeEntryInput>,
}

pub fn core_running_task_id(request: RunningSessionsRequest) -> Result<Option<String>, String> {
    let sessions = request
        .time_entries
        .iter()
        .map(session_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(running_routine_id(&sessions).map(ToString::to_string))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartTimerRequest {
    time_entries: Vec<TimeEntryInput>,
    session_id: String,
    task_id: String,
    #[serde(default)]
    plan_id: Option<String>,
    date_ymd: String,
    started_at: String,
    started_at_millis: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerOutput {
    time_entries: Vec<TimeEntryOutput>,
}

pub fn core_start_timer(request: StartTimerRequest) -> Result<TimerOutput, String> {
    let date = parse_date(&request.date_ymd)?;
    let sessions = request
        .time_entries
        .iter()
        .map(session_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let task_id = RoutineId::new(request.task_id.clone()).map_err(|error| error.to_string())?;
    let new_session = Session::start(
        SessionId::new(request.session_id).map_err(|error| error.to_string())?,
        Some(task_id),
        request
            .plan_id
            .map(|id| PlanId::new(id).map_err(|error| error.to_string()))
            .transpose()?,
        date,
        Timestamp::from_unix_millis(request.started_at_millis),
    )
    .map_err(|error| error.to_string())?;
    let next = start_session(
        &sessions,
        new_session,
        Timestamp::from_unix_millis(request.started_at_millis),
    )
    .map_err(|error| error.to_string())?;
    let new_id = next
        .last()
        .map(|session| session.id().to_string())
        .ok_or_else(|| "new session was not created".to_owned())?;
    let mut outputs = sessions_to_outputs(
        &next,
        &request.time_entries,
        &request.started_at,
        request.started_at_millis,
    );
    if let Some(index) = outputs.iter().position(|entry| entry.id == new_id) {
        let new_entry = outputs.remove(index);
        outputs.insert(0, new_entry);
    }
    Ok(TimerOutput {
        time_entries: outputs,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopTimerRequest {
    time_entries: Vec<TimeEntryInput>,
    task_id: String,
    date_ymd: String,
    ended_at: String,
    ended_at_millis: i64,
}

pub fn core_stop_timer(request: StopTimerRequest) -> Result<TimerOutput, String> {
    let date = parse_date(&request.date_ymd)?;
    let routine_id = RoutineId::new(request.task_id).map_err(|error| error.to_string())?;
    let sessions = request
        .time_entries
        .iter()
        .map(session_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let next = stop_session_for_routine(
        &sessions,
        &routine_id,
        date,
        Timestamp::from_unix_millis(request.ended_at_millis),
    )
    .map_err(|error| error.to_string())?;
    Ok(TimerOutput {
        time_entries: sessions_to_outputs(
            &next,
            &request.time_entries,
            &request.ended_at,
            request.ended_at_millis,
        ),
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PauseTimerRequest {
    time_entries: Vec<TimeEntryInput>,
    task_id: String,
    date_ymd: String,
    paused_at: String,
    paused_at_millis: i64,
}

pub fn core_pause_timer(request: PauseTimerRequest) -> Result<TimerOutput, String> {
    let date = parse_date(&request.date_ymd)?;
    let routine_id = RoutineId::new(request.task_id).map_err(|error| error.to_string())?;
    let sessions = request
        .time_entries
        .iter()
        .map(session_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let next = pause_session_for_routine(
        &sessions,
        &routine_id,
        date,
        Timestamp::from_unix_millis(request.paused_at_millis),
    )
    .map_err(|error| error.to_string())?;
    Ok(TimerOutput {
        time_entries: sessions_to_outputs(
            &next,
            &request.time_entries,
            &request.paused_at,
            request.paused_at_millis,
        ),
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeTimerRequest {
    time_entries: Vec<TimeEntryInput>,
    task_id: String,
    date_ymd: String,
    resumed_at: String,
    resumed_at_millis: i64,
}

pub fn core_resume_timer(request: ResumeTimerRequest) -> Result<TimerOutput, String> {
    let date = parse_date(&request.date_ymd)?;
    let routine_id = RoutineId::new(request.task_id).map_err(|error| error.to_string())?;
    let sessions = request
        .time_entries
        .iter()
        .map(session_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let next = resume_session_for_routine(
        &sessions,
        &routine_id,
        date,
        Timestamp::from_unix_millis(request.resumed_at_millis),
    )
    .map_err(|error| error.to_string())?;
    Ok(TimerOutput {
        time_entries: sessions_to_outputs(
            &next,
            &request.time_entries,
            &request.resumed_at,
            request.resumed_at_millis,
        ),
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetReachedRequest {
    tasks: Vec<TaskInput>,
    #[serde(default)]
    plans: Vec<PlanInput>,
    time_entries: Vec<TimeEntryInput>,
    now_millis: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetReachedTaskOutput {
    session_id: String,
    task_id: String,
    title: String,
    actual_minutes: u64,
    planned_minutes: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetReachedOutput {
    tasks: Vec<TargetReachedTaskOutput>,
}

pub fn core_target_reached(request: TargetReachedRequest) -> Result<TargetReachedOutput, String> {
    let sessions = request
        .time_entries
        .iter()
        .map(session_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let routines = request
        .tasks
        .iter()
        .map(routine_from_task)
        .collect::<Result<Vec<_>, _>>()?;
    let plans = request
        .plans
        .iter()
        .map(plan_from_input)
        .collect::<Result<Vec<_>, _>>()?;
    let reached = target_reached_sessions_at_with_plans(
        &sessions,
        &routines,
        &plans,
        Timestamp::from_unix_millis(request.now_millis),
    )
    .map_err(|error| error.to_string())?;

    Ok(TargetReachedOutput {
        tasks: reached
            .iter()
            .map(|target| TargetReachedTaskOutput {
                session_id: target.session_id().to_string(),
                task_id: target.routine_id().to_string(),
                title: target.title().to_owned(),
                actual_minutes: target.actual_minutes(),
                planned_minutes: target.planned_minutes(),
            })
            .collect(),
    })
}

fn routine_from_task(task: &TaskInput) -> Result<Routine, String> {
    let id = RoutineId::new(task.id.clone()).map_err(|error| error.to_string())?;
    let schedule = ScheduleRule::custom(
        task.days_of_week
            .iter()
            .map(|day| weekday_from_input(day))
            .collect::<Result<Vec<_>, _>>()?,
    )
    .map_err(|error| error.to_string())?;
    let duration = task
        .duration_minutes
        .map(|minutes| {
            PlannedDuration::from_minutes(minutes)
                .ok_or_else(|| "planned duration must be positive".to_owned())
        })
        .transpose()?;
    let mut routine = Routine::new(
        id,
        task.title.clone(),
        "",
        duration,
        schedule,
        Timestamp::from_unix_millis(task.created_at_millis),
    )
    .map_err(|error| error.to_string())?;
    routine
        .set_scheduled_minute(task.scheduled_minute)
        .map_err(|error| error.to_string())?;
    routine.set_starts_on(task.start_ymd.as_deref().map(parse_date).transpose()?);
    routine
        .set_completion_limit(task.completion_limit)
        .map_err(|error| error.to_string())?;
    routine
        // `repeatCount` is the explicit lifetime occurrence cap. The old
        // autoArchiveAfter fallback made a completion threshold silently
        // limit future occurrences, so the two routine defaults stay separate.
        .set_occurrence_limit(task.occurrence_limit)
        .map_err(|error| error.to_string())?;
    if !task.is_active {
        routine.archive();
    }
    Ok(routine)
}

/// Check a stored Routine with the same mapping the commands use.
pub fn validate_task_record(record: &TaskRecord) -> Result<(), String> {
    let input = TaskInput {
        id: record.id.clone(),
        title: record.title.clone(),
        days_of_week: record.days_of_week.clone(),
        duration_minutes: record.duration_minutes,
        scheduled_minute: record.scheduled_minute,
        start_ymd: record.start_ymd.clone(),
        completion_limit: record.completion_limit,
        occurrence_limit: record.occurrence_limit,
        is_active: record.is_active,
        created_at_millis: 0,
        created_local_date: String::new(),
        category: record.category.clone(),
    };
    category_from_task(&input)?;
    routine_from_task(&input).map(|_| ())
}

/// Check a stored Plan with the same mapping the commands use.
pub fn validate_plan_record(record: &PlanRecord) -> Result<(), String> {
    plan_from_record(record).map(|_| ())
}

pub(crate) fn plan_from_record(record: &PlanRecord) -> Result<Plan, String> {
    plan_from_input(&PlanInput {
        id: record.id.clone(),
        routine_id: record.routine_id.clone(),
        title: record.title.clone(),
        date: record.date.clone(),
        baseline_duration_minutes: record.baseline_duration_minutes,
        duration_override_minutes: record.duration_override_minutes,
        scheduled_minute: record.scheduled_minute,
        status: record.status.clone(),
        moved_to_ymd: record.moved_to_ymd.clone(),
        source: Some(PlanSourceInput {
            kind: record.source.kind.clone(),
            provider_id: record.source.provider_id.clone(),
            calendar_id: record.source.calendar_id.clone(),
            event_id: record.source.event_id.clone(),
            occurrence_id: record.source.occurrence_id.clone(),
            availability: record.source.availability.clone(),
        }),
    })
}

fn routine_id_from_task(task_id: &str) -> Result<RoutineId, String> {
    RoutineId::new(task_id.to_owned()).map_err(|error| error.to_string())
}

fn completion_from_input(input: &CompletionInput) -> Result<Completion, String> {
    let routine_id = routine_id_from_task(&input.task_id)?;
    let date = parse_date(&input.date)?;
    match input
        .plan_id
        .clone()
        .map(PlanId::new)
        .transpose()
        .map_err(|error| error.to_string())?
    {
        Some(plan_id) => Ok(Completion::for_routine_and_plan(routine_id, plan_id, date)),
        None => Ok(Completion::for_routine(routine_id, date)),
    }
}

fn completion_to_output(completion: &Completion) -> Option<CompletionOutput> {
    completion.routine_id().map(|routine_id| CompletionOutput {
        task_id: routine_id.to_string(),
        plan_id: completion.plan_id().map(ToString::to_string),
        date: completion.date().to_string(),
    })
}

fn default_source_availability() -> String {
    "present".to_owned()
}

fn plan_source_from_input(input: Option<&PlanSourceInput>) -> Result<PlanSource, String> {
    let Some(input) = input else {
        return Ok(PlanSource::Local);
    };

    match input.kind.as_str() {
        "local" => Ok(PlanSource::Local),
        "externalCalendar" => {
            let identity = ExternalPlanIdentity::new(
                input
                    .provider_id
                    .clone()
                    .ok_or_else(|| "external plan source requires a provider id".to_owned())?,
                input
                    .calendar_id
                    .clone()
                    .ok_or_else(|| "external plan source requires a calendar id".to_owned())?,
                input
                    .event_id
                    .clone()
                    .ok_or_else(|| "external plan source requires an event id".to_owned())?,
                input.occurrence_id.clone(),
            )
            .map_err(|error| error.to_string())?;
            match input.availability.as_str() {
                "present" => Ok(PlanSource::external(identity)),
                "unavailable" => Ok(PlanSource::external_unavailable(identity)),
                other => Err(format!("unknown external plan availability: {other}")),
            }
        }
        other => Err(format!("unknown plan source kind: {other}")),
    }
}

fn plan_source_to_output(source: &PlanSource) -> PlanSourceOutput {
    match source {
        PlanSource::Local => PlanSourceOutput {
            kind: "local".to_owned(),
            provider_id: None,
            calendar_id: None,
            event_id: None,
            occurrence_id: None,
            availability: "present".to_owned(),
        },
        PlanSource::ExternalCalendar {
            identity,
            availability,
        } => PlanSourceOutput {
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
    }
}

fn plan_from_input(input: &PlanInput) -> Result<Plan, String> {
    let baseline_duration = input
        .baseline_duration_minutes
        .map(|minutes| {
            PlannedDuration::from_minutes(minutes)
                .ok_or_else(|| "plan baseline duration must be positive".to_owned())
        })
        .transpose()?;
    let duration_override = input
        .duration_override_minutes
        .map(|minutes| {
            PlannedDuration::from_minutes(minutes)
                .ok_or_else(|| "plan duration override must be positive".to_owned())
        })
        .transpose()?;
    let status = match input.status.as_str() {
        "planned" => PlanStatus::Planned,
        "skipped" => PlanStatus::Skipped,
        "moved" => PlanStatus::MovedTo(parse_date(
            input
                .moved_to_ymd
                .as_deref()
                .ok_or_else(|| "moved plan must have a destination date".to_owned())?,
        )?),
        other => return Err(format!("unknown plan status: {other}")),
    };
    Plan::from_persisted_with_source_and_title(
        PlanId::new(input.id.clone()).map_err(|error| error.to_string())?,
        input
            .routine_id
            .clone()
            .map(RoutineId::new)
            .transpose()
            .map_err(|error| error.to_string())?,
        input.title.clone(),
        parse_date(&input.date)?,
        baseline_duration,
        duration_override,
        status,
        plan_source_from_input(input.source.as_ref())?,
    )
    .and_then(|plan| plan.with_scheduled_minute(input.scheduled_minute))
    .map_err(|error| error.to_string())
}

fn plan_to_output(plan: &Plan) -> PlanOutput {
    let (status, moved_to_ymd) = match plan.status() {
        PlanStatus::Planned => ("planned".to_owned(), None),
        PlanStatus::Skipped => ("skipped".to_owned(), None),
        PlanStatus::MovedTo(date) => ("moved".to_owned(), Some(date.to_string())),
    };
    PlanOutput {
        id: plan.id().to_string(),
        routine_id: plan.routine_id().map(ToString::to_string),
        title: plan.title().map(str::to_owned),
        date: plan.date().to_string(),
        baseline_duration_minutes: plan.baseline_duration().map(PlannedDuration::minutes),
        duration_override_minutes: plan.duration_override().map(PlannedDuration::minutes),
        planned_duration_minutes: plan.planned_duration().map(PlannedDuration::minutes),
        scheduled_minute: plan.scheduled_minute(),
        status,
        effective_date: plan.effective_date().to_string(),
        moved_to_ymd,
        executable: plan.is_executable(),
        source: plan_source_to_output(plan.source()),
    }
}

fn session_from_input(input: &TimeEntryInput) -> Result<Session, String> {
    session_from_input_with_routine(input, Some(routine_id_from_task(&input.task_id)?))
}

fn session_from_input_with_routine(
    input: &TimeEntryInput,
    routine_id: Option<RoutineId>,
) -> Result<Session, String> {
    let started_at = Timestamp::from_unix_millis(input.started_at_millis);
    let ended_at = input.ended_at_millis.map(Timestamp::from_unix_millis);
    let paused_at = input.paused_at_millis.map(Timestamp::from_unix_millis);
    let active_started_at = input
        .active_started_at_millis
        .or_else(|| (ended_at.is_none() && paused_at.is_none()).then_some(input.started_at_millis))
        .map(Timestamp::from_unix_millis);
    let accumulated_millis = if input.accumulated_millis == 0 {
        ended_at
            .filter(|ended| *ended >= started_at)
            .map(|ended| started_at.elapsed_millis_until(ended))
            .unwrap_or(0)
    } else {
        input.accumulated_millis
    };
    Session::from_persisted(
        SessionId::new(input.id.clone()).map_err(|error| error.to_string())?,
        routine_id,
        input
            .plan_id
            .clone()
            .map(PlanId::new)
            .transpose()
            .map_err(|error| error.to_string())?,
        parse_date(&input.date)?,
        started_at,
        ended_at,
        accumulated_millis,
        active_started_at,
        paused_at,
    )
    .map_err(|error| error.to_string())
}

fn sessions_to_outputs(
    sessions: &[Session],
    inputs: &[TimeEntryInput],
    now_iso: &str,
    now_millis: i64,
) -> Vec<TimeEntryOutput> {
    let input_by_id: HashMap<&str, &TimeEntryInput> = inputs
        .iter()
        .map(|input| (input.id.as_str(), input))
        .collect();
    sessions
        .iter()
        .filter_map(|session| {
            let input = input_by_id.get(session.id().as_str()).copied();
            let task_id = session.routine_id()?.to_string();
            let started_at = input
                .map(|input| input.started_at.clone())
                .unwrap_or_else(|| now_iso.to_owned());
            let ended_at = session.ended_at().map(|_| {
                if session.accumulated_millis() == 0 {
                    return started_at.clone();
                }
                input
                    .and_then(|input| input.ended_at.clone())
                    .unwrap_or_else(|| now_iso.to_owned())
            });
            let paused_at = session.paused_at().map(|_| {
                input
                    .and_then(|input| input.paused_at.clone())
                    .unwrap_or_else(|| now_iso.to_owned())
            });
            let active_started_at = session.active_started_at().map(|_| {
                input
                    .and_then(|input| input.active_started_at.clone())
                    .unwrap_or_else(|| now_iso.to_owned())
            });
            Some(TimeEntryOutput {
                id: session.id().to_string(),
                task_id,
                plan_id: session.plan_id().map(ToString::to_string),
                date: session.date().to_string(),
                started_at,
                ended_at,
                paused_at,
                active_started_at,
                accumulated_millis: session.accumulated_millis(),
                minutes: session
                    .actual_duration_at(Timestamp::from_unix_millis(now_millis))
                    .minutes(),
            })
        })
        .collect()
}

fn rate_output(totals: frilday_core::CompletionTotals) -> RateOutput {
    RateOutput {
        scheduled_count: totals.scheduled_count(),
        completed_count: totals.completed_count(),
        rate: totals.rate(),
    }
}

fn review_totals_output(totals: ReviewTotals) -> ReviewTotalsOutput {
    let variance = totals.variance_minutes();
    let variance_minutes = variance.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64;
    let targeted_variance_minutes = totals
        .targeted_variance_minutes()
        .map(|v| v.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64);
    ReviewTotalsOutput {
        planned_minutes: totals.planned_minutes(),
        actual_minutes: totals.actual_minutes(),
        targeted_actual_minutes: totals.targeted_actual_minutes(),
        untargeted_actual_minutes: totals.untargeted_actual_minutes(),
        variance_minutes,
        targeted_variance_minutes,
        execution_ratio: totals.execution_ratio(),
        planned_occurrences: totals.planned_occurrences(),
        targeted_planned_occurrences: totals.targeted_planned_occurrences(),
        open_ended_occurrences: totals.open_ended_occurrences(),
        completed_occurrences: totals.completed_occurrences(),
        unplanned_actual_minutes: totals.unplanned_actual_minutes(),
    }
}

fn routine_review_output(review: &frilday_core::RoutineReview) -> RoutineReviewOutput {
    RoutineReviewOutput {
        routine_id: review.routine_id().to_string(),
        totals: review_totals_output(review.totals()),
    }
}

fn review_day_output(day: &ReviewDay) -> ReviewDayOutput {
    ReviewDayOutput {
        date: day.date().to_string(),
        totals: review_totals_output(day.totals()),
        routines: day.routines().iter().map(routine_review_output).collect(),
    }
}

fn review_to_output(review: &ReviewPeriod) -> ReviewOutput {
    ReviewOutput {
        start_date: review.start_date().to_string(),
        end_date: review.end_date().to_string(),
        totals: review_totals_output(review.totals()),
        routines: review
            .routines()
            .iter()
            .map(routine_review_output)
            .collect(),
        days: review.days().iter().map(review_day_output).collect(),
    }
}

fn category_from_task(task: &TaskInput) -> Result<RoutineCategory, String> {
    match task.category.as_str() {
        "weekday" => Ok(RoutineCategory::Weekday),
        "weekend" => Ok(RoutineCategory::Weekend),
        "daily" => Ok(RoutineCategory::Daily),
        "custom" => Ok(RoutineCategory::Custom),
        other => Err(format!("unknown task category: {other}")),
    }
}

fn weekday_from_input(value: &str) -> Result<frilday_core::Weekday, String> {
    match value {
        "Mon" => Ok(frilday_core::Weekday::Mon),
        "Tue" => Ok(frilday_core::Weekday::Tue),
        "Wed" => Ok(frilday_core::Weekday::Wed),
        "Thu" => Ok(frilday_core::Weekday::Thu),
        "Fri" => Ok(frilday_core::Weekday::Fri),
        "Sat" => Ok(frilday_core::Weekday::Sat),
        "Sun" => Ok(frilday_core::Weekday::Sun),
        other => Err(format!("unknown weekday: {other}")),
    }
}

fn parse_date(value: &str) -> Result<LocalDate, String> {
    LocalDate::parse(value).map_err(|error| error.to_string())
}
