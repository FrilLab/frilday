use std::{
    collections::{HashMap, HashSet},
    time::{SystemTime, UNIX_EPOCH},
};

use frilday_core::LocalDate;
use keyring::Entry;
use reqwest::{Client, Response, StatusCode};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use tauri_plugin_opener::OpenerExt;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use url::Url;

use crate::{
    external_calendar::{
        covers, cursor_window, mark_external_plan_records_unavailable_for_selection,
        reconcile_calendar_reads, store_import, CalendarRead, EventFilter, EventIdentity,
        ExternalEventChange, ExternalImportWindow, TimedEvent,
    },
    oauth::{CallbackError, Loopback},
    persistence::{load_app_data_from_pool, save_plan_records},
};

const GOOGLE_CLIENT_ID_ENV: &str = "FRILDAY_GOOGLE_CLIENT_ID";
const GOOGLE_CALENDAR_READONLY_SCOPES: &str = "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly";
const GOOGLE_AUTH_ENDPOINT: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_CALENDAR_API: &str = "https://www.googleapis.com/calendar/v3/";
const GOOGLE_PROVIDER_ID: &str = "googleCalendar";
const GOOGLE_CALENDAR_CONFIG_KEY: &str = "integration.googleCalendar.config.v1";
const KEYRING_SERVICE: &str = "com.frillab.frilday.google-calendar";
const KEYRING_ACCOUNT: &str = "oauth-token";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarSummary {
    pub id: String,
    pub summary: String,
    pub description: Option<String>,
    pub primary: bool,
    pub access_role: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarViewState {
    pub client_configured: bool,
    pub connected: bool,
    pub reauthorization_required: bool,
    pub selected_calendar_ids: Vec<String>,
    pub calendars: Vec<GoogleCalendarSummary>,
    pub last_sync_at: Option<String>,
    pub last_sync_error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarSelectionRequest {
    pub selected_calendar_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarImportRequest {
    pub start_ymd: String,
    pub end_ymd: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarImportOutput {
    pub imported_event_count: usize,
    pub skipped_event_count: usize,
    pub plan_count: usize,
    pub start_ymd: String,
    pub end_ymd: String,
    pub incremental_calendar_count: usize,
    pub full_rescan_calendar_count: usize,
    pub removed_event_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
struct GoogleCalendarSyncState {
    #[serde(default)]
    next_sync_token: Option<String>,
    /// The period whose events were stored when the token was issued. Absent in
    /// states saved by older versions, which are then read again in full.
    #[serde(default)]
    start_ymd: Option<String>,
    #[serde(default)]
    end_ymd: Option<String>,
}

impl GoogleCalendarSyncState {
    fn new(next_sync_token: String, window: ExternalImportWindow) -> Self {
        Self {
            next_sync_token: Some(next_sync_token),
            start_ymd: Some(window.start.to_string()),
            end_ymd: Some(window.end.to_string()),
        }
    }

    /// The token, if it can answer for the requested period.
    fn resume(&self, requested: ExternalImportWindow) -> Option<(&str, ExternalImportWindow)> {
        let stored =
            ExternalImportWindow::parse(self.start_ymd.as_deref()?, self.end_ymd.as_deref()?)
                .ok()?;
        covers(stored, requested).then_some((self.next_sync_token.as_deref()?, stored))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct GoogleCalendarConfig {
    #[serde(default)]
    selected_calendar_ids: Vec<String>,
    #[serde(default = "default_import_mode")]
    import_mode: String,
    #[serde(default)]
    calendars: Vec<GoogleCalendarSummary>,
    #[serde(default = "default_auth_status")]
    auth_status: String,
    #[serde(default)]
    sync_states: HashMap<String, GoogleCalendarSyncState>,
    #[serde(default)]
    last_sync_at: Option<String>,
    #[serde(default)]
    last_sync_error: Option<String>,
}

impl Default for GoogleCalendarConfig {
    fn default() -> Self {
        Self {
            selected_calendar_ids: Vec::new(),
            import_mode: default_import_mode(),
            calendars: Vec::new(),
            auth_status: default_auth_status(),
            sync_states: HashMap::new(),
            last_sync_at: None,
            last_sync_error: None,
        }
    }
}

fn default_import_mode() -> String {
    "selectedCalendars".to_owned()
}

fn default_auth_status() -> String {
    "disconnected".to_owned()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredGoogleToken {
    access_token: String,
    refresh_token: Option<String>,
    expires_at_unix_seconds: i64,
    token_type: String,
}

impl StoredGoogleToken {
    fn is_expired(&self) -> bool {
        unix_now() + 60 >= self.expires_at_unix_seconds
    }
}

#[derive(Debug, Deserialize)]
struct GoogleTokenResponse {
    access_token: String,
    expires_in: u64,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default = "default_token_type")]
    token_type: String,
}

fn default_token_type() -> String {
    "Bearer".to_owned()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleCalendarListResponse {
    #[serde(default)]
    items: Vec<GoogleCalendarDto>,
    #[serde(default)]
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleCalendarEventDateTime {
    #[serde(default)]
    date: Option<String>,
    #[serde(default)]
    date_time: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleCalendarEventDto {
    id: String,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    summary: Option<String>,
    #[serde(default)]
    start: Option<GoogleCalendarEventDateTime>,
    #[serde(default)]
    end: Option<GoogleCalendarEventDateTime>,
    #[serde(default)]
    recurring_event_id: Option<String>,
    #[serde(default)]
    original_start_time: Option<GoogleCalendarEventDateTime>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleCalendarEventsResponse {
    #[serde(default)]
    items: Vec<GoogleCalendarEventDto>,
    #[serde(default)]
    next_page_token: Option<String>,
    #[serde(default)]
    next_sync_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleCalendarDto {
    id: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    primary: bool,
    #[serde(default)]
    access_role: Option<String>,
}

impl From<GoogleCalendarDto> for GoogleCalendarSummary {
    fn from(calendar: GoogleCalendarDto) -> Self {
        Self {
            id: calendar.id,
            summary: if calendar.summary.trim().is_empty() {
                "Untitled calendar".to_owned()
            } else {
                calendar.summary
            },
            description: calendar.description,
            primary: calendar.primary,
            access_role: calendar.access_role,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum GoogleCalendarError {
    NotConfigured,
    SecureStorage,
    NotConnected,
    ReauthorizationRequired,
    AuthorizationCancelled,
    AuthorizationFailed,
    NetworkUnavailable,
    PermissionDenied,
    ProviderUnavailable,
    InvalidProviderResponse,
    SyncTokenExpired,
    InvalidSelection,
    SelectionChanged,
    CallbackFailed,
    Database(String),
    Browser(String),
}

impl std::fmt::Display for GoogleCalendarError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::NotConfigured => {
                "Google Calendar is not configured. Set FRILDAY_GOOGLE_CLIENT_ID when building FrilDay."
            }
            Self::SecureStorage => {
                "The operating system secure credential store is unavailable."
            }
            Self::NotConnected => "Connect a Google account before loading calendars.",
            Self::ReauthorizationRequired => {
                "Google authorization expired or was revoked. Reconnect Google Calendar."
            }
            Self::AuthorizationCancelled => {
                "Google authorization was cancelled. FrilDay local data is unchanged."
            }
            Self::AuthorizationFailed => {
                "Google authorization could not be completed. Check the account and try again."
            }
            Self::NetworkUnavailable => {
                "Google Calendar could not be reached. Check the network and try again."
            }
            Self::PermissionDenied => {
                "Google Calendar permission was denied. Reconnect and allow read-only access."
            }
            Self::ProviderUnavailable => {
                "Google Calendar is temporarily unavailable. Try again later."
            }
            Self::InvalidProviderResponse => {
                "Google Calendar returned an unexpected response. Try reconnecting."
            }
            Self::SyncTokenExpired => "Google Calendar sync state expired. FrilDay will rescan it.",
            Self::InvalidSelection => {
                "Select only calendars that are available for Google Calendar import."
            }
            Self::SelectionChanged => "The calendar selection changed. Sync again.",
            Self::CallbackFailed => {
                "FrilDay could not receive the Google authorization callback. Try again."
            }
            Self::Database(error) => return write!(formatter, "{error}"),
            Self::Browser(error) => return write!(formatter, "Could not open the browser: {error}"),
        })
    }
}

impl std::error::Error for GoogleCalendarError {}

#[derive(Debug)]
struct PreparedAuthorization {
    loopback: Loopback,
    authorization_url: Url,
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn configured_client_id() -> Option<String> {
    std::env::var(GOOGLE_CLIENT_ID_ENV)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| option_env!("FRILDAY_GOOGLE_CLIENT_ID").map(str::to_owned))
}

fn prepare_authorization(client_id: &str) -> Result<PreparedAuthorization, GoogleCalendarError> {
    let loopback = Loopback::bind().map_err(|_| GoogleCalendarError::CallbackFailed)?;
    let authorization_url = loopback
        .authorization_url(
            GOOGLE_AUTH_ENDPOINT,
            client_id,
            &[
                ("scope", GOOGLE_CALENDAR_READONLY_SCOPES),
                ("access_type", "offline"),
                ("prompt", "consent"),
            ],
        )
        .map_err(|_| GoogleCalendarError::InvalidProviderResponse)?;
    Ok(PreparedAuthorization {
        loopback,
        authorization_url,
    })
}

fn secure_token_entry() -> Result<Entry, GoogleCalendarError> {
    Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).map_err(|_| GoogleCalendarError::SecureStorage)
}

fn load_stored_token() -> Result<Option<StoredGoogleToken>, GoogleCalendarError> {
    let entry = secure_token_entry()?;
    match entry.get_password() {
        Ok(value) => serde_json::from_str(&value)
            .map(Some)
            .map_err(|_| GoogleCalendarError::SecureStorage),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(GoogleCalendarError::SecureStorage),
    }
}

fn store_token(token: &StoredGoogleToken) -> Result<(), GoogleCalendarError> {
    let entry = secure_token_entry()?;
    let value = serde_json::to_string(token).map_err(|_| GoogleCalendarError::SecureStorage)?;
    entry
        .set_password(&value)
        .map_err(|_| GoogleCalendarError::SecureStorage)
}

fn delete_stored_token() -> Result<(), GoogleCalendarError> {
    let entry = secure_token_entry()?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(GoogleCalendarError::SecureStorage),
    }
}

async fn load_config(pool: &SqlitePool) -> Result<GoogleCalendarConfig, GoogleCalendarError> {
    let row: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings_kv WHERE key = ? LIMIT 1")
            .bind(GOOGLE_CALENDAR_CONFIG_KEY)
            .fetch_optional(pool)
            .await
            .map_err(|error| {
                GoogleCalendarError::Database(format!("Failed to load calendar settings: {error}"))
            })?;

    match row {
        Some(value) => serde_json::from_str(&value).map_err(|_| {
            GoogleCalendarError::Database("Saved Google Calendar settings are invalid.".to_owned())
        }),
        None => Ok(GoogleCalendarConfig::default()),
    }
}

async fn save_config(
    pool: &SqlitePool,
    config: &GoogleCalendarConfig,
) -> Result<(), GoogleCalendarError> {
    let value = serde_json::to_string(config).map_err(|_| {
        GoogleCalendarError::Database("Failed to encode calendar settings.".to_owned())
    })?;
    sqlx::query(
        "INSERT INTO settings_kv (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(GOOGLE_CALENDAR_CONFIG_KEY)
    .bind(value)
    .execute(pool)
    .await
    .map(|_| ())
    .map_err(|error| {
        GoogleCalendarError::Database(format!("Failed to save calendar settings: {error}"))
    })
}

fn view_state(
    config: GoogleCalendarConfig,
    token: Option<&StoredGoogleToken>,
) -> GoogleCalendarViewState {
    let connected = token.is_some() && config.auth_status != "reauthorizationRequired";
    GoogleCalendarViewState {
        client_configured: configured_client_id().is_some(),
        connected,
        reauthorization_required: config.auth_status == "reauthorizationRequired"
            || (token.is_none() && config.auth_status == "connected"),
        selected_calendar_ids: config.selected_calendar_ids,
        calendars: config.calendars,
        last_sync_at: config.last_sync_at,
        last_sync_error: config.last_sync_error,
    }
}

async fn mark_reauthorization_required(pool: &SqlitePool) -> Result<(), GoogleCalendarError> {
    let mut config = load_config(pool).await?;
    config.auth_status = "reauthorizationRequired".to_owned();
    save_config(pool, &config).await
}

async fn exchange_authorization_code(
    client: &Client,
    client_id: &str,
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
) -> Result<StoredGoogleToken, GoogleCalendarError> {
    let response = client
        .post(GOOGLE_TOKEN_ENDPOINT)
        .form(&[
            ("client_id", client_id),
            ("code", code),
            ("code_verifier", code_verifier),
            ("grant_type", "authorization_code"),
            ("redirect_uri", redirect_uri),
        ])
        .send()
        .await
        .map_err(|_| GoogleCalendarError::NetworkUnavailable)?;

    if response.status() == StatusCode::BAD_REQUEST {
        return Err(GoogleCalendarError::AuthorizationFailed);
    }
    if !response.status().is_success() {
        return Err(provider_error(&response));
    }

    let token = response
        .json::<GoogleTokenResponse>()
        .await
        .map_err(|_| GoogleCalendarError::InvalidProviderResponse)?;
    Ok(StoredGoogleToken {
        access_token: token.access_token,
        refresh_token: token.refresh_token,
        expires_at_unix_seconds: unix_now() + i64::try_from(token.expires_in).unwrap_or(i64::MAX),
        token_type: token.token_type,
    })
}

async fn refresh_access_token(
    client: &Client,
    client_id: &str,
    token: &StoredGoogleToken,
) -> Result<StoredGoogleToken, GoogleCalendarError> {
    let refresh_token = token
        .refresh_token
        .as_deref()
        .ok_or(GoogleCalendarError::ReauthorizationRequired)?;
    let response = client
        .post(GOOGLE_TOKEN_ENDPOINT)
        .form(&[
            ("client_id", client_id),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await
        .map_err(|_| GoogleCalendarError::NetworkUnavailable)?;

    if response.status() == StatusCode::BAD_REQUEST || response.status() == StatusCode::UNAUTHORIZED
    {
        return Err(GoogleCalendarError::ReauthorizationRequired);
    }
    if !response.status().is_success() {
        return Err(provider_error(&response));
    }

    let refreshed = response
        .json::<GoogleTokenResponse>()
        .await
        .map_err(|_| GoogleCalendarError::InvalidProviderResponse)?;
    Ok(StoredGoogleToken {
        access_token: refreshed.access_token,
        refresh_token: refreshed
            .refresh_token
            .or_else(|| token.refresh_token.clone()),
        expires_at_unix_seconds: unix_now()
            + i64::try_from(refreshed.expires_in).unwrap_or(i64::MAX),
        token_type: refreshed.token_type,
    })
}

async fn access_token_for_api(client: &Client) -> Result<String, GoogleCalendarError> {
    let token = load_stored_token()?.ok_or(GoogleCalendarError::NotConnected)?;
    if !token.is_expired() {
        return Ok(token.access_token);
    }

    let client_id = configured_client_id().ok_or(GoogleCalendarError::NotConfigured)?;
    let refreshed = match refresh_access_token(client, &client_id, &token).await {
        Ok(value) => value,
        Err(GoogleCalendarError::ReauthorizationRequired) => {
            let _ = delete_stored_token();
            return Err(GoogleCalendarError::ReauthorizationRequired);
        }
        Err(error) => return Err(error),
    };
    let access_token = refreshed.access_token.clone();
    store_token(&refreshed)?;
    Ok(access_token)
}

fn provider_error(response: &Response) -> GoogleCalendarError {
    match response.status() {
        StatusCode::FORBIDDEN => GoogleCalendarError::PermissionDenied,
        status if status.is_server_error() => GoogleCalendarError::ProviderUnavailable,
        _ => GoogleCalendarError::InvalidProviderResponse,
    }
}

/// Google Calendar with one access token. Tests replace the address.
struct GoogleApi {
    client: Client,
    base: Url,
    access_token: String,
}

impl GoogleApi {
    fn new(client: Client, access_token: String) -> Result<Self, GoogleCalendarError> {
        Ok(Self {
            client,
            base: Url::parse(GOOGLE_CALENDAR_API)
                .map_err(|_| GoogleCalendarError::InvalidProviderResponse)?,
            access_token,
        })
    }

    fn endpoint(&self, path: &[&str]) -> Result<Url, GoogleCalendarError> {
        let mut endpoint = self.base.clone();
        endpoint
            .path_segments_mut()
            .map_err(|_| GoogleCalendarError::InvalidProviderResponse)?
            .pop_if_empty()
            .extend(path);
        Ok(endpoint)
    }
}

async fn list_calendars(
    api: &GoogleApi,
) -> Result<Vec<GoogleCalendarSummary>, GoogleCalendarError> {
    let endpoint = api.endpoint(&["users", "me", "calendarList"])?;
    let mut calendars = Vec::new();
    let mut page_token: Option<String> = None;

    for _ in 0..20 {
        let mut request = api
            .client
            .get(endpoint.clone())
            .bearer_auth(&api.access_token)
            .query(&[("minAccessRole", "reader"), ("showDeleted", "false")]);
        if let Some(token) = page_token.as_deref() {
            request = request.query(&[("pageToken", token)]);
        }

        let response = request
            .send()
            .await
            .map_err(|_| GoogleCalendarError::NetworkUnavailable)?;
        if response.status() == StatusCode::UNAUTHORIZED {
            return Err(GoogleCalendarError::ReauthorizationRequired);
        }
        if !response.status().is_success() {
            return Err(provider_error(&response));
        }

        let page = response
            .json::<GoogleCalendarListResponse>()
            .await
            .map_err(|_| GoogleCalendarError::InvalidProviderResponse)?;
        calendars.extend(page.items.into_iter().map(Into::into));
        page_token = page.next_page_token;
        if page_token.is_none() {
            return Ok(calendars);
        }
    }

    Err(GoogleCalendarError::InvalidProviderResponse)
}

#[derive(Debug)]
struct GoogleCalendarEventBatch {
    events: Vec<GoogleCalendarEventDto>,
    next_sync_token: String,
}

async fn list_events(
    api: &GoogleApi,
    calendar_id: &str,
    sync_token: Option<&str>,
) -> Result<GoogleCalendarEventBatch, GoogleCalendarError> {
    let endpoint = api.endpoint(&["calendars", calendar_id, "events"])?;
    let mut events = Vec::new();
    let mut page_token: Option<String> = None;

    for _ in 0..20 {
        let mut request = api
            .client
            .get(endpoint.clone())
            .bearer_auth(&api.access_token)
            .query(&[
                ("singleEvents", "true"),
                ("showDeleted", "true"),
                ("maxResults", "2500"),
            ]);
        if let Some(token) = sync_token {
            request = request.query(&[("syncToken", token)]);
        }
        if let Some(token) = page_token.as_deref() {
            request = request.query(&[("pageToken", token)]);
        }

        let response = request
            .send()
            .await
            .map_err(|_| GoogleCalendarError::NetworkUnavailable)?;
        if response.status() == StatusCode::UNAUTHORIZED {
            return Err(GoogleCalendarError::ReauthorizationRequired);
        }
        if response.status() == StatusCode::GONE {
            return Err(GoogleCalendarError::SyncTokenExpired);
        }
        if !response.status().is_success() {
            return Err(provider_error(&response));
        }

        let page = response
            .json::<GoogleCalendarEventsResponse>()
            .await
            .map_err(|_| GoogleCalendarError::InvalidProviderResponse)?;
        events.extend(page.items);
        page_token = page.next_page_token;
        if page_token.is_none() {
            return page
                .next_sync_token
                .map(|next_sync_token| GoogleCalendarEventBatch {
                    events,
                    next_sync_token,
                })
                .ok_or(GoogleCalendarError::InvalidProviderResponse);
        }
    }

    Err(GoogleCalendarError::InvalidProviderResponse)
}

/// Read what changed since the stored position, or everything when there is
/// none that covers the requested period.
async fn read_calendar(
    api: &GoogleApi,
    calendar: &GoogleCalendarSummary,
    state: Option<&GoogleCalendarSyncState>,
    requested: ExternalImportWindow,
) -> Result<(CalendarRead, usize, GoogleCalendarSyncState), GoogleCalendarError> {
    let mut incremental = None;
    if let Some((token, stored)) = state.and_then(|state| state.resume(requested)) {
        match list_events(api, &calendar.id, Some(token)).await {
            Ok(batch) => incremental = Some((batch, stored)),
            Err(GoogleCalendarError::SyncTokenExpired) => {}
            Err(error) => return Err(error),
        }
    }
    let complete = incremental.is_none();
    let (batch, window) = match incremental {
        Some(read) => read,
        None => (
            list_events(api, &calendar.id, None).await?,
            cursor_window(requested),
        ),
    };
    let (changes, skipped) = normalize_events(calendar, batch.events, window);
    Ok((
        CalendarRead {
            calendar_id: calendar.id.clone(),
            changes,
            window,
            complete,
        },
        skipped,
        GoogleCalendarSyncState::new(batch.next_sync_token, window),
    ))
}

fn event_identity(event: &GoogleCalendarEventDto) -> Option<(String, Option<String>)> {
    let event_id = event
        .recurring_event_id
        .clone()
        .unwrap_or_else(|| event.id.clone());
    if event_id.trim().is_empty() {
        return None;
    }
    let occurrence_id = event.recurring_event_id.as_ref().and_then(|_| {
        event
            .original_start_time
            .as_ref()
            .and_then(|start| start.date_time.clone().or_else(|| start.date.clone()))
            .or_else(|| Some(event.id.clone()))
    });
    Some((event_id, occurrence_id))
}

fn normalized_event(
    calendar: &GoogleCalendarSummary,
    event: GoogleCalendarEventDto,
) -> Option<ExternalEventChange> {
    let (event_id, occurrence_id) = event_identity(&event)?;
    Some(ExternalEventChange::from_event(
        EventIdentity {
            provider_id: GOOGLE_PROVIDER_ID.to_owned(),
            calendar_id: calendar.id.clone(),
            event_id,
            occurrence_id,
        },
        timed_event(&event),
        &calendar.summary,
        EventFilter::TaggedOrDedicated,
    ))
}

/// All-day events have no finite planned work duration. They are ignored
/// rather than inventing 24h of FrilDay intent.
fn timed_event(event: &GoogleCalendarEventDto) -> Option<TimedEvent<'_>> {
    if event.status.as_deref() == Some("cancelled") {
        return None;
    }
    let start = event.start.as_ref()?.date_time.as_deref()?;
    let end = event.end.as_ref()?.date_time.as_deref()?;
    let start = OffsetDateTime::parse(start, &Rfc3339).ok()?;
    let end = OffsetDateTime::parse(end, &Rfc3339).ok()?;
    Some(TimedEvent {
        title: event.summary.as_deref()?,
        start_date: LocalDate::parse(&start.date().to_string()).ok()?,
        start_minute: u16::from(start.hour()) * 60 + u16::from(start.minute()),
        duration_seconds: (end - start).whole_seconds(),
    })
}

fn normalize_events(
    calendar: &GoogleCalendarSummary,
    events: Vec<GoogleCalendarEventDto>,
    window: ExternalImportWindow,
) -> (Vec<ExternalEventChange>, usize) {
    let mut normalized = Vec::new();
    let mut skipped = 0;
    for event in events {
        match normalized_event(calendar, event) {
            Some(change) => normalized.push(change.within(window)),
            None => skipped += 1,
        }
    }
    (normalized, skipped)
}

async fn refresh_calendars_with_pool(
    pool: &SqlitePool,
) -> Result<GoogleCalendarViewState, GoogleCalendarError> {
    let client = Client::builder()
        .user_agent("FrilDay/0.1 Google Calendar adapter")
        .build()
        .map_err(|_| GoogleCalendarError::NetworkUnavailable)?;
    let access_token = match access_token_for_api(&client).await {
        Ok(token) => token,
        Err(GoogleCalendarError::ReauthorizationRequired) => {
            mark_reauthorization_required(pool).await?;
            return Err(GoogleCalendarError::ReauthorizationRequired);
        }
        Err(error) => return Err(error),
    };
    let calendars = match list_calendars(&GoogleApi::new(client, access_token)?).await {
        Ok(value) => value,
        Err(GoogleCalendarError::ReauthorizationRequired) => {
            let _ = delete_stored_token();
            mark_reauthorization_required(pool).await?;
            return Err(GoogleCalendarError::ReauthorizationRequired);
        }
        Err(error) => return Err(error),
    };

    let mut config = load_config(pool).await?;
    let previous_selected = config
        .selected_calendar_ids
        .iter()
        .cloned()
        .collect::<HashSet<_>>();
    let available_ids = calendars
        .iter()
        .map(|calendar| calendar.id.as_str())
        .collect::<HashSet<_>>();
    config
        .selected_calendar_ids
        .retain(|id| available_ids.contains(id.as_str()));
    let selected_calendar_ids = config
        .selected_calendar_ids
        .iter()
        .cloned()
        .collect::<HashSet<_>>();
    if previous_selected != selected_calendar_ids {
        let app_data = load_app_data_from_pool(pool)
            .await
            .map_err(GoogleCalendarError::Database)?;
        let reconciled = mark_external_plan_records_unavailable_for_selection(
            &app_data.plans,
            GOOGLE_PROVIDER_ID,
            &selected_calendar_ids,
        )
        .map_err(GoogleCalendarError::Database)?;
        save_plan_records(pool, &reconciled)
            .await
            .map_err(GoogleCalendarError::Database)?;
        for calendar_id in previous_selected.difference(&selected_calendar_ids) {
            config.sync_states.remove(calendar_id);
        }
    }
    config.calendars = calendars;
    config.auth_status = "connected".to_owned();
    save_config(pool, &config).await?;
    let token = load_stored_token()?;
    Ok(view_state(config, token.as_ref()))
}

async fn import_events_with_pool(
    pool: &SqlitePool,
    request: GoogleCalendarImportRequest,
) -> Result<GoogleCalendarImportOutput, GoogleCalendarError> {
    let start = LocalDate::parse(&request.start_ymd)
        .map_err(|_| GoogleCalendarError::InvalidProviderResponse)?;
    let end = LocalDate::parse(&request.end_ymd)
        .map_err(|_| GoogleCalendarError::InvalidProviderResponse)?;
    let window =
        ExternalImportWindow::new(start, end).map_err(|_| GoogleCalendarError::InvalidSelection)?;
    if load_config(pool).await?.selected_calendar_ids.is_empty() {
        return Err(GoogleCalendarError::InvalidSelection);
    }

    let client = Client::builder()
        .user_agent("FrilDay/0.1 Google Calendar adapter")
        .build()
        .map_err(|_| GoogleCalendarError::NetworkUnavailable)?;
    let access_token = match access_token_for_api(&client).await {
        Ok(token) => token,
        Err(GoogleCalendarError::ReauthorizationRequired) => {
            mark_reauthorization_required(pool).await?;
            return Err(GoogleCalendarError::ReauthorizationRequired);
        }
        Err(error) => return Err(error),
    };
    let api = GoogleApi::new(client, access_token)?;
    let result = import_with_api(pool, &api, window).await;
    if matches!(result, Err(GoogleCalendarError::ReauthorizationRequired)) {
        let _ = delete_stored_token();
        mark_reauthorization_required(pool).await?;
    }
    result
}

/// Read every selected calendar, then store the result. A failure stores
/// nothing, so the next sync starts from the same Plans and positions.
async fn import_with_api(
    pool: &SqlitePool,
    api: &GoogleApi,
    window: ExternalImportWindow,
) -> Result<GoogleCalendarImportOutput, GoogleCalendarError> {
    let config = load_config(pool).await?;
    let mut reads = Vec::new();
    let mut sync_states = HashMap::new();
    let mut skipped_event_count = 0;
    for calendar_id in &config.selected_calendar_ids {
        let calendar = config
            .calendars
            .iter()
            .find(|calendar| &calendar.id == calendar_id)
            .ok_or(GoogleCalendarError::InvalidSelection)?;
        let (read, skipped, state) =
            read_calendar(api, calendar, config.sync_states.get(calendar_id), window).await?;
        reads.push(read);
        skipped_event_count += skipped;
        sync_states.insert(calendar_id.clone(), state);
    }

    // Reading takes a while, and the selection can change meanwhile.
    let mut current = load_config(pool).await?;
    if current.selected_calendar_ids != config.selected_calendar_ids {
        return Err(GoogleCalendarError::SelectionChanged);
    }
    // Plans first: if saving the positions fails, the next sync repeats the
    // same changes, which stores nothing twice.
    let output = store_import(pool, |data| {
        let update = reconcile_calendar_reads(data, GOOGLE_PROVIDER_ID, &reads)?;
        let existing = data
            .plans
            .iter()
            .filter(|plan| plan.source.provider_id.as_deref() == Some(GOOGLE_PROVIDER_ID))
            .count();
        let full_rescan_calendar_count = reads.iter().filter(|read| read.complete).count();
        let output = GoogleCalendarImportOutput {
            imported_event_count: reads
                .iter()
                .flat_map(|read| &read.changes)
                .filter(|change| !change.is_removal())
                .count(),
            skipped_event_count,
            plan_count: existing + update.added,
            start_ymd: window.start.to_string(),
            end_ymd: window.end.to_string(),
            incremental_calendar_count: reads.len() - full_rescan_calendar_count,
            full_rescan_calendar_count,
            removed_event_count: update.made_unavailable,
        };
        Ok((update.changed, output))
    })
    .await
    .map_err(GoogleCalendarError::Database)?;

    current.sync_states.extend(sync_states);
    current.last_sync_at = OffsetDateTime::now_utc().format(&Rfc3339).ok();
    current.last_sync_error = None;
    save_config(pool, &current).await?;
    Ok(output)
}

async fn record_sync_error(pool: &SqlitePool, error: &GoogleCalendarError) {
    let Ok(mut config) = load_config(pool).await else {
        return;
    };
    config.last_sync_error = Some(error.to_string());
    let _ = save_config(pool, &config).await;
}

fn wait_for_callback(loopback: &Loopback) -> Result<String, GoogleCalendarError> {
    loopback
        .wait("Google Calendar")
        .map_err(|error| match error {
            CallbackError::Cancelled => GoogleCalendarError::AuthorizationCancelled,
            CallbackError::MissingCode => GoogleCalendarError::AuthorizationFailed,
            CallbackError::Failed => GoogleCalendarError::CallbackFailed,
        })
}

#[tauri::command]
pub async fn google_calendar_get_state(
    database: State<'_, SqlitePool>,
) -> Result<GoogleCalendarViewState, String> {
    let pool = database.inner().clone();
    let config = load_config(&pool)
        .await
        .map_err(|error| error.to_string())?;
    let token = load_stored_token().map_err(|error| error.to_string())?;
    Ok(view_state(config, token.as_ref()))
}

#[tauri::command]
pub async fn google_calendar_begin_auth(
    app: tauri::AppHandle,
    database: State<'_, SqlitePool>,
) -> Result<GoogleCalendarViewState, String> {
    let pool = database.inner().clone();
    let client_id =
        configured_client_id().ok_or_else(|| GoogleCalendarError::NotConfigured.to_string())?;
    let prepared = prepare_authorization(&client_id).map_err(|error| error.to_string())?;
    app.opener()
        .open_url(prepared.authorization_url.as_str(), None::<&str>)
        .map_err(|error| GoogleCalendarError::Browser(error.to_string()).to_string())?;

    let loopback = prepared.loopback;
    let code_verifier = loopback.code_verifier.clone();
    let redirect_uri = loopback.redirect_uri.clone();
    let code = tokio::task::spawn_blocking(move || wait_for_callback(&loopback))
        .await
        .map_err(|_| GoogleCalendarError::CallbackFailed.to_string())?
        .map_err(|error| error.to_string())?;

    let client = Client::builder()
        .user_agent("FrilDay/0.1 Google Calendar adapter")
        .build()
        .map_err(|_| GoogleCalendarError::NetworkUnavailable.to_string())?;
    let token =
        exchange_authorization_code(&client, &client_id, &code, &code_verifier, &redirect_uri)
            .await
            .map_err(|error| error.to_string())?;
    store_token(&token).map_err(|error| error.to_string())?;

    let api =
        GoogleApi::new(client, token.access_token.clone()).map_err(|error| error.to_string())?;
    let calendars = match list_calendars(&api).await {
        Ok(value) => value,
        Err(GoogleCalendarError::ReauthorizationRequired) => {
            let _ = delete_stored_token();
            mark_reauthorization_required(&pool)
                .await
                .map_err(|error| error.to_string())?;
            return Err(GoogleCalendarError::ReauthorizationRequired.to_string());
        }
        Err(error) => {
            let mut config = load_config(&pool)
                .await
                .map_err(|error| error.to_string())?;
            config.auth_status = "connected".to_owned();
            save_config(&pool, &config)
                .await
                .map_err(|error| error.to_string())?;
            return Err(error.to_string());
        }
    };

    let mut config = load_config(&pool)
        .await
        .map_err(|error| error.to_string())?;
    let available_ids = calendars
        .iter()
        .map(|calendar| calendar.id.as_str())
        .collect::<HashSet<_>>();
    config
        .selected_calendar_ids
        .retain(|id| available_ids.contains(id.as_str()));
    config.calendars = calendars;
    config.auth_status = "connected".to_owned();
    save_config(&pool, &config)
        .await
        .map_err(|error| error.to_string())?;
    Ok(view_state(config, Some(&token)))
}

#[tauri::command]
pub async fn google_calendar_refresh_calendars(
    database: State<'_, SqlitePool>,
) -> Result<GoogleCalendarViewState, String> {
    let pool = database.inner().clone();
    refresh_calendars_with_pool(&pool)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn google_calendar_import(
    database: State<'_, SqlitePool>,
    request: GoogleCalendarImportRequest,
) -> Result<GoogleCalendarImportOutput, String> {
    let pool = database.inner().clone();
    let result = import_events_with_pool(&pool, request).await;
    if let Err(error) = &result {
        record_sync_error(&pool, error).await;
    }
    result.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn google_calendar_set_selection(
    database: State<'_, SqlitePool>,
    request: GoogleCalendarSelectionRequest,
) -> Result<GoogleCalendarViewState, String> {
    let pool = database.inner().clone();
    let mut config = load_config(&pool)
        .await
        .map_err(|error| error.to_string())?;
    let mut selected = HashSet::new();
    for id in &request.selected_calendar_ids {
        if id.trim().is_empty() || !selected.insert(id) {
            return Err(GoogleCalendarError::InvalidSelection.to_string());
        }
    }
    let available = config
        .calendars
        .iter()
        .map(|calendar| calendar.id.as_str())
        .collect::<HashSet<_>>();
    if request
        .selected_calendar_ids
        .iter()
        .any(|id| !available.contains(id.as_str()))
    {
        return Err(GoogleCalendarError::InvalidSelection.to_string());
    }

    let selected_calendar_ids = request
        .selected_calendar_ids
        .iter()
        .cloned()
        .collect::<HashSet<_>>();
    let app_data = load_app_data_from_pool(&pool)
        .await
        .map_err(|error| error.to_string())?;
    let reconciled = mark_external_plan_records_unavailable_for_selection(
        &app_data.plans,
        GOOGLE_PROVIDER_ID,
        &selected_calendar_ids,
    )
    .map_err(|error| error.to_string())?;
    save_plan_records(&pool, &reconciled)
        .await
        .map_err(|error| error.to_string())?;

    let previously_selected = config
        .selected_calendar_ids
        .iter()
        .cloned()
        .collect::<HashSet<_>>();
    for calendar_id in previously_selected.difference(&selected_calendar_ids) {
        // A later re-selection must perform a complete import. Keeping the
        // old cursor could miss edits made while this source was deselected.
        config.sync_states.remove(calendar_id);
    }
    config.selected_calendar_ids = request.selected_calendar_ids;
    save_config(&pool, &config)
        .await
        .map_err(|error| error.to_string())?;
    let token = load_stored_token().map_err(|error| error.to_string())?;
    Ok(view_state(config, token.as_ref()))
}

#[tauri::command]
pub async fn google_calendar_disconnect(
    database: State<'_, SqlitePool>,
) -> Result<GoogleCalendarViewState, String> {
    let pool = database.inner().clone();
    let app_data = load_app_data_from_pool(&pool)
        .await
        .map_err(|error| error.to_string())?;
    let no_selected_calendars = HashSet::new();
    let reconciled = mark_external_plan_records_unavailable_for_selection(
        &app_data.plans,
        GOOGLE_PROVIDER_ID,
        &no_selected_calendars,
    )
    .map_err(|error| error.to_string())?;
    save_plan_records(&pool, &reconciled)
        .await
        .map_err(|error| error.to_string())?;
    delete_stored_token().map_err(|error| error.to_string())?;
    let config = GoogleCalendarConfig::default();
    save_config(&pool, &config)
        .await
        .map_err(|error| error.to_string())?;
    Ok(view_state(config, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        core_commands::{
            core_review, core_start_timer, core_statistics, core_stop_timer, core_time_totals,
        },
        external_calendar::{
            reconcile_external_plan_records_with_changes, ExternalReconciliationScope,
            NormalizedExternalEvent,
        },
        http::mock::{Reply, Request, Server},
        persistence::{initialize_schema, AppData},
    };
    use serde_json::{json, Value};
    use sqlx::sqlite::SqlitePoolOptions;

    fn calendar(summary: &str) -> GoogleCalendarSummary {
        GoogleCalendarSummary {
            id: "calendar-1".to_owned(),
            summary: summary.to_owned(),
            description: None,
            primary: false,
            access_role: Some("reader".to_owned()),
        }
    }

    fn event_from(title: &str, start: &str, end: &str) -> GoogleCalendarEventDto {
        GoogleCalendarEventDto {
            id: "event-1".to_owned(),
            status: Some("confirmed".to_owned()),
            summary: Some(title.to_owned()),
            start: Some(GoogleCalendarEventDateTime {
                date: None,
                date_time: Some(start.to_owned()),
            }),
            end: Some(GoogleCalendarEventDateTime {
                date: None,
                date_time: Some(end.to_owned()),
            }),
            recurring_event_id: None,
            original_start_time: None,
        }
    }

    fn normalized_upsert(
        calendar: &GoogleCalendarSummary,
        event: GoogleCalendarEventDto,
    ) -> NormalizedExternalEvent {
        match normalized_event(calendar, event) {
            Some(ExternalEventChange::Upsert(event)) => event,
            other => panic!("expected an upsert, got {other:?}"),
        }
    }

    const HISTORY_DATE: &str = "2026-01-05";
    const STARTED_AT: &str = "2026-01-05T20:00:00+09:00";
    const ENDED_AT: &str = "2026-01-05T20:12:00+09:00";

    fn timestamp_millis(value: &str) -> i64 {
        OffsetDateTime::parse(value, &Rfc3339)
            .unwrap()
            .unix_timestamp_nanos()
            .div_euclid(1_000_000) as i64
    }

    fn history_totals(data: &AppData, task_ids: &[&str]) -> Value {
        let mut entries = serde_json::to_value(&data.time_entries).unwrap();
        for (input, record) in entries
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .zip(&data.time_entries)
        {
            input["startedAtMillis"] = json!(timestamp_millis(&record.started_at));
            input["endedAtMillis"] = json!(record.ended_at.as_deref().map(timestamp_millis));
        }
        let now = timestamp_millis(ENDED_AT);
        let review = core_review(serde_json::from_value(json!({
            "tasks": [], "plans": data.plans, "completions": data.completions,
            "timeEntries": entries, "startYmd": HISTORY_DATE, "endYmd": HISTORY_DATE, "nowMillis": now,
        })).unwrap()).unwrap();
        let statistics = core_statistics(serde_json::from_value(json!({
            "tasks": [], "plans": data.plans, "completions": data.completions,
            "weekStartYmd": HISTORY_DATE, "todayYmd": HISTORY_DATE, "monthStartYmd": "2026-01-01",
        })).unwrap()).unwrap();
        let today = core_time_totals(
            serde_json::from_value(json!({
                "tasks": [], "plans": data.plans, "timeEntries": entries,
                "dateYmd": HISTORY_DATE, "nowMillis": now, "taskIds": task_ids,
            }))
            .unwrap(),
        )
        .unwrap();

        json!({"review": review, "statistics": statistics, "today": today})
    }

    #[test]
    fn imported_session_history_survives_source_removal() {
        tauri::async_runtime::block_on(async {
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect("sqlite::memory:")
                .await
                .unwrap();
            initialize_schema(&pool).await.unwrap();
            let calendar = calendar("Work");
            let event = || {
                event_from(
                    "[frilday] Rust study",
                    STARTED_AT,
                    "2026-01-05T20:30:00+09:00",
                )
            };
            let date = LocalDate::parse(HISTORY_DATE).unwrap();
            let window = ExternalImportWindow::new(date, date).unwrap();
            let selected = HashSet::from([calendar.id.clone()]);
            let no_full_rescans = HashSet::new();
            let changes = normalize_events(&calendar, vec![event()], window).0;
            let plans = reconcile_external_plan_records_with_changes(
                &[],
                &changes,
                &[],
                &[],
                ExternalReconciliationScope {
                    provider_id: GOOGLE_PROVIDER_ID,
                    selected_calendar_ids: &selected,
                    full_rescan_calendar_ids: &no_full_rescans,
                    window,
                },
            )
            .unwrap();
            let plan_id = &plans[0].id;
            assert_eq!(plans[0].routine_id, None);
            save_plan_records(&pool, &plans).await.unwrap();

            let started_at_millis = timestamp_millis(STARTED_AT);
            let ended_at_millis = timestamp_millis(ENDED_AT);
            let mut started = serde_json::to_value(core_start_timer(serde_json::from_value(json!({
                "timeEntries": [], "sessionId": "external-session", "taskId": plan_id,
                "planId": plan_id, "dateYmd": HISTORY_DATE, "startedAt": STARTED_AT, "startedAtMillis": started_at_millis,
            })).unwrap()).unwrap()).unwrap();
            let entries = &mut started["timeEntries"];
            assert_eq!(entries[0]["taskId"], json!(plan_id));
            assert_eq!(entries[0]["planId"], json!(plan_id));
            entries[0]["startedAtMillis"] = json!(started_at_millis);
            entries[0]["activeStartedAtMillis"] = json!(started_at_millis);
            let stopped = serde_json::to_value(
                core_stop_timer(
                    serde_json::from_value(json!({
                        "timeEntries": entries, "taskId": plan_id, "dateYmd": HISTORY_DATE,
                        "endedAt": ENDED_AT, "endedAtMillis": ended_at_millis,
                    }))
                    .unwrap(),
                )
                .unwrap(),
            )
            .unwrap();
            let stopped = &stopped["timeEntries"][0];
            assert_eq!(stopped["minutes"], 12);
            sqlx::query(
                "INSERT INTO time_entries (id, task_id, plan_id, date, started_at, ended_at, accumulated_millis, minutes)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(stopped["id"].as_str().unwrap())
            .bind(stopped["taskId"].as_str().unwrap())
            .bind(stopped["planId"].as_str().unwrap())
            .bind(HISTORY_DATE)
            .bind(STARTED_AT)
            .bind(stopped["endedAt"].as_str().unwrap())
            .bind(stopped["accumulatedMillis"].as_i64().unwrap())
            .bind(12)
            .execute(&pool).await.unwrap();
            sqlx::query("INSERT INTO completions (task_id, plan_id, date) VALUES (?, ?, ?)")
                .bind(plan_id)
                .bind(plan_id)
                .bind(HISTORY_DATE)
                .execute(&pool)
                .await
                .unwrap();
            let original = load_app_data_from_pool(&pool).await.unwrap();
            let before = history_totals(&original, &[plan_id]);
            let review = &before["review"]["totals"];
            assert_eq!(review["plannedMinutes"], 30);
            assert_eq!(review["actualMinutes"], 12);
            assert_eq!(review["plannedOccurrences"], 1);
            assert_eq!(review["completedOccurrences"], 1);
            assert_eq!(review["unplannedActualMinutes"], 0);
            assert_eq!(before["statistics"]["today"]["completedCount"], 1);
            assert_eq!(before["today"]["plannedMinutes"], 30);
            assert_eq!(before["today"]["actualMinutes"], 12);

            let cancelled = GoogleCalendarEventDto {
                status: Some("cancelled".to_owned()),
                ..event()
            };
            let untagged = GoogleCalendarEventDto {
                summary: Some("Rust study".to_owned()),
                ..event()
            };
            for (case, events, complete_scan) in [
                ("cancellation", vec![cancelled], false),
                ("deletion", vec![], true),
                ("tag removal", vec![untagged], false),
                ("disconnect", vec![], false),
            ] {
                let removed = if case == "disconnect" {
                    mark_external_plan_records_unavailable_for_selection(
                        &original.plans,
                        GOOGLE_PROVIDER_ID,
                        &HashSet::new(),
                    )
                } else {
                    let changes = normalize_events(&calendar, events, window).0;
                    let full_rescans = if complete_scan {
                        &selected
                    } else {
                        &no_full_rescans
                    };
                    reconcile_external_plan_records_with_changes(
                        &original.plans,
                        &changes,
                        &original.completions,
                        &original.time_entries,
                        ExternalReconciliationScope {
                            provider_id: GOOGLE_PROVIDER_ID,
                            selected_calendar_ids: &selected,
                            full_rescan_calendar_ids: full_rescans,
                            window,
                        },
                    )
                }
                .unwrap();
                save_plan_records(&pool, &removed).await.unwrap();
                let loaded = load_app_data_from_pool(&pool).await.unwrap();
                let mut preserved = original.plans.clone();
                preserved[0].source.availability = "unavailable".to_owned();
                assert_eq!(loaded.plans, preserved, "{case}");
                assert_eq!(loaded.time_entries, original.time_entries, "{case}");
                assert_eq!(loaded.completions, original.completions, "{case}");
                let after = history_totals(&loaded, &[]);
                assert_eq!(after["review"], before["review"], "{case}");
                assert_eq!(after["statistics"], before["statistics"], "{case}");
                assert_eq!(after["today"]["plannedMinutes"], 0, "{case}");
                assert_eq!(after["today"]["actualMinutes"], 12, "{case}");
            }
        });
    }

    #[test]
    fn authorization_url_requests_read_only_calendar_access_with_pkce() {
        let prepared = prepare_authorization("desktop-client-id").unwrap();
        let query = prepared
            .authorization_url
            .query_pairs()
            .collect::<std::collections::HashMap<_, _>>();

        assert_eq!(
            query.get("scope").map(|value| value.as_ref()),
            Some(GOOGLE_CALENDAR_READONLY_SCOPES)
        );
        assert_eq!(
            query.get("access_type").map(|value| value.as_ref()),
            Some("offline")
        );
        assert_eq!(
            query
                .get("code_challenge_method")
                .map(|value| value.as_ref()),
            Some("S256")
        );
        assert_eq!(
            query.get("response_type").map(|value| value.as_ref()),
            Some("code")
        );
        assert!(!query.get("code_challenge").unwrap().is_empty());
        assert!(!query.get("state").unwrap().is_empty());
        assert!(query
            .get("scope")
            .unwrap()
            .contains("calendar.calendarlist.readonly"));
        assert!(query
            .get("scope")
            .unwrap()
            .contains("calendar.events.readonly"));
        assert!(!query
            .get("scope")
            .unwrap()
            .contains("https://www.googleapis.com/auth/calendar "));
    }

    #[test]
    fn expired_tokens_are_refreshable_before_their_expiry_buffer() {
        let token = StoredGoogleToken {
            access_token: "access".to_owned(),
            refresh_token: Some("refresh".to_owned()),
            expires_at_unix_seconds: unix_now() + 30,
            token_type: "Bearer".to_owned(),
        };
        assert!(token.is_expired());
    }

    #[test]
    fn calendar_dto_is_normalized_without_transport_fields() {
        let summary: GoogleCalendarSummary = GoogleCalendarDto {
            id: "calendar-1".to_owned(),
            summary: String::new(),
            description: None,
            primary: true,
            access_role: Some("reader".to_owned()),
        }
        .into();

        assert_eq!(summary.id, "calendar-1");
        assert_eq!(summary.summary, "Untitled calendar");
        assert!(summary.primary);
        assert_eq!(summary.access_role.as_deref(), Some("reader"));
    }

    #[test]
    fn missing_token_requires_reauthorization_after_a_previous_connection() {
        let config = GoogleCalendarConfig {
            auth_status: "connected".to_owned(),
            selected_calendar_ids: vec!["calendar-1".to_owned()],
            calendars: vec![GoogleCalendarSummary {
                id: "calendar-1".to_owned(),
                summary: "Work".to_owned(),
                description: None,
                primary: false,
                access_role: Some("reader".to_owned()),
            }],
            ..GoogleCalendarConfig::default()
        };

        let state = view_state(config, None);

        assert!(!state.connected);
        assert!(state.reauthorization_required);
        assert_eq!(state.selected_calendar_ids, vec!["calendar-1"]);
    }

    #[test]
    fn disconnected_state_does_not_expose_cached_calendar_choices() {
        let config = GoogleCalendarConfig::default();
        let state = view_state(config, None);

        assert!(!state.connected);
        assert!(!state.reauthorization_required);
        assert!(state.selected_calendar_ids.is_empty());
        assert!(state.calendars.is_empty());
    }

    #[test]
    fn tagged_event_strips_the_case_sensitive_prefix_and_maps_timing() {
        let event = normalized_upsert(
            &calendar("Work"),
            event_from(
                "[frilday] Rust study",
                "2026-01-05T20:00:00+09:00",
                "2026-01-05T21:30:00+09:00",
            ),
        );

        assert_eq!(event.title, "Rust study");
        assert_eq!(event.date_ymd, "2026-01-05");
        assert_eq!(event.planned_duration_minutes, 90);
        assert!(event.start_minute.is_some_and(|minute| minute < 24 * 60));
        assert_eq!(event.provider_id, GOOGLE_PROVIDER_ID);
    }

    #[test]
    fn dedicated_fril_day_calendar_imports_without_a_title_prefix() {
        let event = normalized_upsert(
            &calendar("FrilDay"),
            event_from(
                "Deep work",
                "2026-01-05T23:00:00+09:00",
                "2026-01-06T01:00:00+09:00",
            ),
        );

        assert_eq!(event.title, "Deep work");
        assert_eq!(event.date_ymd, "2026-01-05");
        assert_eq!(event.planned_duration_minutes, 120);
    }

    #[test]
    fn mixed_offsets_preserve_absolute_duration_and_start_local_date() {
        let event = normalized_upsert(
            &calendar("Work"),
            event_from(
                "[frilday] Overnight study",
                "2026-01-05T23:30:00-05:00",
                "2026-01-06T05:15:00+00:00",
            ),
        );

        assert_eq!(event.date_ymd, "2026-01-05");
        assert_eq!(event.planned_duration_minutes, 45);
    }

    #[test]
    fn calendar_duration_keeps_second_precision_before_rounding_to_minutes() {
        assert!(matches!(
            normalized_event(
                &calendar("Work"),
                event_from(
                    "[frilday] Short",
                    "2026-01-05T20:00:00.999+09:00",
                    "2026-01-05T20:01:00.000+09:00",
                ),
            ),
            Some(ExternalEventChange::Remove { .. })
        ));
    }

    #[test]
    fn untagged_events_from_other_calendars_are_not_imported() {
        assert!(matches!(
            normalized_event(
                &calendar("Work"),
                event_from(
                    "Deep work",
                    "2026-01-05T20:00:00+09:00",
                    "2026-01-05T21:00:00+09:00",
                ),
            ),
            Some(ExternalEventChange::Remove { .. })
        ));
        assert!(matches!(
            normalized_event(
                &calendar("work"),
                event_from(
                    "[FrilDay] wrong case",
                    "2026-01-05T20:00:00+09:00",
                    "2026-01-05T21:00:00+09:00",
                ),
            ),
            Some(ExternalEventChange::Remove { .. })
        ));
    }

    #[test]
    fn all_day_zero_length_and_invalid_events_are_skipped() {
        let all_day = GoogleCalendarEventDto {
            id: "all-day".to_owned(),
            status: Some("confirmed".to_owned()),
            summary: Some("[frilday] planning".to_owned()),
            start: Some(GoogleCalendarEventDateTime {
                date: Some("2026-01-05".to_owned()),
                date_time: None,
            }),
            end: Some(GoogleCalendarEventDateTime {
                date: Some("2026-01-06".to_owned()),
                date_time: None,
            }),
            recurring_event_id: None,
            original_start_time: None,
        };
        assert!(matches!(
            normalized_event(&calendar("Work"), all_day),
            Some(ExternalEventChange::Remove { .. })
        ));
        assert!(matches!(
            normalized_event(
                &calendar("Work"),
                event_from(
                    "[frilday] zero",
                    "2026-01-05T20:00:00+09:00",
                    "2026-01-05T20:00:00+09:00",
                ),
            ),
            Some(ExternalEventChange::Remove { .. })
        ));
        assert!(matches!(
            normalized_event(
                &calendar("Work"),
                event_from(
                    "[frilday] backwards",
                    "2026-01-05T20:00:00+09:00",
                    "2026-01-05T19:00:00+09:00",
                ),
            ),
            Some(ExternalEventChange::Remove { .. })
        ));
        assert!(matches!(
            normalized_event(
                &calendar("Work"),
                GoogleCalendarEventDto {
                    id: "cancelled".to_owned(),
                    status: Some("cancelled".to_owned()),
                    summary: None,
                    start: None,
                    end: None,
                    recurring_event_id: None,
                    original_start_time: None,
                },
            ),
            Some(ExternalEventChange::Remove { .. })
        ));
        assert!(matches!(
            normalized_event(
                &calendar("Work"),
                event_from(
                    "[frilday]",
                    "2026-01-05T20:00:00+09:00",
                    "2026-01-05T21:00:00+09:00",
                ),
            ),
            Some(ExternalEventChange::Remove { .. })
        ));
    }

    #[test]
    fn recurring_occurrences_use_the_series_and_original_start_identity() {
        let mut event = event_from(
            "[frilday] recurring",
            "2026-01-12T20:00:00+09:00",
            "2026-01-12T21:00:00+09:00",
        );
        event.id = "series_20260112T110000Z".to_owned();
        event.recurring_event_id = Some("series".to_owned());
        event.original_start_time = Some(GoogleCalendarEventDateTime {
            date: None,
            date_time: Some("2026-01-12T20:00:00+09:00".to_owned()),
        });

        let normalized = normalized_upsert(&calendar("Work"), event);

        assert_eq!(normalized.event_id, "series");
        assert_eq!(
            normalized.occurrence_id.as_deref(),
            Some("2026-01-12T20:00:00+09:00")
        );
    }

    fn window(start: &str, end: &str) -> ExternalImportWindow {
        ExternalImportWindow::parse(start, end).unwrap()
    }

    fn tagged(id: &str, title: &str, date: &str) -> Value {
        json!({
            "id": id, "status": "confirmed", "summary": format!("[frilday] {title}"),
            "start": { "dateTime": format!("{date}T09:00:00+09:00") },
            "end": { "dateTime": format!("{date}T10:00:00+09:00") }
        })
    }

    fn events(items: &[Value], token: &str) -> Reply {
        Reply::new(
            200,
            json!({ "items": items, "nextSyncToken": token }).to_string(),
        )
    }

    fn api(server: &Server) -> GoogleApi {
        GoogleApi {
            client: crate::http::client().unwrap(),
            base: Url::parse(&server.origin).unwrap(),
            access_token: "access".to_owned(),
        }
    }

    /// A stored connection with the given calendars selected.
    async fn connected(calendar_ids: &[&str]) -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        initialize_schema(&pool).await.unwrap();
        let config = GoogleCalendarConfig {
            selected_calendar_ids: calendar_ids.iter().map(|id| (*id).to_owned()).collect(),
            calendars: calendar_ids
                .iter()
                .map(|id| GoogleCalendarSummary {
                    id: (*id).to_owned(),
                    ..calendar("Work")
                })
                .collect(),
            auth_status: "connected".to_owned(),
            ..GoogleCalendarConfig::default()
        };
        save_config(&pool, &config).await.unwrap();
        pool
    }

    async fn plans(pool: &SqlitePool) -> Vec<String> {
        let mut lines = load_app_data_from_pool(pool)
            .await
            .unwrap()
            .plans
            .iter()
            .map(|plan| {
                format!(
                    "{} {} {}",
                    plan.date,
                    plan.title.as_deref().unwrap(),
                    plan.source.availability
                )
            })
            .collect::<Vec<_>>();
        lines.sort();
        lines
    }

    fn is_incremental(request: &Request) -> bool {
        request.target.contains("syncToken=")
    }

    #[test]
    fn every_page_of_the_calendar_list_is_read() {
        tauri::async_runtime::block_on(async {
            let server = Server::start(|_, request| {
                let body = if request.target.contains("pageToken=second") {
                    json!({ "items": [{ "id": "b", "summary": "FrilDay" }] })
                } else {
                    json!({ "items": [{ "id": "a", "summary": "Work" }], "nextPageToken": "second" })
                };
                Reply::new(200, body.to_string())
            });
            let ids = list_calendars(&api(&server))
                .await
                .unwrap()
                .into_iter()
                .map(|calendar| calendar.id)
                .collect::<Vec<_>>();
            assert_eq!(ids, ["a", "b"]);
        });
    }

    #[test]
    fn events_that_existed_before_a_later_period_are_still_imported() {
        tauri::async_runtime::block_on(async {
            let pool = connected(&["work"]).await;
            let server = Server::start(|_, request| {
                if is_incremental(request) {
                    // Google reports changes only, never the untouched events.
                    events(&[], "next")
                } else {
                    events(
                        &[
                            tagged("near", "Near", "2026-01-06"),
                            tagged("soon", "Soon", "2026-01-20"),
                            tagged("later", "Later", "2026-03-10"),
                        ],
                        "first",
                    )
                }
            });
            let api = api(&server);
            let sync = async |start, end| {
                let output = import_with_api(&pool, &api, window(start, end))
                    .await
                    .unwrap();
                (
                    output.full_rescan_calendar_count,
                    output.incremental_calendar_count,
                )
            };

            assert_eq!(sync("2026-01-05", "2026-01-11").await, (1, 0));
            assert_eq!(
                plans(&pool).await,
                ["2026-01-06 Near present", "2026-01-20 Soon present"]
            );
            // Two weeks later the stored position still covers the period.
            assert_eq!(sync("2026-01-19", "2026-01-25").await, (0, 1));
            // Past that it does not, so everything is read again.
            assert_eq!(sync("2026-03-09", "2026-03-15").await, (1, 0));
            assert_eq!(
                plans(&pool).await,
                [
                    "2026-01-06 Near present",
                    "2026-01-20 Soon present",
                    "2026-03-10 Later present"
                ]
            );
        });
    }

    #[test]
    fn a_position_saved_by_an_older_version_is_read_again_in_full() {
        tauri::async_runtime::block_on(async {
            let pool = connected(&["work"]).await;
            let mut config = load_config(&pool).await.unwrap();
            config.sync_states = serde_json::from_value(json!({
                "work": { "nextSyncToken": "old" }
            }))
            .unwrap();
            save_config(&pool, &config).await.unwrap();
            let server = Server::start(|_, request| {
                assert!(!is_incremental(request));
                events(&[tagged("missed", "Missed", "2026-01-06")], "new")
            });
            import_with_api(&pool, &api(&server), window("2026-01-05", "2026-01-11"))
                .await
                .unwrap();
            assert_eq!(plans(&pool).await, ["2026-01-06 Missed present"]);
        });
    }

    #[test]
    fn an_expired_position_falls_back_to_a_full_read_that_finds_removals() {
        tauri::async_runtime::block_on(async {
            let pool = connected(&["work"]).await;
            let full_reads = std::sync::atomic::AtomicUsize::new(0);
            let server = Server::start(move |_, request| {
                if is_incremental(request) {
                    return Reply::new(410, "");
                }
                if full_reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                    events(&[tagged("a", "Study", "2026-01-06")], "first")
                } else {
                    events(&[], "second")
                }
            });
            let api = api(&server);
            let period = window("2026-01-05", "2026-01-11");
            import_with_api(&pool, &api, period).await.unwrap();
            let output = import_with_api(&pool, &api, period).await.unwrap();
            assert_eq!(output.full_rescan_calendar_count, 1);
            assert_eq!(output.removed_event_count, 1);
            assert_eq!(plans(&pool).await, ["2026-01-06 Study unavailable"]);
        });
    }

    #[test]
    fn a_failure_in_one_calendar_stores_nothing_from_the_others() {
        tauri::async_runtime::block_on(async {
            let pool = connected(&["work", "broken"]).await;
            let before = load_config(&pool).await.unwrap();
            let server = Server::start(|_, request| {
                if request.target.contains("/broken/") {
                    Reply::new(503, "")
                } else {
                    events(&[tagged("a", "Study", "2026-01-06")], "first")
                }
            });
            let result =
                import_with_api(&pool, &api(&server), window("2026-01-05", "2026-01-11")).await;
            assert!(matches!(
                result,
                Err(GoogleCalendarError::ProviderUnavailable)
            ));
            assert!(plans(&pool).await.is_empty());
            assert_eq!(load_config(&pool).await.unwrap(), before);
        });
    }
}
