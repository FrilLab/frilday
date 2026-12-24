//! SQLite side of calendar imports. The rules live in `frilday-contract`.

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
