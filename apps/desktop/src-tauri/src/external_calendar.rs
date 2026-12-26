//! SQLite side of calendar imports. The rules live in `frilday-contract`.

use std::collections::{HashMap, HashSet};

use frilday_contract::zone::{
    date_and_minute, start_of_day, LocalTimeZone, ZoneOffsets, DAY_SECONDS,
};
use frilday_core::LocalDate;
use serde::{Deserialize, Serialize};
use sqlx::{SqliteConnection, SqlitePool};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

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

/// Apply a change computed from the stored data in one transaction. The write
/// lock is taken before reading, so an edit or timer action made meanwhile can
/// neither be overwritten nor missed.
pub(crate) async fn store_import<T>(
    pool: &SqlitePool,
    change: impl FnOnce(&AppData) -> Result<(Vec<PlanRecord>, T), String>,
) -> Result<T, String> {
    let (mut transaction, data) = begin_import(pool).await?;
    let (plans, output) = change(&data)?;
    insert_plans(&mut transaction, &plans).await?;
    commit(transaction).await?;
    Ok(output)
}

async fn begin_import(
    pool: &SqlitePool,
) -> Result<(sqlx::Transaction<'static, sqlx::Sqlite>, AppData), String> {
    let mut transaction = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| format!("Failed to begin the calendar import: {error}"))?;
    let data = load_app_data_from_connection(&mut transaction).await?;
    Ok((transaction, data))
}

async fn insert_plans(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    plans: &[PlanRecord],
) -> Result<(), String> {
    for plan in plans {
        insert_plan(transaction, plan).await?;
    }
    Ok(())
}

async fn commit(transaction: sqlx::Transaction<'_, sqlx::Sqlite>) -> Result<(), String> {
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit the calendar import: {error}"))
}

/// Days read past the requested end, so an incremental position stays usable
/// while the requested period moves forward. The time zone sent by the client
/// covers them; see `localTimeZone.ts`.
const CURSOR_SLACK_DAYS: i64 = 30;
/// EventKit silently cuts longer periods short.
const MAX_PERIOD_DAYS: i64 = 4 * 365;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CalendarSummary {
    pub id: String,
    pub summary: String,
    pub description: Option<String>,
    pub primary: bool,
}

/// How far a calendar was read, and for which period and time zone. A position
/// is only valid for the same ones.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncState {
    pub cursor: String,
    pub start_ymd: String,
    pub end_ymd: String,
    pub time_zone: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AuthStatus {
    #[default]
    Disconnected,
    Connected,
    ReauthorizationRequired,
}

/// Non-secret state of one provider. Credentials never belong here.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct ProviderConfig {
    pub selected_calendar_ids: Vec<String>,
    pub calendars: Vec<CalendarSummary>,
    pub auth_status: AuthStatus,
    pub sync_states: HashMap<String, SyncState>,
    pub last_sync_at: Option<String>,
    pub last_sync_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calendar_home_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
}

/// What Settings shows. Built from the configuration, so it cannot carry a
/// credential.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderState {
    pub supported: bool,
    pub client_configured: bool,
    pub connected: bool,
    pub reauthorization_required: bool,
    pub selected_calendar_ids: Vec<String>,
    pub calendars: Vec<CalendarSummary>,
    pub last_sync_at: Option<String>,
    pub last_sync_error: Option<String>,
    /// Permission reported by the operating system, where it owns access.
    pub permission: Option<&'static str>,
    pub server_url: Option<String>,
    pub username: Option<String>,
}

