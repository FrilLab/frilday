//! Outlook and Microsoft 365 calendars through Microsoft Graph, read-only.
//!
//! Only the refresh token is stored, in the system credential store. Access
//! tokens live for one operation.

use std::collections::{BTreeMap, HashMap, HashSet};

use reqwest::{Client, StatusCode};
use serde::{de::DeserializeOwned, Deserialize};
use sqlx::SqlitePool;
use tauri::State;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use url::Url;

use crate::{
    credentials::{SecretStore, SystemStore},
    external_calendar::{
        selected_calendars, CalendarRead, CalendarSummary, EventFilter, EventIdentity,
        ExternalEventChange, ExternalImportWindow, ImportOutput, ImportPeriod, ImportRequest,
        ImportedCalendars, Provider, ProviderState, SelectionRequest, SyncState,
    },
    http,
    oauth::{CallbackError, Loopback},
    persistence::load_app_data_from_pool,
    system_open,
};

const PROVIDER: Provider = Provider {
    id: "microsoftCalendar",
    config_key: "integration.microsoftCalendar.config.v1",
};
const SECRETS: SystemStore = SystemStore {
    service: "com.frillab.frilday.microsoft-calendar",
    account: "oauth-token",
};
const CLIENT_ID_ENV: &str = "FRILDAY_MICROSOFT_CLIENT_ID";
const SCOPES: &str = "Calendars.Read offline_access";
const AUTHORITY: &str = "https://login.microsoftonline.com/common/oauth2/v2.0";
const GRAPH: &str = "https://graph.microsoft.com";
const PREFER: &str = "odata.maxpagesize=200, outlook.timezone=\"UTC\"";
const MAX_PAGES: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Error {
    NotConfigured,
    NotConnected,
    ReauthorizationRequired,
    Cancelled,
    AuthorizationFailed,
    Offline,
    Unavailable,
    PermissionDenied,
    /// The request itself was refused, for example an expired position.
    Rejected(StatusCode),
    InvalidResponse,
    Other(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::NotConfigured => {
                "Microsoft Outlook is not configured. Set FRILDAY_MICROSOFT_CLIENT_ID when building FrilDay."
            }
            Self::NotConnected => "Connect a Microsoft account before loading calendars.",
            Self::ReauthorizationRequired => {
                "Microsoft authorization expired or was revoked. Reconnect Microsoft Outlook."
            }
            Self::Cancelled => {
                "Microsoft authorization was cancelled. FrilDay local data is unchanged."
            }
            Self::AuthorizationFailed => {
                "Microsoft authorization could not be completed. Check the account and try again."
            }
            Self::Offline => "Microsoft could not be reached. Check the network and try again.",
            Self::Unavailable => "Microsoft Outlook is temporarily unavailable. Try again later.",
            Self::PermissionDenied => {
                "Microsoft denied access to this calendar. Your organization may need to approve FrilDay."
            }
            Self::Rejected(_) => {
                "Microsoft could not find a selected calendar. Refresh calendars and try again."
            }
            Self::InvalidResponse => "Microsoft Outlook returned an unexpected response.",
            Self::Other(message) => message,
        })
    }
}

impl From<String> for Error {
    fn from(message: String) -> Self {
        Self::Other(message)
    }
}

