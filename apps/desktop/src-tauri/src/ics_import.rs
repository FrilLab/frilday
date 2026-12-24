//! Desktop commands for calendar file import. Parsing and reconciliation are
//! shared with the iPhone client.

use frilday_contract::ics::{self, IcsImportPreview, IcsImportRequest};
use sqlx::SqlitePool;
use tauri::State;

use crate::{external_calendar::store_import, persistence::load_app_data_from_pool};

#[tauri::command]
pub async fn ics_preview_import(
    database: State<'_, SqlitePool>,
    request: IcsImportRequest,
) -> Result<IcsImportPreview, String> {
    let data = load_app_data_from_pool(database.inner()).await?;
    ics::preview_import(&data, &request)
}

#[tauri::command]
pub async fn ics_commit_import(
    database: State<'_, SqlitePool>,
    request: IcsImportRequest,
) -> Result<IcsImportPreview, String> {
    store_import(database.inner(), |data| ics::commit_import(data, &request)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::initialize_schema;
    use sqlx::sqlite::SqlitePoolOptions;

    fn request(events: &str) -> IcsImportRequest {
        serde_json::from_value(serde_json::json!({
            "contents": format!(
                "BEGIN:VCALENDAR\r\nX-WR-CALNAME:FrilDay\r\n{events}END:VCALENDAR\r\n"
            ),
            "startYmd": "2026-12-01", "endYmd": "2026-12-31",
            "localTimeZone": { "offsets": [{ "fromUnixSeconds": 0, "offsetMinutes": 540 }] }
        }))
        .unwrap()
    }

    fn event(uid: &str) -> String {
        format!(
            "BEGIN:VEVENT\r\nUID:{uid}\r\nSUMMARY:{uid}\r\nDTSTART:20261224T100000Z\r\n\
             DURATION:PT30M\r\nEND:VEVENT\r\n"
        )
    }

    async fn commit(
        pool: &SqlitePool,
        request: &IcsImportRequest,
    ) -> Result<IcsImportPreview, String> {
        store_import(pool, |data| ics::commit_import(data, request)).await
    }

    #[test]
    fn a_file_is_stored_atomically_and_repeat_safe() {
        tauri::async_runtime::block_on(async {
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect("sqlite::memory:")
                .await
                .unwrap();
            initialize_schema(&pool).await.unwrap();
            let both = request(&(event("a") + &event("b")));
            assert_eq!(commit(&pool, &both).await.unwrap().to_add, 2);
            let stored = load_app_data_from_pool(&pool).await.unwrap();
            assert_eq!(stored.plans[0].scheduled_minute, Some(1_140));
            assert_eq!(commit(&pool, &both).await.unwrap().to_add, 0);
            assert_eq!(load_app_data_from_pool(&pool).await.unwrap(), stored);

            let one = commit(&pool, &request(&event("a"))).await.unwrap();
            assert_eq!(one.to_mark_unavailable, 1);
            assert_eq!(load_app_data_from_pool(&pool).await.unwrap().plans.len(), 2);
        });
    }
}