impl ProviderState {
    /// `usable` says whether the credential or permission is still there.
    pub(crate) fn new(config: ProviderConfig, usable: bool) -> Self {
        Self {
            supported: true,
            client_configured: true,
            connected: usable && config.auth_status == AuthStatus::Connected,
            reauthorization_required: config.auth_status == AuthStatus::ReauthorizationRequired
                || (!usable && config.auth_status == AuthStatus::Connected),
            selected_calendar_ids: config.selected_calendar_ids,
            calendars: config.calendars,
            last_sync_at: config.last_sync_at,
            last_sync_error: config.last_sync_error,
            permission: None,
            server_url: config.server_url,
            username: config.username,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionRequest {
    pub selected_calendar_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    pub start_ymd: String,
    pub end_ymd: String,
    pub local_time_zone: LocalTimeZone,
}

/// A validated request.
#[derive(Debug, Clone)]
pub(crate) struct ImportPeriod {
    pub window: ExternalImportWindow,
    /// The window to use when reading with an incremental position.
    pub cursor_window: ExternalImportWindow,
    pub local_time_zone: LocalTimeZone,
    pub local: ZoneOffsets,
}

impl TryFrom<ImportRequest> for ImportPeriod {
    type Error = String;

    fn try_from(request: ImportRequest) -> Result<Self, String> {
        let window = ExternalImportWindow::parse(&request.start_ymd, &request.end_ymd)
            .map_err(|error| error.to_string())?;
        if days_between(window.start, window.end) > MAX_PERIOD_DAYS {
            return Err("Choose a shorter import period".to_owned());
        }
        Ok(Self {
            window,
            cursor_window: cursor_window(window),
            local: request.local_time_zone.offsets()?,
            local_time_zone: request.local_time_zone,
        })
    }
}

impl ImportPeriod {
    pub fn sync_state(&self, cursor: String, window: ExternalImportWindow) -> SyncState {
        SyncState {
            cursor,
            start_ymd: window.start.to_string(),
            end_ymd: window.end.to_string(),
            time_zone: self.local_time_zone.id.clone(),
        }
    }

    /// The stored position, if it still covers this period.
    pub fn resume<'a>(
        &self,
        state: Option<&'a SyncState>,
    ) -> Option<(&'a str, ExternalImportWindow)> {
        let state = state?;
        let stored = ExternalImportWindow::parse(&state.start_ymd, &state.end_ymd).ok()?;
        (state.time_zone.is_some()
            && state.time_zone == self.local_time_zone.id
            && covers(stored, self.window))
        .then_some((state.cursor.as_str(), stored))
    }

    /// UTC seconds from the first to just after the last local day.
    pub fn utc_range(&self, window: ExternalImportWindow) -> (i64, i64) {
        (
            self.local.to_utc(start_of_day(window.start)),
            self.local.to_utc(start_of_day(window.end) + DAY_SECONDS),
        )
    }

    /// An absolute event as local date, minute and exact length.
    pub fn timed_event<'a>(&self, title: &'a str, start: i64, end: i64) -> Option<TimedEvent<'a>> {
        let (start_date, start_minute) = date_and_minute(self.local.to_wall(start))?;
        Some(TimedEvent {
            title,
            start_date,
            start_minute,
            duration_seconds: end.checked_sub(start)?,
        })
    }
}

/// The period to read when the result comes with an incremental position.
pub(crate) fn cursor_window(window: ExternalImportWindow) -> ExternalImportWindow {
    ExternalImportWindow {
        start: window.start,
        end: add_days(window.end, CURSOR_SLACK_DAYS).unwrap_or(window.end),
    }
}

/// Whether a position read for `stored` can answer for `requested`. An
/// incremental reply never mentions unchanged events, so everything in the
/// requested period must have been read before.
pub(crate) fn covers(stored: ExternalImportWindow, requested: ExternalImportWindow) -> bool {
    stored.start <= requested.start
        && stored.end >= requested.end
        && days_between(stored.start, requested.start) <= CURSOR_SLACK_DAYS
}

fn add_days(date: LocalDate, days: i64) -> Option<LocalDate> {
    date_and_minute(start_of_day(date) + days * DAY_SECONDS).map(|(date, _)| date)
}