fn configured_client_id() -> Result<String, Error> {
    std::env::var(CLIENT_ID_ENV)
        .ok()
        .or_else(|| option_env!("FRILDAY_MICROSOFT_CLIENT_ID").map(str::to_owned))
        .filter(|value| !value.trim().is_empty())
        .ok_or(Error::NotConfigured)
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
struct TokenError {
    #[serde(default)]
    error: String,
}

#[derive(Debug, Deserialize)]
struct Page<T> {
    #[serde(default = "Vec::new")]
    value: Vec<T>,
    #[serde(default, rename = "@odata.nextLink")]
    next_link: Option<String>,
    #[serde(default, rename = "@odata.deltaLink")]
    delta_link: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CalendarDto {
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    is_default_calendar: Option<bool>,
    #[serde(default)]
    owner: Option<OwnerDto>,
}

#[derive(Debug, Deserialize)]
struct OwnerDto {
    #[serde(default)]
    name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TimeDto {
    date_time: String,
    #[serde(default)]
    time_zone: Option<String>,
}

impl TimeDto {
    /// Times are requested in UTC, written without an offset.
    fn unix_seconds(&self) -> Option<i64> {
        let zone = self.time_zone.as_deref().unwrap_or("UTC");
        if !matches!(zone, "UTC" | "Etc/UTC" | "tzone://Microsoft/Utc") {
            return None;
        }
        OffsetDateTime::parse(&format!("{}Z", self.date_time), &Rfc3339)
            .ok()
            .map(OffsetDateTime::unix_timestamp)
    }
}

/// An occurrence may carry only its times; the rest is on its series.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EventDto {
    id: String,
    #[serde(default, rename = "type")]
    kind: Option<String>,
    #[serde(default)]
    subject: Option<String>,
    #[serde(default)]
    is_all_day: Option<bool>,
    #[serde(default)]
    is_cancelled: Option<bool>,
    #[serde(default)]
    start: Option<TimeDto>,
    #[serde(default)]
    end: Option<TimeDto>,
    #[serde(default)]
    series_master_id: Option<String>,
    #[serde(default, rename = "@removed")]
    removed: Option<serde::de::IgnoredAny>,
}

impl EventDto {
    fn is_series(&self) -> bool {
        self.kind.as_deref() == Some("seriesMaster")
    }

    fn is_complete(&self) -> bool {
        self.subject.is_some() && self.is_all_day.is_some() && self.is_cancelled.is_some()
    }
}

/// Where Graph and its sign-in service are. Tests point both at a mock.
struct Service {
    client: Client,
    authority: String,
    graph: Url,
    client_id: String,
}

impl Service {
    fn new(client_id: String) -> Result<Self, Error> {
        Ok(Self {
            client: http::client().map_err(|_| Error::Offline)?,
            authority: AUTHORITY.to_owned(),
            graph: Url::parse(GRAPH).map_err(|_| Error::InvalidResponse)?,
            client_id,
        })
    }

    async fn request_token(&self, parameters: &[(&str, &str)]) -> Result<TokenResponse, Error> {
        let response = self
            .client
            .post(format!("{}/token", self.authority))
            .form(
                &[("client_id", self.client_id.as_str()), ("scope", SCOPES)]
                    .iter()
                    .chain(parameters)
                    .collect::<Vec<_>>(),
            )
            .send()
            .await
            .map_err(|_| Error::Offline)?;
        let status = response.status();
        let body = http::read_body(response).await.ok_or(Error::Offline)?;
        if status.is_success() {
            return serde_json::from_slice(&body).map_err(|_| Error::InvalidResponse);
        }
        if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
            return Err(Error::Unavailable);
        }
        // Never show the description: it can name the account.
        let reason =
            serde_json::from_slice::<TokenError>(&body).map_or(String::new(), |it| it.error);
        Err(match reason.as_str() {
            "invalid_grant" | "interaction_required" | "login_required" | "consent_required" => {
                Error::ReauthorizationRequired
            }
            _ => Error::AuthorizationFailed,
        })
    }

    // Validate both the address we send a bearer token to and any cursor we persist.
    fn validate_graph_url(&self, url: &Url) -> Result<(), Error> {
        if !http::is_secure(url)
            || url.origin() != self.graph.origin()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || !url.path().starts_with("/v1.0/")
        {
            return Err(Error::InvalidResponse);
        }
        Ok(())
    }

    fn calendars_url(&self) -> Result<Url, Error> {
        self.graph
            .join("/v1.0/me/calendars?$select=id,name,isDefaultCalendar,owner&$top=100")
            .map_err(|_| Error::InvalidResponse)
    }

    fn view_url(
        &self,
        calendar_id: &str,
        range: (i64, i64),
        incremental: bool,
    ) -> Result<Url, Error> {
        let mut url = self.graph.clone();
        {
            let mut path = url
                .path_segments_mut()
                .map_err(|()| Error::InvalidResponse)?;
            path.clear()
                .extend(["v1.0", "me", "calendars", calendar_id, "calendarView"]);
            if incremental {
                path.push("delta");
            }
        }
        let time = |seconds| {
            OffsetDateTime::from_unix_timestamp(seconds)
                .ok()
                .and_then(|time| time.format(&Rfc3339).ok())
                .ok_or(Error::InvalidResponse)
        };
        url.query_pairs_mut()
            .append_pair("startDateTime", &time(range.0)?)
            .append_pair("endDateTime", &time(range.1)?);
        Ok(url)
    }

    fn event_url(&self, event_id: &str) -> Result<Url, Error> {
        let mut url = self.graph.clone();
        url.path_segments_mut()
            .map_err(|()| Error::InvalidResponse)?
            .clear()
            .extend(["v1.0", "me", "events", event_id]);
        url.query_pairs_mut()
            .append_pair("$select", "id,type,subject,isAllDay,isCancelled");
        Ok(url)
    }
}

/// Access for one operation.
struct Session<'a> {
    service: &'a Service,
    secrets: &'a dyn SecretStore,
    access_token: String,
    refreshed: bool,
}

impl<'a> Session<'a> {
    async fn open(service: &'a Service, secrets: &'a dyn SecretStore) -> Result<Self, Error> {
        let mut session = Self {
            service,
            secrets,
            access_token: String::new(),
            refreshed: false,
        };
        session.refresh().await?;
        Ok(session)
    }

    async fn refresh(&mut self) -> Result<(), Error> {
        let refresh_token = self.secrets.load()?.ok_or(Error::NotConnected)?;
        let result = self
            .service
            .request_token(&[
                ("grant_type", "refresh_token"),
                ("refresh_token", &refresh_token),
            ])
            .await;
        if result.as_ref().err() == Some(&Error::ReauthorizationRequired) {
            self.secrets.delete()?;
        }
        let token = result?;
        // Microsoft replaces the refresh token as it is used.
        if let Some(refresh_token) = token.refresh_token {
            self.secrets.save(&refresh_token)?;
        }
        self.access_token = token.access_token;
        Ok(())
    }

