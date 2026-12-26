//! Thin Tauri IPC adapters over the shared command contract.

use frilday_contract::commands::{
    self, PauseTimerRequest, ResumeTimerRequest, ReviewOutput, ReviewRequest,
    RoutineAnalyticsOutput, RoutineAnalyticsRequest, RoutinesComparisonOutput,
    RoutinesComparisonRequest, RunningSessionsRequest, ScheduleRequest, ScheduleSlotsOutput,
    StartTimerRequest, StatisticsOutput, StatisticsRequest, StopTimerRequest, TargetReachedOutput,
    TargetReachedRequest, TimeTotalsOutput, TimeTotalsRequest, TimerOutput, ToggleCompletionOutput,
    ToggleCompletionRequest, VirtualPlanRequest,
};
use frilday_contract::{
    records::TimeEntryRecord,
    sessions::{self, ShortenPreviewRequest},
};

#[tauri::command]
pub fn core_visible_schedule(request: ScheduleRequest) -> Result<Vec<ScheduleSlotsOutput>, String> {
    commands::core_visible_schedule(request)
}

#[tauri::command]
pub fn core_virtual_plan_exists(request: VirtualPlanRequest) -> Result<bool, String> {
    commands::core_virtual_plan_exists(request)
}

#[tauri::command]
pub fn core_toggle_completion(
    request: ToggleCompletionRequest,
) -> Result<ToggleCompletionOutput, String> {
    commands::core_toggle_completion(request)
}

#[tauri::command]
pub fn core_review(request: ReviewRequest) -> Result<ReviewOutput, String> {
    commands::core_review(request)
}

#[tauri::command]
pub fn core_routine_analytics(
    request: RoutineAnalyticsRequest,
) -> Result<RoutineAnalyticsOutput, String> {
    commands::core_routine_analytics(request)
}

#[tauri::command]
pub fn core_routines_comparison(
    request: RoutinesComparisonRequest,
) -> Result<RoutinesComparisonOutput, String> {
    commands::core_routines_comparison(request)
}

#[tauri::command]
pub fn core_statistics(request: StatisticsRequest) -> Result<StatisticsOutput, String> {
    commands::core_statistics(request)
}

#[tauri::command]
pub fn core_time_totals(request: TimeTotalsRequest) -> Result<TimeTotalsOutput, String> {
    commands::core_time_totals(request)
}

#[tauri::command]
pub fn core_running_task_id(request: RunningSessionsRequest) -> Result<Option<String>, String> {
    commands::core_running_task_id(request)
}

#[tauri::command]
pub fn core_start_timer(request: StartTimerRequest) -> Result<TimerOutput, String> {
    commands::core_start_timer(request)
}

#[tauri::command]
pub fn core_stop_timer(request: StopTimerRequest) -> Result<TimerOutput, String> {
    commands::core_stop_timer(request)
}

#[tauri::command]
pub fn core_pause_timer(request: PauseTimerRequest) -> Result<TimerOutput, String> {
    commands::core_pause_timer(request)
}

#[tauri::command]
pub fn core_resume_timer(request: ResumeTimerRequest) -> Result<TimerOutput, String> {
    commands::core_resume_timer(request)
}

#[tauri::command]
pub fn core_shorten_session(request: ShortenPreviewRequest) -> Result<TimeEntryRecord, String> {
    sessions::core_shorten_session(request)
}

#[tauri::command]
pub fn core_target_reached(request: TargetReachedRequest) -> Result<TargetReachedOutput, String> {
    commands::core_target_reached(request)
}