fn days_between(start: LocalDate, end: LocalDate) -> i64 {
    (start_of_day(end) - start_of_day(start)) / DAY_SECONDS
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutput {
    pub imported_event_count: usize,
    pub removed_event_count: usize,
}

/// Everything read for one import. `sync_states` replaces the stored positions
/// of the calendars that were read.
pub(crate) struct ImportedCalendars {
    pub selected_calendar_ids: Vec<String>,
    pub reads: Vec<CalendarRead>,
    pub sync_states: HashMap<String, SyncState>,
}

/// Stored state of one provider. Each method is one transaction, so Plans and
/// the configuration that explains them cannot disagree.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Provider {
    pub id: &'static str,
    /// `integration.<provider>.config.v1`; see [`forget_sync_positions`].
    pub config_key: &'static str,
}

impl Provider {
    pub async fn load(self, pool: &SqlitePool) -> Result<ProviderConfig, String> {
        let mut connection = pool
            .acquire()
            .await
            .map_err(|error| format!("Failed to load calendar settings: {error}"))?;
        self.load_from(&mut connection).await
    }

    async fn load_from(self, connection: &mut SqliteConnection) -> Result<ProviderConfig, String> {
        sqlx::query_scalar::<_, String>("SELECT value FROM settings_kv WHERE key = ?")
            .bind(self.config_key)
            .fetch_optional(connection)
            .await
            .map_err(|error| format!("Failed to load calendar settings: {error}"))?
            // Unreadable settings only cost a new connection. Plans stay.
            .map_or_else(
                || Ok(ProviderConfig::default()),
                |value| {
                    Ok(
                        serde_json::from_str(&value).unwrap_or_else(|_| ProviderConfig {
                            last_sync_error: Some(
                                "Saved calendar settings could not be read. Connect again."
                                    .to_owned(),
                            ),
                            ..ProviderConfig::default()
                        }),
                    )
                },
            )
    }

    async fn change<T>(
        self,
        pool: &SqlitePool,
        change: impl FnOnce(&AppData, &mut ProviderConfig) -> Result<(Vec<PlanRecord>, T), String>,
    ) -> Result<(ProviderConfig, T), String> {
        let (mut transaction, data) = begin_import(pool).await?;
        let mut config = self.load_from(&mut transaction).await?;
        let (plans, output) = change(&data, &mut config)?;
        insert_plans(&mut transaction, &plans).await?;
        sqlx::query(
            "INSERT INTO settings_kv (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(self.config_key)
        .bind(serde_json::to_string(&config).map_err(|error| error.to_string())?)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("Failed to save calendar settings: {error}"))?;
        commit(transaction).await?;
        Ok((config, output))
    }

    /// Store a fresh calendar list after connecting or refreshing. Selected
    /// calendars that are gone are deselected. `update` sets provider fields.
    pub async fn store_calendars(
        self,
        pool: &SqlitePool,
        calendars: Vec<CalendarSummary>,
        update: impl FnOnce(&mut ProviderConfig),
    ) -> Result<ProviderConfig, String> {
        self.change(pool, |data, config| {
            update(config);
            // A renamed calendar can start or stop matching the convention
            // without any of its events changing.
            config.sync_states.retain(|id, _| {
                let name = |calendars: &[CalendarSummary]| {
                    calendars
                        .iter()
                        .find(|calendar| calendar.id == *id)
                        .map(|calendar| calendar.summary.clone())
                };
                let current = name(&calendars);
                current.is_some() && current == name(&config.calendars)
            });
            config
                .selected_calendar_ids
                .retain(|id| calendars.iter().any(|calendar| calendar.id == *id));
            config.calendars = calendars;
            config.auth_status = AuthStatus::Connected;
            Ok((self.deselected(data, config), ()))
        })
        .await
        .map(|(config, ())| config)
    }

