//! SQLite side of calendar imports. The rules live in `frilday-contract`.

use sqlx::SqlitePool;

use crate::persistence::{insert_plan, load_app_data_from_connection, AppData, PlanRecord};

pub use frilday_contract::external_calendar::*;

/// Drop incremental positions of every provider after stored Plans were
/// replaced, so the next import rescans instead of assuming earlier events are
/// still present. Connections and selections stay as they are.
///
/// Providers keep their non-secret state under
/// `integration.<provider>.config.v1` with cursors in `syncStates`, so a new
/// provider that follows this convention needs no change here.
pub(crate) async fn forget_sync_positions(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE settings_kv SET value = json_remove(value, '$.syncStates')
         WHERE key GLOB 'integration.*.config.v1' AND json_valid(value)",
    )
    .execute(&mut **transaction)
    .await
    .map(|_| ())
    .map_err(|error| format!("Failed to reset calendar import state: {error}"))
}

/// Reconcile and store imported Plans, and optionally a provider's settings,
/// as one change. The write lock is taken before reading, so an edit or timer
/// action made meanwhile can neither be overwritten nor missed.
pub(crate) async fn store_import<T>(
    pool: &SqlitePool,
    setting: Option<(&str, &str)>,
    change: impl FnOnce(&AppData) -> Result<(Vec<PlanRecord>, T), String>,
) -> Result<T, String> {
    let mut transaction = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| format!("Failed to begin the calendar import: {error}"))?;
    let data = load_app_data_from_connection(&mut transaction).await?;
    let (plans, output) = change(&data)?;
    for plan in &plans {
        insert_plan(&mut transaction, plan).await?;
    }
    if let Some((key, value)) = setting {
        sqlx::query(
            "INSERT INTO settings_kv (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(key)
        .bind(value)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to save calendar settings: {error}"))?;
    }
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit the calendar import: {error}"))?;
    Ok(output)
}
