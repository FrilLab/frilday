//! Replays the shared day through the desktop commands and SQLite. The iPhone
//! client replays the same file in `crates/frilday-web/tests/parity.rs`.

use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use sqlx::sqlite::SqlitePoolOptions;
use tauri::Manager;

use super::*;
use crate::session_authority::{apply_session_mutation, Mutation, SessionAction};
use frilday_contract::commands;

const DAY: &str =
    include_str!("../../../../../crates/frilday-contract/tests/fixtures/daily-loop-v1.json");

fn arg<T: DeserializeOwned>(args: &Value, name: &str) -> T {
    serde_json::from_value(args[name].clone()).unwrap_or_else(|error| panic!("{name}: {error}"))
}

fn out(value: impl serde::Serialize) -> Value {
    // Through text, like the bridge to the window.
    serde_json::from_str(&serde_json::to_string(&value).unwrap()).unwrap()
}

async fn call(
    app: &tauri::App<tauri::test::MockRuntime>,
    command: &str,
    args: &Value,
) -> Result<Value, String> {
    let pool = app.state::<SqlitePool>();
    let authority = app.state::<SessionAuthorityState>();
    // Commands that also refresh the windows need a real app, so those run the
    // function behind the command.
    match command {
        "save_task" => save_task_in_pool(&pool, &arg(args, "task")).await.map(out),
        "save_plan" => save_plan_in_pool(
            &pool,
            &arg(args, "plan"),
            arg::<Option<PlanReminderRequest>>(args, "reminder").as_ref(),
        )
        .await
        .map(out),
        "set_setting" => {
            let request: SettingRequest = arg(args, "request");
            set_setting_value(&pool, &request.key, &request.value)
                .await
                .map(out)
        }
        "desktop_session_start" => apply_session_mutation(
            &pool,
            &authority,
            Mutation::Start(arg(args, "request")),
            None,
        )
        .await
        .map(out),
        "desktop_session_pause" => apply_session_mutation(
            &pool,
            &authority,
            Mutation::Control(SessionAction::Pause, arg(args, "request")),
            None,
        )
        .await
        .map(out),
        "desktop_session_resume" => apply_session_mutation(
            &pool,
            &authority,
            Mutation::Control(SessionAction::Resume, arg(args, "request")),
            None,
        )
        .await
        .map(out),
        "desktop_session_finish" => apply_session_mutation(
            &pool,
            &authority,
            Mutation::Control(SessionAction::Finish, arg(args, "request")),
            None,
        )
        .await
        .map(out),
        "desktop_session_shorten" => apply_session_mutation(
            &pool,
            &authority,
            Mutation::Shorten(arg(args, "request")),
            None,
        )
        .await
        .map(out),
        "core_shorten_session" => {
            crate::core_commands::core_shorten_session(arg(args, "request")).map(out)
        }
        "delete_plan" => delete_plan(pool, arg(args, "planId")).await.map(out),
        "delete_task" => delete_task(pool, arg(args, "taskId")).await.map(out),
        "set_task_active" => set_task_active(pool, arg(args, "request")).await.map(out),
        "set_completion" => set_completion(pool, arg(args, "request")).await.map(out),
        "save_task_daily_memo" => save_task_daily_memo(pool, arg(args, "memo")).await.map(out),
        "save_reading_item" => save_reading_item(pool, arg(args, "item")).await.map(out),
        "reorder_reading_items" => reorder_reading_items(pool, arg(args, "request"))
            .await
            .map(out),
        "archive_reading_item" => archive_reading_item(pool, arg(args, "request"))
            .await
            .map(out),
        "set_reading_acknowledgement" => set_reading_acknowledgement(pool, arg(args, "request"))
            .await
            .map(out),
        "save_journal_entry" => save_journal_entry(pool, arg(args, "entry")).await.map(out),
        "delete_journal_entry" => delete_journal_entry(pool, arg(args, "request"))
            .await
            .map(out),
        "save_reminder_schedule" => save_reminder_schedule(
            pool,
            arg(args, "schedule"),
            arg(args, "date"),
            arg(args, "currentMinuteOfDay"),
        )
        .await
        .map(out),
        "cancel_reminder_schedule" => cancel_reminder_schedule(pool, arg(args, "request"))
            .await
            .map(out),
        "snooze_reminder_occurrence" => snooze_reminder_occurrence(pool, arg(args, "request"))
            .await
            .map(out),
        "complete_reminder_notification" => complete_reminder_notification(
            pool,
            arg(args, "request"),
            arg(args, "permissionGranted"),
            arg(args, "delayed"),
            arg(args, "nowMillis"),
        )
        .await
        .map(out),
        "reconcile_today_reminders" => reconcile_today_reminders(
            pool,
            arg(args, "date"),
            arg(args, "nowMillis"),
            arg(args, "currentMinuteOfDay"),
        )
        .await
        .map(out),
        "claim_timer_target_notification" => {
            claim_timer_target_notification(pool, arg(args, "sessionId"), arg(args, "nowMillis"))
                .await
                .map(out)
        }
        "get_setting" => get_setting(pool, arg(args, "key")).await.map(out),
        "load_app_data" => load_app_data(pool).await.map(out),
        "core_review" => commands::core_review(arg(args, "request")).map(out),
        "core_visible_schedule" => commands::core_visible_schedule(arg(args, "request")).map(out),
        _ => panic!("{command} is not replayed"),
    }
}

#[test]
fn the_shared_day_ends_in_the_shared_state() {
    let day: Value = serde_json::from_str(DAY).unwrap();
    tauri::async_runtime::block_on(async {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        initialize_schema(&pool).await.unwrap();
        let app = tauri::test::mock_app();
        app.manage(pool);
        app.manage(SessionAuthorityState::default());

        for (index, step) in day["steps"].as_array().unwrap().iter().enumerate() {
            let refused = step["refused"] == json!(true);
            let before = if refused {
                Some(call(&app, "load_app_data", &json!({})).await.unwrap())
            } else {
                None
            };
            let result = call(&app, step["command"].as_str().unwrap(), &step["args"]).await;
            if let Some(before) = before {
                assert_eq!(
                    call(&app, "load_app_data", &json!({})).await.unwrap(),
                    before,
                    "partial write at step {index}"
                );
            }
            assert_eq!(result.is_err(), refused, "step {index}: {step} {result:?}");
            if let Some(expected) = step.get("result") {
                assert_eq!(result.as_ref(), Ok(expected), "step {index}: {step}");
            }
        }

        let data = call(&app, "load_app_data", &json!({})).await.unwrap();
        for (name, expected) in day["data"].as_object().unwrap() {
            assert_eq!(&data[name], expected, "{name}");
        }
        for rule in day["rules"].as_array().unwrap() {
            let request = json!({ "request": rule["request"] });
            let result = call(&app, rule["command"].as_str().unwrap(), &request).await;
            assert_eq!(result.unwrap(), rule["result"], "{}", rule["command"]);
        }
    });
}