    pub async fn select(
        self,
        pool: &SqlitePool,
        request: SelectionRequest,
    ) -> Result<ProviderConfig, String> {
        self.change(pool, |data, config| {
            let selected = request.selected_calendar_ids;
            let unique = selected.iter().collect::<HashSet<_>>();
            if unique.len() != selected.len()
                || !selected
                    .iter()
                    .all(|id| config.calendars.iter().any(|calendar| calendar.id == *id))
            {
                return Err("Select only calendars from the list".to_owned());
            }
            // Selecting a calendar again must read all of it.
            config.sync_states.retain(|id, _| selected.contains(id));
            config.selected_calendar_ids = selected;
            Ok((self.deselected(data, config), ()))
        })
        .await
        .map(|(config, ())| config)
    }

    /// Forget the connection. Plans stay, unavailable, with their history.
    pub async fn disconnect(self, pool: &SqlitePool) -> Result<ProviderConfig, String> {
        self.change(pool, |data, config| {
            *config = ProviderConfig::default();
            Ok((self.deselected(data, config), ()))
        })
        .await
        .map(|(config, ())| config)
    }

    pub async fn store_events(
        self,
        pool: &SqlitePool,
        imported: ImportedCalendars,
    ) -> Result<ImportOutput, String> {
        self.change(pool, |data, config| {
            if config.selected_calendar_ids != imported.selected_calendar_ids {
                return Err("The calendar selection changed. Sync again.".to_owned());
            }
            let update = reconcile_calendar_reads(data, self.id, &imported.reads)?;
            for id in &imported.selected_calendar_ids {
                config.sync_states.remove(id);
            }
            config.sync_states.extend(imported.sync_states);
            config.last_sync_at = OffsetDateTime::now_utc().format(&Rfc3339).ok();
            config.last_sync_error = None;
            let output = ImportOutput {
                imported_event_count: imported
                    .reads
                    .iter()
                    .flat_map(|read| &read.changes)
                    .filter(|change| !change.is_removal())
                    .count(),
                removed_event_count: update.made_unavailable,
            };
            Ok((update.changed, output))
        })
        .await
        .map(|(_, output)| output)
    }

    /// Keep Plans and positions, and remember why the last sync failed.
    pub async fn record_failure(
        self,
        pool: &SqlitePool,
        error: &str,
        reauthorization_required: bool,
    ) {
        let stored = self
            .change(pool, |_, config| {
                config.last_sync_error = Some(error.to_owned());
                if reauthorization_required {
                    config.auth_status = AuthStatus::ReauthorizationRequired;
                }
                Ok((Vec::new(), ()))
            })
            .await;
        if stored.is_err() {
            log::warn!("The last calendar sync error could not be saved");
        }
    }

    fn deselected(self, data: &AppData, config: &ProviderConfig) -> Vec<PlanRecord> {
        reconcile_calendar_selection(
            &data.plans,
            self.id,
            &config.selected_calendar_ids.iter().cloned().collect(),
        )
    }
}

