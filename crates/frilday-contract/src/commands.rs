//! Transport-neutral command logic over the FrilDay domain core.
//!
//! Desktop IPC and the iPhone WASM bridge both call these functions, so a
//! client never owns a second copy of a planning, timer or review rule.

use std::collections::{HashMap, HashSet};

use frilday_core::{
    actual_minutes_for_routine, aggregate_for_date, completed_dates_between,
    completion_count_for_routine, completion_stats_between_with_plans,
    completion_stats_for_week_with_plans, eligible_dates_between, pause_session_for_routine,
    resolve_standalone_plans, resume_session_for_routine, review_for_range, running_routine_id,
    start_session, stop_session_for_routine, target_reached_sessions_at_with_plans,
    toggle_routine_completion_for_plan, Completion, ExternalPlanAvailability, ExternalPlanIdentity,
    LocalDate, Plan, PlanId, PlanSource, PlanStatus, PlannedDuration, ReviewDay, ReviewPeriod,
    ReviewTotals, Routine, RoutineCategory, RoutineId, RoutinePlanTarget, RoutineStatsTarget,
    ScheduleRule, Session, SessionId, Timestamp,
};
use serde::{Deserialize, Serialize};

use crate::records::{PlanRecord, TaskRecord};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskInput {
    id: String,
    title: String,
    days_of_week: Vec<String>,
    duration_minutes: u32,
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
    baseline_duration_minutes: u32,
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
    baseline_duration_minutes: u32,
    duration_override_minutes: Option<u32>,
    planned_duration_minutes: u32,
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
    variance_minutes: i64,
    execution_ratio: Option<f64>,
    planned_occurrences: u64,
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
    let duration = PlannedDuration::from_minutes(task.duration_minutes)
        .ok_or_else(|| "planned duration must be positive".to_owned())?;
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
pub(crate) fn validate_task_record(record: &TaskRecord) -> Result<(), String> {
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
pub(crate) fn validate_plan_record(record: &PlanRecord) -> Result<(), String> {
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
    .map(|_| ())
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
    let baseline_duration = PlannedDuration::from_minutes(input.baseline_duration_minutes)
        .ok_or_else(|| "plan baseline duration must be positive".to_owned())?;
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
        baseline_duration_minutes: plan.baseline_duration().minutes(),
        duration_override_minutes: plan.duration_override().map(PlannedDuration::minutes),
        planned_duration_minutes: plan.planned_duration().minutes(),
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
    ReviewTotalsOutput {
        planned_minutes: totals.planned_minutes(),
        actual_minutes: totals.actual_minutes(),
        variance_minutes,
        execution_ratio: totals.execution_ratio(),
        planned_occurrences: totals.planned_occurrences(),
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