    /// GET from Graph only. Links in responses pass through here too, so the
    /// token cannot be sent to another host.
    async fn get<T: DeserializeOwned>(&mut self, url: &Url) -> Result<T, Error> {
        self.service.validate_graph_url(url)?;
        loop {
            let response = self
                .service
                .client
                .get(url.clone())
                .bearer_auth(&self.access_token)
                .header("Prefer", PREFER)
                .send()
                .await
                .map_err(|_| Error::Offline)?;
            return match response.status() {
                status if status.is_success() => {
                    let body = http::read_body(response)
                        .await
                        .ok_or(Error::InvalidResponse)?;
                    serde_json::from_slice(&body).map_err(|_| Error::InvalidResponse)
                }
                StatusCode::UNAUTHORIZED if !self.refreshed => {
                    self.refreshed = true;
                    self.refresh().await?;
                    continue;
                }
                StatusCode::UNAUTHORIZED => Err(Error::ReauthorizationRequired),
                StatusCode::FORBIDDEN => Err(Error::PermissionDenied),
                status
                    if status.is_client_error() && status != StatusCode::TOO_MANY_REQUESTS
                        || status == StatusCode::NOT_IMPLEMENTED =>
                {
                    Err(Error::Rejected(status))
                }
                _ => Err(Error::Unavailable),
            };
        }
    }

    /// Every page from `url`, and the position for the next incremental read.
    async fn pages<T: DeserializeOwned>(
        &mut self,
        mut url: Url,
    ) -> Result<(Vec<T>, Option<String>), Error> {
        let mut items = Vec::new();
        for _ in 0..MAX_PAGES {
            let page = self.get::<Page<T>>(&url).await?;
            items.extend(page.value);
            match page.next_link {
                Some(next) => url = Url::parse(&next).map_err(|_| Error::InvalidResponse)?,
                None => {
                    if let Some(cursor) = &page.delta_link {
                        let url = Url::parse(cursor).map_err(|_| Error::InvalidResponse)?;
                        self.service.validate_graph_url(&url)?;
                    }
                    return Ok((items, page.delta_link));
                }
            }
        }
        Err(Error::InvalidResponse)
    }

    async fn calendars(&mut self) -> Result<Vec<CalendarSummary>, Error> {
        let (calendars, _) = self
            .pages::<CalendarDto>(self.service.calendars_url()?)
            .await?;
        Ok(calendars
            .into_iter()
            .map(|calendar| CalendarSummary {
                id: calendar.id,
                summary: calendar
                    .name
                    .filter(|name| !name.trim().is_empty())
                    .unwrap_or_else(|| "Untitled calendar".to_owned()),
                description: calendar.owner.and_then(|owner| owner.name),
                primary: calendar.is_default_calendar.unwrap_or(false),
            })
            .collect())
    }

    async fn read_calendar(
        &mut self,
        calendar: &CalendarSummary,
        period: &ImportPeriod,
        position: Option<&SyncState>,
        known_event_ids: &HashSet<&str>,
    ) -> Result<(CalendarRead, Option<SyncState>), Error> {
        if let Some((cursor, window)) = period.resume(position) {
            let url = Url::parse(cursor).map_err(|_| Error::InvalidResponse)?;
            match self.pages::<EventDto>(url).await {
                Ok((events, Some(cursor))) if can_apply(&events, known_event_ids) => {
                    let events = self.with_series(events).await?;
                    return Ok((
                        calendar_read(calendar, events, period, window, false),
                        Some(period.sync_state(cursor, window)),
                    ));
                }
                // An expired position, or a change to a whole series.
                Ok(_) | Err(Error::Rejected(_)) => {}
                Err(error) => return Err(error),
            }
        }
        let window = period.cursor_window;
        let range = period.utc_range(window);
        let url = self.service.view_url(&calendar.id, range, true)?;
        let (events, cursor) = match self.pages::<EventDto>(url).await {
            // Incremental reads are documented for the default calendar only.
            // Without them, read everything each time.
            Err(Error::Rejected(_)) => {
                let url = self.service.view_url(&calendar.id, range, false)?;
                (self.pages::<EventDto>(url).await?.0, None)
            }
            result => result?,
        };
        let events = self.with_series(events).await?;
        Ok((
            calendar_read(calendar, events, period, window, true),
            cursor.map(|cursor| period.sync_state(cursor, window)),
        ))
    }

    /// Fill what occurrences inherit, reading each missing series once.
    async fn with_series(&mut self, mut events: Vec<EventDto>) -> Result<Vec<EventDto>, Error> {
        let mut series = events
            .iter()
            .filter(|event| event.is_series() && event.removed.is_none())
            .map(|event| (event.id.clone(), event.clone()))
            .collect::<HashMap<_, _>>();
        for event in &mut events {
            if event.is_series() || event.removed.is_some() || event.is_complete() {
                continue;
            }
            let Some(series_id) = event.series_master_id.clone() else {
                continue;
            };
            if !series.contains_key(&series_id) {
                let master = self.get(&self.service.event_url(&series_id)?).await?;
                series.insert(series_id.clone(), master);
            }
            let master = &series[&series_id];
            event.subject = event.subject.take().or_else(|| master.subject.clone());
            event.is_all_day = event.is_all_day.or(master.is_all_day);
            event.is_cancelled = event.is_cancelled.or(master.is_cancelled);
        }
        Ok(events)
    }
}