/// Selected calendars with their names, or an error if there is nothing to
/// read. A calendar missing from the list must be refreshed, not skipped.
pub(crate) fn selected_calendars(config: &ProviderConfig) -> Result<Vec<&CalendarSummary>, String> {
    if config.selected_calendar_ids.is_empty() {
        return Err("Select at least one calendar to import from.".to_owned());
    }
    config
        .selected_calendar_ids
        .iter()
        .map(|id| {
            config
                .calendars
                .iter()
                .find(|calendar| calendar.id == *id)
                .ok_or_else(|| "Refresh calendars and check the selection.".to_owned())
        })
        .collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::persistence::{initialize_schema, load_app_data_from_pool};
    use sqlx::sqlite::SqlitePoolOptions;

    const PROVIDER: Provider = Provider {
        id: "caldav",
        config_key: "integration.caldav.config.v1",
    };

    /// December 2026 in Seoul.
    pub(crate) fn import_request() -> ImportRequest {
        serde_json::from_value(serde_json::json!({
            "startYmd": "2026-12-01", "endYmd": "2026-12-31",
            "localTimeZone": {
                "id": "Asia/Seoul",
                "offsets": [{ "fromUnixSeconds": 0, "offsetMinutes": 540 }]
            }
        }))
        .unwrap()
    }

    /// A database where every given calendar is connected and selected.
    pub(crate) async fn connected_pool(
        provider: Provider,
        calendars: &[CalendarSummary],
    ) -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        initialize_schema(&pool).await.unwrap();
        provider
            .store_calendars(&pool, calendars.to_vec(), |_| {})
            .await
            .unwrap();
        let selected_calendar_ids = calendars.iter().map(|item| item.id.clone()).collect();
        provider
            .select(
                &pool,
                SelectionRequest {
                    selected_calendar_ids,
                },
            )
            .await
            .unwrap();
        pool
    }

    pub(crate) async fn plan_lines(pool: &SqlitePool) -> Vec<String> {
        let mut lines = load_app_data_from_pool(pool)
            .await
            .unwrap()
            .plans
            .iter()
            .map(|plan| {
                let minute = plan.scheduled_minute.unwrap();
                format!(
                    "{} {:02}:{:02} {} {}{}",
                    plan.date,
                    minute / 60,
                    minute % 60,
                    plan.baseline_duration_minutes.unwrap(),
                    plan.title.as_deref().unwrap(),
                    if plan.source.availability == "unavailable" {
                        " (unavailable)"
                    } else {
                        ""
                    }
                )
            })
            .collect::<Vec<_>>();
        lines.sort();
        lines
    }

    fn calendar(id: &str, summary: &str) -> CalendarSummary {
        CalendarSummary {
            id: id.to_owned(),
            summary: summary.to_owned(),
            description: None,
            primary: false,
        }
    }

    fn select(ids: &[&str]) -> SelectionRequest {
        SelectionRequest {
            selected_calendar_ids: ids.iter().map(|id| (*id).to_owned()).collect(),
        }
    }

    fn imported(calendars: &[&str]) -> ImportedCalendars {
        let period = ImportPeriod::try_from(import_request()).unwrap();
        ImportedCalendars {
            selected_calendar_ids: calendars.iter().map(|id| (*id).to_owned()).collect(),
            reads: calendars
                .iter()
                .map(|id| CalendarRead {
                    calendar_id: (*id).to_owned(),
                    changes: vec![ExternalEventChange::from_event(
                        EventIdentity {
                            provider_id: PROVIDER.id.to_owned(),
                            calendar_id: (*id).to_owned(),
                            event_id: "event".to_owned(),
                            occurrence_id: None,
                        },
                        period.timed_event(
                            &format!("[frilday] {id}"),
                            1_798_106_400,
                            1_798_110_000,
                        ),
                        "",
                        EventFilter::TaggedOrDedicated,
                    )],
                    window: period.window,
                    complete: true,
                })
                .collect(),
            sync_states: calendars
                .iter()
                .map(|id| {
                    (
                        (*id).to_owned(),
                        period.sync_state(format!("cursor-{id}"), period.cursor_window),
                    )
                })
                .collect(),
        }
    }

    fn cursors(config: &ProviderConfig) -> Vec<&str> {
        let mut ids = config
            .sync_states
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>();
        ids.sort_unstable();
        ids
    }

    #[test]
    fn selection_refresh_and_disconnect_keep_plans_but_not_positions() {
        tauri::async_runtime::block_on(async {
            let all = [calendar("a", "A"), calendar("b", "B"), calendar("c", "C")];
            let pool = connected_pool(PROVIDER, &all).await;
            let output = PROVIDER
                .store_events(&pool, imported(&["a", "b", "c"]))
                .await
                .unwrap();
            assert_eq!(
                (output.imported_event_count, output.removed_event_count),
                (3, 0)
            );

            let config = PROVIDER.select(&pool, select(&["a", "b"])).await.unwrap();
            assert_eq!(cursors(&config), ["a", "b"]);
            for invalid in [&["a", "a"][..], &["unknown"]] {
                assert!(PROVIDER.select(&pool, select(invalid)).await.is_err());
            }
            assert_eq!(PROVIDER.load(&pool).await.unwrap(), config);

            // "a" was renamed and "b" is gone.
            let config = PROVIDER
                .store_calendars(
                    &pool,
                    vec![calendar("a", "FrilDay"), calendar("c", "C")],
                    |_| {},
                )
                .await
                .unwrap();
            assert_eq!(config.selected_calendar_ids, ["a"]);
            assert!(config.sync_states.is_empty());
            let day = "2026-12-24 19:00 60";
            assert_eq!(
                plan_lines(&pool).await,
                [
                    format!("{day} a"),
                    format!("{day} b (unavailable)"),
                    format!("{day} c (unavailable)")
                ]
            );

            let config = PROVIDER.disconnect(&pool).await.unwrap();
            assert_eq!(config, ProviderConfig::default());
            assert!(plan_lines(&pool)
                .await
                .iter()
                .all(|line| line.ends_with("(unavailable)")));
        });
    }

    #[test]
    fn a_failed_or_outdated_sync_changes_nothing_but_the_error() {
        tauri::async_runtime::block_on(async {
            let pool = connected_pool(PROVIDER, &[calendar("a", "A"), calendar("b", "B")]).await;
            PROVIDER
                .store_events(&pool, imported(&["a", "b"]))
                .await
                .unwrap();
            let plans = plan_lines(&pool).await;
            let before = PROVIDER.load(&pool).await.unwrap();

            PROVIDER.record_failure(&pool, "Offline", false).await;
            let after = PROVIDER.load(&pool).await.unwrap();
            assert_eq!(after.last_sync_error.as_deref(), Some("Offline"));
            assert_eq!(after.sync_states, before.sync_states);
            assert_eq!(after.last_sync_at, before.last_sync_at);
            assert!(ProviderState::new(after, true).connected);

            // The selection changed while the network was busy.
            let late = imported(&["a", "b"]);
            PROVIDER.select(&pool, select(&["a"])).await.unwrap();
            assert!(PROVIDER.store_events(&pool, late).await.is_err());
            assert_ne!(plan_lines(&pool).await, plans);

            // Plans and settings are written together or not at all.
            let stored = plan_lines(&pool).await;
            sqlx::query(
                "CREATE TRIGGER fail_settings BEFORE UPDATE ON settings_kv
                 BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
            )
            .execute(&pool)
            .await
            .unwrap();
            assert!(PROVIDER.disconnect(&pool).await.is_err());
            assert_eq!(plan_lines(&pool).await, stored);

            let expired = ProviderConfig {
                auth_status: AuthStatus::ReauthorizationRequired,
                ..ProviderConfig::default()
            };
            assert!(ProviderState::new(expired, true).reauthorization_required);
        });
    }

    #[test]
    fn a_position_is_reused_only_for_a_period_and_zone_it_covers() {
        let mut request = import_request();
        let period = ImportPeriod::try_from(request.clone()).unwrap();
        assert_eq!(period.cursor_window.end.to_string(), "2027-01-30");
        let stored = period.sync_state("cursor".to_owned(), period.cursor_window);
        assert_eq!(
            period.resume(Some(&stored)),
            Some(("cursor", period.cursor_window))
        );
        assert_eq!(period.resume(None), None);

        let resumes = |request: &ImportRequest| {
            ImportPeriod::try_from(request.clone())
                .unwrap()
                .resume(Some(&stored))
                .is_some()
        };
        request.start_ymd = "2026-12-20".to_owned();
        request.end_ymd = "2027-01-30".to_owned();
        assert!(resumes(&request));
        request.end_ymd = "2027-01-31".to_owned();
        assert!(!resumes(&request), "the end is not covered");
        request = import_request();
        request.start_ymd = "2026-11-30".to_owned();
        assert!(!resumes(&request), "the start is not covered");
        request = import_request();
        request.local_time_zone.id = Some("Europe/Berlin".to_owned());
        assert!(!resumes(&request), "local times differ");

        request.end_ymd = "2031-01-01".to_owned();
        assert!(ImportPeriod::try_from(request).is_err());
    }
}