/// A changed series affects occurrences that are not listed, and a removed
/// event that is not a known Plan may have been a series.
fn can_apply(events: &[EventDto], known_event_ids: &HashSet<&str>) -> bool {
    events.iter().all(|event| {
        !event.is_series()
            && (event.removed.is_none() || known_event_ids.contains(event.id.as_str()))
    })
}

fn calendar_read(
    calendar: &CalendarSummary,
    events: Vec<EventDto>,
    period: &ImportPeriod,
    window: ExternalImportWindow,
    complete: bool,
) -> CalendarRead {
    // The same event can appear on several pages; the last one is current.
    let changes = events
        .into_iter()
        .filter(|event| !event.is_series())
        .map(|event| {
            let timed = event
                .start
                .as_ref()
                .and_then(TimeDto::unix_seconds)
                .zip(event.end.as_ref().and_then(TimeDto::unix_seconds))
                .filter(|_| {
                    event.removed.is_none()
                        && event.is_all_day != Some(true)
                        && event.is_cancelled != Some(true)
                })
                .and_then(|(start, end)| {
                    period.timed_event(event.subject.as_deref().unwrap_or_default(), start, end)
                });
            let change = ExternalEventChange::from_event(
                EventIdentity {
                    provider_id: PROVIDER.id.to_owned(),
                    calendar_id: calendar.id.clone(),
                    event_id: event.id.clone(),
                    // Graph gives every occurrence its own id.
                    occurrence_id: None,
                },
                timed,
                &calendar.summary,
                EventFilter::TaggedOrDedicated,
            )
            .within(window);
            (event.id, change)
        })
        .collect::<BTreeMap<_, _>>();
    CalendarRead {
        calendar_id: calendar.id.clone(),
        changes: changes.into_values().collect(),
        window,
        complete,
    }
}

async fn connect(
    pool: &SqlitePool,
    service: &Service,
    secrets: &dyn SecretStore,
    code: &str,
    loopback: &Loopback,
) -> Result<ProviderState, Error> {
    let token = service
        .request_token(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", &loopback.code_verifier),
            ("redirect_uri", &loopback.redirect_uri),
        ])
        .await
        .map_err(|error| match error {
            Error::ReauthorizationRequired => Error::AuthorizationFailed,
            error => error,
        })?;
    let mut session = Session {
        service,
        secrets,
        access_token: token.access_token,
        refreshed: true,
    };
    let calendars = session.calendars().await?;
    secrets.save(&token.refresh_token.ok_or(Error::InvalidResponse)?)?;
    let config = PROVIDER.store_calendars(pool, calendars, |_| {}).await?;
    Ok(ProviderState::new(config, true))
}

async fn refresh(
    pool: &SqlitePool,
    service: &Service,
    secrets: &dyn SecretStore,
) -> Result<ProviderState, Error> {
    let calendars = Session::open(service, secrets).await?.calendars().await?;
    let config = PROVIDER.store_calendars(pool, calendars, |_| {}).await?;
    Ok(ProviderState::new(config, true))
}

async fn import(
    pool: &SqlitePool,
    service: &Service,
    secrets: &dyn SecretStore,
    request: ImportRequest,
) -> Result<ImportOutput, Error> {
    let period = ImportPeriod::try_from(request)?;
    let config = PROVIDER.load(pool).await?;
    let calendars = selected_calendars(&config)?;
    let plans = load_app_data_from_pool(pool).await?.plans;
    let mut session = Session::open(service, secrets).await?;
    let mut reads = Vec::new();
    let mut sync_states = HashMap::new();
    for calendar in calendars {
        let known = plans
            .iter()
            .filter(|plan| {
                plan.source.provider_id.as_deref() == Some(PROVIDER.id)
                    && plan.source.calendar_id.as_deref() == Some(&calendar.id)
            })
            .filter_map(|plan| plan.source.event_id.as_deref())
            .collect();
        let position = config.sync_states.get(&calendar.id);
        let (read, position) = session
            .read_calendar(calendar, &period, position, &known)
            .await?;
        reads.push(read);
        sync_states.extend(position.map(|position| (calendar.id.clone(), position)));
    }
    Ok(PROVIDER
        .store_events(
            pool,
            ImportedCalendars {
                selected_calendar_ids: config.selected_calendar_ids.clone(),
                reads,
                sync_states,
            },
        )
        .await?)
}

async fn current_state(pool: &SqlitePool) -> Result<ProviderState, String> {
    Ok(ProviderState {
        client_configured: configured_client_id().is_ok(),
        ..ProviderState::new(PROVIDER.load(pool).await?, SECRETS.load()?.is_some())
    })
}

async fn report<T>(pool: &SqlitePool, result: Result<T, Error>) -> Result<T, String> {
    if let Err(error) = &result {
        PROVIDER
            .record_failure(
                pool,
                &error.to_string(),
                *error == Error::ReauthorizationRequired,
            )
            .await;
    }
    result.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn microsoft_calendar_get_state(
    database: State<'_, SqlitePool>,
) -> Result<ProviderState, String> {
    current_state(database.inner()).await
}

#[tauri::command]
pub async fn microsoft_calendar_connect(
    database: State<'_, SqlitePool>,
) -> Result<ProviderState, String> {
    let sign_in = async {
        let service = Service::new(configured_client_id()?)?;
        let loopback = Loopback::bind().map_err(|_| Error::AuthorizationFailed)?;
        let url = authorization_url(&service, &loopback)?;
        system_open::browser(url.as_str())
            .map_err(|_| Error::Other("Could not open the browser.".to_owned()))?;
        let (loopback, code) = tokio::task::spawn_blocking(move || {
            let code = loopback.wait("Microsoft Outlook");
            (loopback, code)
        })
        .await
        .map_err(|_| Error::AuthorizationFailed)?;
        let code = code.map_err(|error| match error {
            CallbackError::Cancelled => Error::Cancelled,
            CallbackError::MissingCode | CallbackError::Failed => Error::AuthorizationFailed,
        })?;
        connect(database.inner(), &service, &SECRETS, &code, &loopback).await
    };
    sign_in.await.map_err(|error: Error| error.to_string())
}

fn authorization_url(service: &Service, loopback: &Loopback) -> Result<Url, Error> {
    loopback
        .authorization_url(
            &format!("{}/authorize", service.authority),
            &service.client_id,
            &[
                ("scope", SCOPES),
                ("response_mode", "query"),
                ("prompt", "select_account"),
            ],
        )
        .map_err(|_| Error::InvalidResponse)
}

#[tauri::command]
pub async fn microsoft_calendar_refresh_calendars(
    database: State<'_, SqlitePool>,
) -> Result<ProviderState, String> {
    let result = async {
        let service = Service::new(configured_client_id()?)?;
        refresh(database.inner(), &service, &SECRETS).await
    };
    report(database.inner(), result.await).await
}

#[tauri::command]
pub async fn microsoft_calendar_import(
    database: State<'_, SqlitePool>,
    request: ImportRequest,
) -> Result<ImportOutput, String> {
    let result = async {
        let service = Service::new(configured_client_id()?)?;
        import(database.inner(), &service, &SECRETS, request).await
    };
    report(database.inner(), result.await).await
}

#[tauri::command]
pub async fn microsoft_calendar_set_selection(
    database: State<'_, SqlitePool>,
    request: SelectionRequest,
) -> Result<ProviderState, String> {
    PROVIDER.select(database.inner(), request).await?;
    current_state(database.inner()).await
}

#[tauri::command]
pub async fn microsoft_calendar_disconnect(
    database: State<'_, SqlitePool>,
) -> Result<ProviderState, String> {
    SECRETS.delete()?;
    PROVIDER.disconnect(database.inner()).await?;
    current_state(database.inner()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        credentials::MemoryStore,
        external_calendar::tests::{connected_pool, import_request, plan_lines},
        http::mock::{Reply, Request, Server},
    };
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};

    fn calendar(id: &str, summary: &str) -> CalendarSummary {
        CalendarSummary {
            id: id.to_owned(),
            summary: summary.to_owned(),
            description: None,
            primary: false,
        }
    }

    fn time(value: &str) -> Value {
        json!({ "dateTime": format!("{value}.0000000"), "timeZone": "UTC" })
    }

    fn event(id: &str, subject: &str, start: &str, end: &str) -> Value {
        json!({
            "id": id, "type": "singleInstance", "subject": subject,
            "isAllDay": false, "isCancelled": false,
            "start": time(start), "end": time(end)
        })
    }

    fn occurrence(id: &str, master: &str, start: &str, end: &str) -> Value {
        json!({
            "id": id, "type": "occurrence", "seriesMasterId": master,
            "start": time(start), "end": time(end)
        })
    }

    fn token(access: &str) -> Reply {
        Reply::new(
            200,
            json!({ "access_token": access, "refresh_token": "rotated" }).to_string(),
        )
    }

    type Handler = dyn Fn(&str, &Request) -> Reply + Send + Sync;

    /// Graph and the sign-in service on one mock, and a stored connection.
    struct Fixture {
        server: Server,
        service: Service,
        secrets: MemoryStore,
        pool: SqlitePool,
        handler: Arc<Mutex<Arc<Handler>>>,
    }

    impl Fixture {
        async fn new(calendars: &[CalendarSummary]) -> Self {
            let handler: Arc<Mutex<Arc<Handler>>> =
                Arc::new(Mutex::new(Arc::new(|_, _| Reply::new(500, ""))));
            let current = Arc::clone(&handler);
            let server = Server::start(move |origin, request| {
                if request.target == "/auth/token" {
                    return token("access");
                }
                let handler = Arc::clone(&current.lock().unwrap());
                handler(origin, request)
            });
            Self {
                service: Service {
                    client: http::mock::client(),
                    authority: format!("{}/auth", server.origin),
                    graph: Url::parse(&server.origin).unwrap(),
                    client_id: "client".to_owned(),
                },
                server,
                secrets: MemoryStore::with("refresh"),
                pool: connected_pool(PROVIDER, calendars).await,
                handler,
            }
        }

        /// Reply to Graph requests; the token endpoint always succeeds.
        fn graph(&self, handler: impl Fn(&str, &Request) -> Reply + Send + Sync + 'static) {
            *self.handler.lock().unwrap() = Arc::new(handler);
        }

        async fn import(&self) -> Result<ImportOutput, Error> {
            import(&self.pool, &self.service, &self.secrets, import_request()).await
        }
    }

    /// One page of events ending with a position.
    fn page(origin: &str, events: &[Value]) -> Reply {
        Reply::new(
            200,
            json!({
                "value": events,
                "@odata.deltaLink": format!("{origin}/v1.0/me/calendars/work/calendarView/delta?$deltatoken=t")
            })
            .to_string(),
        )
    }

    fn is_resumed(request: &Request) -> bool {
        request.target.contains("deltatoken")
    }

    fn run(test: impl std::future::Future<Output = ()>) {
        tauri::async_runtime::block_on(test);
    }

    #[test]
    fn sign_in_uses_pkce_without_a_secret_and_only_reads() {
        run(async {
            let fixture = Fixture::new(&[]).await;
            let loopback = Loopback::bind().unwrap();
            let url = authorization_url(&fixture.service, &loopback).unwrap();
            let query = url.query_pairs().into_owned().collect::<HashMap<_, _>>();
            assert_eq!(query["scope"], "Calendars.Read offline_access");
            assert_eq!(query["code_challenge_method"], "S256");
            assert_eq!(query["redirect_uri"], loopback.redirect_uri);
            assert!(!query.contains_key("client_secret"));
            assert!(!url.as_str().contains(&loopback.code_verifier));

            fixture.graph(|_, _| {
                Reply::new(
                    200,
                    json!({ "value": [
                        { "id": "work", "name": "Work", "isDefaultCalendar": true,
                          "owner": { "name": "Me", "address": "me@example.com" } },
                        { "id": "blank", "name": " " }
                    ]})
                    .to_string(),
                )
            });
            let state = connect(
                &fixture.pool,
                &fixture.service,
                &fixture.secrets,
                "code",
                &loopback,
            )
            .await
            .unwrap();
            assert!(state.connected);
            assert_eq!(state.calendars[0].summary, "Work");
            assert!(state.calendars[0].primary);
            assert_eq!(state.calendars[1].summary, "Untitled calendar");
            assert_eq!(fixture.secrets.load().unwrap().as_deref(), Some("rotated"));

            let requests = fixture.server.take_requests();
            assert!(requests[0].body.contains("code_verifier="));
            assert!(!requests[0].body.contains("client_secret"));
            // Neither token reaches the database or the web view.
            let stored = PROVIDER.load(&fixture.pool).await.unwrap();
            let visible = format!("{stored:?}{}", serde_json::to_string(&state).unwrap());
            assert!(!visible.contains("rotated") && !visible.contains("access"));
        });
    }

    #[test]
    fn a_calendar_is_read_across_pages_in_local_time() {
        run(async {
            let fixture = Fixture::new(&[calendar("wo/rk=", "Work")]).await;
            fixture.graph(|origin, request| {
                if request.target.contains("skiptoken") {
                    return page(
                        origin,
                        &[
                            json!({ "id": "all-day", "type": "singleInstance",
                                "subject": "[frilday] Holiday", "isAllDay": true, "isCancelled": false,
                                "start": time("2026-12-25T00:00:00"), "end": time("2026-12-26T00:00:00") }),
                            json!({ "id": "cancelled", "type": "singleInstance",
                                "subject": "[frilday] Off", "isAllDay": false, "isCancelled": true,
                                "start": time("2026-12-25T01:00:00"), "end": time("2026-12-25T02:00:00") }),
                            // The newest version of an event seen on page one.
                            event("a", "[frilday] Rust", "2026-12-24T16:00:00", "2026-12-24T17:30:00"),
                        ],
                    );
                }
                Reply::new(
                    200,
                    json!({
                        "value": [
                            event("a", "[frilday] Old", "2026-12-24T10:00:00", "2026-12-24T11:00:00"),
                            event("b", "Untagged", "2026-12-24T10:00:00", "2026-12-24T11:00:00"),
                        ],
                        "@odata.nextLink": format!("{origin}/v1.0/me/next?$skiptoken=2")
                    })
                    .to_string(),
                )
            });
            assert_eq!(fixture.import().await.unwrap().imported_event_count, 1);
            // 16:00 UTC is 01:00 the next day in Seoul.
            assert_eq!(
                plan_lines(&fixture.pool).await,
                ["2026-12-25 01:00 90 Rust"]
            );

            let requests = fixture.server.take_requests();
            let first = &requests[1];
            assert!(first.target.starts_with(
                "/v1.0/me/calendars/wo%2Frk=/calendarView/delta?startDateTime=2026-11-30T15%3A00%3A00Z"
            ));
            assert_eq!(first.header("authorization"), Some("Bearer access"));
            assert!(first.header("prefer").unwrap().contains("UTC"));
            assert!(requests[1..].iter().all(|request| request.method == "GET"));
        });
    }

    #[test]
    fn occurrences_inherit_from_their_series() {
        run(async {
            let fixture = Fixture::new(&[calendar("work", "FrilDay")]).await;
            fixture.graph(|origin, request| {
                if request.target.starts_with("/v1.0/me/events/far") {
                    return Reply::new(
                        200,
                        json!({ "id": "far", "type": "seriesMaster", "subject": "Far",
                            "isAllDay": false, "isCancelled": false })
                        .to_string(),
                    );
                }
                let mut series = event("s", "Rust", "2026-12-01T10:00:00", "2026-12-01T11:00:00");
                series["type"] = json!("seriesMaster");
                let mut moved = event(
                    "s2",
                    "Rust moved",
                    "2026-12-08T12:00:00",
                    "2026-12-08T13:00:00",
                );
                moved["type"] = json!("exception");
                moved["seriesMasterId"] = json!("s");
                page(
                    origin,
                    &[
                        occurrence("s1", "s", "2026-12-01T10:00:00", "2026-12-01T11:00:00"),
                        series,
                        moved,
                        occurrence("f1", "far", "2026-12-02T10:00:00", "2026-12-02T11:00:00"),
                        occurrence("f2", "far", "2026-12-03T10:00:00", "2026-12-03T11:00:00"),
                    ],
                )
            });
            fixture.import().await.unwrap();
            assert_eq!(
                plan_lines(&fixture.pool).await,
                [
                    "2026-12-01 19:00 60 Rust",
                    "2026-12-02 19:00 60 Far",
                    "2026-12-03 19:00 60 Far",
                    "2026-12-08 21:00 60 Rust moved"
                ]
            );
            let lookups = fixture
                .server
                .take_requests()
                .iter()
                .filter(|request| request.target.contains("/events/"))
                .count();
            assert_eq!(lookups, 1, "each series is read once");
        });
    }

    #[test]
    fn later_syncs_read_only_changes_and_rescan_when_a_series_changed() {
        run(async {
            let fixture = Fixture::new(&[calendar("work", "FrilDay")]).await;
            let a = || event("a", "A", "2026-12-24T10:00:00", "2026-12-24T11:00:00");
            let b = || event("b", "B", "2026-12-24T12:00:00", "2026-12-24T13:00:00");
            fixture.graph(move |origin, _| page(origin, &[a(), b()]));
            fixture.import().await.unwrap();
            fixture.server.take_requests();

            fixture.graph(move |origin, _| {
                page(
                    origin,
                    &[json!({ "id": "a", "@removed": { "reason": "deleted" } })],
                )
            });
            let output = fixture.import().await.unwrap();
            assert_eq!(output.removed_event_count, 1);
            let lines = [
                "2026-12-24 19:00 60 A (unavailable)",
                "2026-12-24 21:00 60 B",
            ];
            assert_eq!(plan_lines(&fixture.pool).await, lines);
            assert_eq!(
                fixture.server.take_requests().len(),
                2,
                "one token, one page"
            );

            for unclear in [
                json!({ "id": "unknown", "@removed": { "reason": "deleted" } }),
                json!({ "id": "s", "type": "seriesMaster" }),
            ] {
                fixture.graph(move |origin, request| {
                    if is_resumed(request) {
                        page(origin, std::slice::from_ref(&unclear))
                    } else {
                        page(origin, &[b()])
                    }
                });
                fixture.import().await.unwrap();
                assert_eq!(plan_lines(&fixture.pool).await, lines);
                let requests = fixture.server.take_requests();
                assert!(is_resumed(&requests[1]) && !is_resumed(&requests[2]));
            }
        });
    }

    #[test]
    fn an_expired_position_or_missing_delta_support_reads_everything() {
        run(async {
            let fixture = Fixture::new(&[calendar("work", "FrilDay")]).await;
            let a = || event("a", "A", "2026-12-24T10:00:00", "2026-12-24T11:00:00");
            fixture.graph(move |origin, _| page(origin, &[a()]));
            fixture.import().await.unwrap();

            fixture.graph(|origin, request| {
                if is_resumed(request) {
                    Reply::new(410, r#"{"error":{"code":"syncStateNotFound"}}"#)
                } else {
                    page(origin, &[])
                }
            });
            assert_eq!(fixture.import().await.unwrap().removed_event_count, 1);

            fixture.graph(move |_, request| {
                if request.target.contains("/delta") {
                    Reply::new(400, "{}")
                } else {
                    Reply::new(200, json!({ "value": [a()] }).to_string())
                }
            });
            fixture.import().await.unwrap();
            assert_eq!(plan_lines(&fixture.pool).await, ["2026-12-24 19:00 60 A"]);
            assert!(PROVIDER
                .load(&fixture.pool)
                .await
                .unwrap()
                .sync_states
                .is_empty());
        });
    }

    #[test]
    fn a_failure_in_any_calendar_keeps_every_plan_and_position() {
        run(async {
            let calendars = [calendar("work", "FrilDay"), calendar("home", "FrilDay")];
            let fixture = Fixture::new(&calendars).await;
            fixture.graph(|origin, request| {
                let id = if request.target.contains("home") {
                    "h"
                } else {
                    "w"
                };
                page(
                    origin,
                    &[event(id, id, "2026-12-24T10:00:00", "2026-12-24T11:00:00")],
                )
            });
            fixture.import().await.unwrap();
            let before = PROVIDER.load(&fixture.pool).await.unwrap();
            let plans = plan_lines(&fixture.pool).await;

            // The second calendar has no position of its own yet.
            sqlx::query("UPDATE settings_kv SET value = json_remove(value, '$.syncStates.home')")
                .execute(&fixture.pool)
                .await
                .unwrap();
            for (status, expected) in [
                (503, Error::Unavailable),
                (429, Error::Unavailable),
                (403, Error::PermissionDenied),
                (404, Error::Rejected(StatusCode::NOT_FOUND)),
            ] {
                fixture.graph(move |origin, request| {
                    if request.target.contains("home") {
                        Reply::new(status, "{}")
                    } else {
                        page(origin, &[json!({ "id": "w", "@removed": {} })])
                    }
                });
                let result = fixture.import().await;
                assert_eq!(result.as_ref().err(), Some(&expected));
                assert!(report(&fixture.pool, result).await.is_err());
                assert_eq!(plan_lines(&fixture.pool).await, plans);
            }
            let after = PROVIDER.load(&fixture.pool).await.unwrap();
            assert_eq!(after.sync_states["work"], before.sync_states["work"]);
            assert_eq!(after.last_sync_at, before.last_sync_at);
            assert!(after.last_sync_error.is_some());
        });
    }

    #[test]
    fn the_access_token_is_never_sent_to_another_host() {
        run(async {
            let other = Server::start(|_, _| Reply::new(200, r#"{"value":[]}"#));
            let fixture = Fixture::new(&[calendar("work", "FrilDay")]).await;
            let link = format!("{}/v1.0/me/next", other.origin);
            fixture.graph(move |_, _| {
                Reply::new(
                    200,
                    json!({ "value": [], "@odata.nextLink": link }).to_string(),
                )
            });
            assert_eq!(fixture.import().await, Err(Error::InvalidResponse));

            let location = format!("{}/v1.0/me", other.origin);
            fixture.graph(move |_, _| Reply {
                headers: vec![("Location", location.clone())],
                ..Reply::new(302, "")
            });
            assert!(fixture.import().await.is_err());
            assert!(other.take_requests().is_empty());
        });
    }

    #[test]
    fn graph_urls_require_https_and_the_expected_origin_and_path() {
        let service = Service::new("client".to_owned()).unwrap();
        let valid =
            Url::parse("https://graph.microsoft.com/v1.0/me/events?$skiptoken=next").unwrap();
        assert_eq!(service.validate_graph_url(&valid), Ok(()));
        for url in [
            "http://graph.microsoft.com/v1.0/me",
            "https://graph.microsoft.com.example.com/v1.0/me",
            "https://graph.microsoft.com:8443/v1.0/me",
            "https://graph.microsoft.com/beta/me",
            "https://user@graph.microsoft.com/v1.0/me",
            "https://graph.microsoft.com/v1.0/me#fragment",
        ] {
            assert_eq!(
                service.validate_graph_url(&Url::parse(url).unwrap()),
                Err(Error::InvalidResponse),
                "{url}"
            );
        }
    }

    #[test]
    fn an_untrusted_delta_link_does_not_replace_the_saved_position() {
        run(async {
            let fixture = Fixture::new(&[calendar("work", "FrilDay")]).await;
            fixture.graph(|origin, _| page(origin, &[]));
            fixture.import().await.unwrap();
            let before = PROVIDER.load(&fixture.pool).await.unwrap();
            assert!(before.sync_states.contains_key("work"));

            fixture.graph(|_, _| {
                Reply::new(
                    200,
                    json!({
                        "value": [],
                        "@odata.deltaLink": "https://example.com/v1.0/me/events"
                    })
                    .to_string(),
                )
            });
            assert_eq!(fixture.import().await, Err(Error::InvalidResponse));
            let after = PROVIDER.load(&fixture.pool).await.unwrap();
            assert_eq!(after.sync_states, before.sync_states);
        });
    }

    #[test]
    fn a_rejected_token_is_refreshed_once_and_a_revoked_one_is_deleted() {
        run(async {
            let fixture = Fixture::new(&[calendar("work", "FrilDay")]).await;
            fixture.graph(|_, _| Reply::new(401, "{}"));
            assert_eq!(fixture.import().await, Err(Error::ReauthorizationRequired));
            let paths = fixture
                .server
                .take_requests()
                .iter()
                .map(|request| request.target.split('?').next().unwrap().to_owned())
                .collect::<Vec<_>>();
            let view = "/v1.0/me/calendars/work/calendarView/delta";
            assert_eq!(paths, ["/auth/token", view, "/auth/token", view]);
            assert!(fixture.secrets.load().unwrap().is_some());

            let revoked = Server::start(|_, _| {
                Reply::new(
                    400,
                    r#"{"error":"invalid_grant","error_description":"me@example.com"}"#,
                )
            });
            let service = Service {
                client: http::mock::client(),
                authority: revoked.origin.clone(),
                ..Service::new("client".to_owned()).unwrap()
            };
            let result = refresh(&fixture.pool, &service, &fixture.secrets).await;
            assert_eq!(result.as_ref().err(), Some(&Error::ReauthorizationRequired));
            let message = report(&fixture.pool, result).await.unwrap_err();
            assert!(!message.contains("example.com"));
            assert_eq!(fixture.secrets.load().unwrap(), None);
            let config = PROVIDER.load(&fixture.pool).await.unwrap();
            assert!(ProviderState::new(config, false).reauthorization_required);
        });
    }
}
