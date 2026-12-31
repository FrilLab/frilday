//! Read-only CalDAV (RFC 4791) for iCloud, Fastmail, Nextcloud and others.
//!
//! The password is stored only in the system credential store, and is sent only
//! to the exact server the person entered, over HTTPS.

use std::collections::{BTreeMap, HashMap};

use frilday_contract::ics::{normalize, Budget, Document, Selection};
use reqwest::{Client, Method, StatusCode};
use roxmltree::{Node, ParsingOptions};
use serde::Deserialize;
use sqlx::SqlitePool;
use tauri::State;
use time::{macros::format_description, OffsetDateTime};
use url::Url;

use crate::{
    credentials::{SecretStore, SystemStore},
    external_calendar::{
        selected_calendars, AuthStatus, CalendarRead, CalendarSummary, EventFilter,
        ExternalEventChange, ImportOutput, ImportPeriod, ImportRequest, ImportedCalendars,
        Provider, ProviderState, SelectionRequest, SyncState,
    },
    http,
};

const PROVIDER: Provider = Provider {
    id: "caldav",
    config_key: "integration.caldav.config.v1",
};
const SECRETS: SystemStore = SystemStore {
    service: "com.frillab.frilday.caldav",
    account: "credentials",
};
const MAX_REDIRECTS: usize = 5;
const MAX_XML_NODES: u32 = 1_000_000;
const DAY_SECONDS: i64 = 86_400;

const DAV: &str = "DAV:";
const CALDAV: &str = "urn:ietf:params:xml:ns:caldav";
const CALENDAR_SERVER: &str = "http://calendarserver.org/ns/";

const FIND_PRINCIPAL: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>"#;
const FIND_HOME: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>"#;
const FIND_CALENDARS: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:resourcetype/><d:displayname/><c:supported-calendar-component-set/></d:prop></d:propfind>"#;
const FIND_POSITION: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:s="http://calendarserver.org/ns/"><d:prop><s:getctag/><d:sync-token/></d:prop></d:propfind>"#;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Error {
    InvalidAddress,
    InsecureAddress,
    CredentialsInAddress,
    /// Origin of the server the calendars are really on.
    OtherServer(String),
    NotConnected,
    SignInFailed,
    Offline,
    Unavailable,
    PermissionDenied,
    Rejected(StatusCode),
    NotFound,
    InvalidResponse,
    Other(String),
}

/// Addresses can hold account names, so messages name at most a server.
impl std::fmt::Display for Error {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::InvalidAddress => "Enter the server address, such as https://caldav.example.com.",
            Self::InsecureAddress => {
                "Only https:// addresses are allowed, to protect the password."
            }
            Self::CredentialsInAddress => {
                "Remove the user name and password from the server address."
            }
            Self::OtherServer(origin) => {
                return write!(
                    formatter,
                    "This account's calendars are on {origin}. If you trust that server, enter it \
                     as the server address and connect again. Your password was not sent there."
                )
            }
            Self::NotConnected => "Connect a CalDAV account before loading calendars.",
            Self::SignInFailed => {
                "The CalDAV server did not accept the user name or app-specific password."
            }
            Self::Offline => {
                "The CalDAV server could not be reached. Check the address and the network."
            }
            Self::Unavailable => "The CalDAV server is temporarily unavailable. Try again later.",
            Self::PermissionDenied => "The CalDAV server denied access.",
            Self::Rejected(_) => {
                "The CalDAV server could not find a calendar. Refresh calendars and try again."
            }
            Self::NotFound => "No CalDAV calendars were found at this address.",
            Self::InvalidResponse => "The CalDAV server returned an unexpected response.",
            Self::Other(message) => message,
        })
    }
}

impl From<String> for Error {
    fn from(message: String) -> Self {
        Self::Other(message)
    }
}

/// Not `Debug`, so the password cannot end up in a log.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    server_url: String,
    username: String,
    password: String,
}

fn server_address(address: &str) -> Result<Url, Error> {
    let mut url = Url::parse(address.trim()).map_err(|_| Error::InvalidAddress)?;
    if !http::is_secure(&url) {
        return Err(Error::InsecureAddress);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(Error::CredentialsInAddress);
    }
    if url.host_str().is_none() {
        return Err(Error::InvalidAddress);
    }
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

/// The only requests this adapter can make. Both read.
#[derive(Clone, Copy)]
enum Query {
    /// Properties of a resource, or with depth 1 of its children too.
    Properties {
        depth: &'static str,
    },
    Report,
}

struct Session {
    client: Client,
    server: Url,
    username: String,
    password: String,
}

struct Reply {
    /// Where the answer came from; relative links start there.
    url: Url,
    body: String,
}

struct Account {
    home: Url,
    calendars: Vec<CalendarSummary>,
}

impl Session {
    fn new(server: Url, username: String, password: String) -> Result<Self, Error> {
        #[cfg(not(test))]
        let client = http::client().map_err(|_| Error::Offline)?;
        #[cfg(test)]
        let client = http::mock::client();
        Ok(Self {
            client,
            server,
            username,
            password,
        })
    }

    /// Every request goes through here, so the password can only reach the
    /// origin the person entered, whatever a redirect or link says.
    async fn send(&self, query: Query, mut url: Url, xml: &str) -> Result<Reply, Error> {
        let (method, depth) = match query {
            Query::Properties { depth } => ("PROPFIND", depth),
            Query::Report => ("REPORT", "1"),
        };
        let method = Method::from_bytes(method.as_bytes()).map_err(|_| Error::InvalidResponse)?;
        for _ in 0..=MAX_REDIRECTS {
            if url.origin() != self.server.origin() {
                return Err(if http::is_secure(&url) {
                    Error::OtherServer(url.origin().ascii_serialization())
                } else {
                    Error::InsecureAddress
                });
            }
            let response = self
                .client
                .request(method.clone(), url.clone())
                .basic_auth(&self.username, Some(&self.password))
                .header("Depth", depth)
                .header("Content-Type", "application/xml; charset=utf-8")
                .body(xml.to_owned())
                .send()
                .await
                .map_err(|_| Error::Offline)?;
            let status = response.status();
            if matches!(status.as_u16(), 301 | 302 | 307 | 308) {
                url = response
                    .headers()
                    .get("location")
                    .and_then(|location| location.to_str().ok())
                    .and_then(|location| url.join(location).ok())
                    .ok_or(Error::InvalidResponse)?;
                continue;
            }
            return match status {
                StatusCode::MULTI_STATUS => {
                    let body = http::read_body(response)
                        .await
                        .ok_or(Error::InvalidResponse)?;
                    let body = String::from_utf8(body).map_err(|_| Error::InvalidResponse)?;
                    Ok(Reply { url, body })
                }
                StatusCode::UNAUTHORIZED => Err(Error::SignInFailed),
                StatusCode::FORBIDDEN => Err(Error::PermissionDenied),
                StatusCode::TOO_MANY_REQUESTS => Err(Error::Unavailable),
                status if status.is_client_error() || status == StatusCode::NOT_IMPLEMENTED => {
                    Err(Error::Rejected(status))
                }
                status if status.is_server_error() => Err(Error::Unavailable),
                _ => Err(Error::InvalidResponse),
            };
        }
        Err(Error::InvalidResponse)
    }

    /// The link inside a property of one resource.
    async fn link(
        &self,
        url: Url,
        xml: &str,
        property: (&str, &str),
    ) -> Result<Option<Url>, Error> {
        let reply = self
            .send(Query::Properties { depth: "0" }, url, xml)
            .await?;
        let links = read_multistatus(&reply.body, |response| {
            Ok(response
                .property(property)
                .and_then(|node| child(node, (DAV, "href")))
                .and_then(|href| reply.url.join(text(href)).ok()))
        })?;
        Ok(links.into_iter().next())
    }

    async fn discover(&self) -> Result<Account, Error> {
        let principal = (DAV, "current-user-principal");
        let mut found = match self
            .link(self.server.clone(), FIND_PRINCIPAL, principal)
            .await
        {
            Err(Error::Rejected(_)) => None,
            result => result?,
        };
        if found.is_none() && self.server.path() == "/" {
            let mut well_known = self.server.clone();
            well_known.set_path("/.well-known/caldav");
            found = match self.link(well_known, FIND_PRINCIPAL, principal).await {
                Err(Error::Rejected(_)) => None,
                result => result?,
            };
        }
        // The address may already be the account's own.
        let principal = found.unwrap_or_else(|| self.server.clone());
        let home = match self
            .link(principal, FIND_HOME, (CALDAV, "calendar-home-set"))
            .await
        {
            Err(Error::Rejected(_)) => None,
            result => result?,
        }
        .ok_or(Error::NotFound)?;
        let calendars = self.calendars(home.clone()).await?;
        Ok(Account { home, calendars })
    }

    async fn calendars(&self, home: Url) -> Result<Vec<CalendarSummary>, Error> {
        let reply = self
            .send(Query::Properties { depth: "1" }, home, FIND_CALENDARS)
            .await?;
        let calendars = read_multistatus(&reply.body, |response| {
            let is_calendar = response
                .property((DAV, "resourcetype"))
                .is_some_and(|types| child(types, (CALDAV, "calendar")).is_some());
            // Task lists are calendars without events.
            let has_events = response
                .property((CALDAV, "supported-calendar-component-set"))
                .is_none_or(|components| {
                    let mut names = components
                        .children()
                        .filter(|node| node.has_tag_name((CALDAV, "comp")))
                        .filter_map(|node| node.attribute("name"))
                        .peekable();
                    names.peek().is_none() || names.any(|name| name.eq_ignore_ascii_case("VEVENT"))
                });
            if !is_calendar || !has_events {
                return Ok(None);
            }
            let url = reply
                .url
                .join(response.href)
                .map_err(|_| Error::InvalidResponse)?;
            Ok(Some(CalendarSummary {
                summary: response
                    .property((DAV, "displayname"))
                    .map(|name| text(name).to_owned())
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| "Untitled calendar".to_owned()),
                id: url.into(),
                description: None,
                primary: false,
            }))
        })?;
        // One entry for each address, whatever the server repeats.
        let calendars = calendars
            .into_iter()
            .map(|calendar| (calendar.id.clone(), calendar))
            .collect::<BTreeMap<_, _>>();
        Ok(calendars.into_values().collect())
    }

    /// A value that changes whenever the calendar does, if the server has one.
    async fn position(&self, calendar: &Url) -> Result<Option<String>, Error> {
        let reply = self
            .send(
                Query::Properties { depth: "0" },
                calendar.clone(),
                FIND_POSITION,
            )
            .await?;
        let positions = read_multistatus(&reply.body, |response| {
            Ok([(CALENDAR_SERVER, "getctag"), (DAV, "sync-token")]
                .into_iter()
                .filter_map(|name| Some((name.1, text(response.property(name)?))))
                .find(|(_, value)| !value.is_empty())
                .map(|(name, value)| format!("{name}:{value}")))
        })?;
        Ok(positions.into_iter().next())
    }

    async fn read_calendar(
        &self,
        calendar: &CalendarSummary,
        period: &ImportPeriod,
        stored: Option<&SyncState>,
    ) -> Result<(CalendarRead, Option<SyncState>), Error> {
        let url = Url::parse(&calendar.id).map_err(|_| Error::InvalidResponse)?;
        // Read before the events: a change in between is then read again next
        // time instead of being missed.
        let position = self.position(&url).await?;
        if let Some((cursor, window)) = period.resume(stored) {
            if position.as_deref() == Some(cursor) {
                let unchanged = CalendarRead {
                    calendar_id: calendar.id.clone(),
                    changes: Vec::new(),
                    window,
                    complete: false,
                };
                return Ok((unchanged, stored.cloned()));
            }
        }
        let window = period.cursor_window;
        let (start, end) = period.utc_range(window);
        // Servers place times without a zone themselves, so ask for a day more
        // on both sides. The exact period is applied below.
        let xml = events_query(start - DAY_SECONDS, end + DAY_SECONDS)?;
        let reply = self.send(Query::Report, url, &xml).await?;
        let documents = read_multistatus(&reply.body, |response| {
            let data = response
                .property((CALDAV, "calendar-data"))
                .map(text)
                .filter(|data| !data.is_empty());
            match data {
                // One damaged event must not block all others.
                Some(data) => Ok(Document::parse(data).ok()),
                None if is_same_resource(&reply.url, response.href) => Ok(None),
                // Not the same as an event that is gone.
                None => Err(Error::InvalidResponse),
            }
        })?;
        let normalized = normalize(
            &documents,
            Selection {
                provider_id: PROVIDER.id,
                calendar_id: &calendar.id,
                calendar_name: &calendar.summary,
                filter: EventFilter::TaggedOrDedicated,
                window,
                local: &period.local_time_zone,
            },
            &mut Budget::for_import(),
        )?;
        let changes = normalized
            .events
            .into_iter()
            .map(|event| {
                (
                    (event.event_id.clone(), event.occurrence_id.clone()),
                    ExternalEventChange::Upsert(event),
                )
            })
            .collect::<BTreeMap<_, _>>();
        Ok((
            CalendarRead {
                calendar_id: calendar.id.clone(),
                changes: changes.into_values().collect(),
                window,
                complete: true,
            },
            position.map(|position| period.sync_state(position, window)),
        ))
    }
}

fn events_query(start: i64, end: i64) -> Result<String, Error> {
    let time = |seconds| {
        OffsetDateTime::from_unix_timestamp(seconds)
            .ok()
            .and_then(|time| {
                time.format(format_description!(
                    "[year][month][day]T[hour][minute][second]Z"
                ))
                .ok()
            })
            .ok_or(Error::InvalidResponse)
    };
    Ok(format!(
        r#"<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="{}" end="{}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"#,
        time(start)?,
        time(end)?
    ))
}

fn is_same_resource(url: &Url, href: &str) -> bool {
    url.join(href)
        .is_ok_and(|other| other.path().trim_end_matches('/') == url.path().trim_end_matches('/'))
}

fn child<'a, 'i>(node: Node<'a, 'i>, name: (&str, &str)) -> Option<Node<'a, 'i>> {
    node.children().find(|node| node.has_tag_name(name))
}

fn text<'a>(node: Node<'a, '_>) -> &'a str {
    node.text().unwrap_or_default().trim()
}

/// Whether a `status` element, when there is one, reports success.
fn succeeded(node: Node<'_, '_>) -> bool {
    child(node, (DAV, "status")).is_none_or(|status| {
        text(status)
            .split_whitespace()
            .nth(1)
            .is_some_and(|code| code.starts_with('2'))
    })
}

struct DavResponse<'a, 'i> {
    node: Node<'a, 'i>,
    href: &'a str,
}

impl<'a, 'i> DavResponse<'a, 'i> {
    /// A property the server could provide.
    fn property(&self, name: (&str, &str)) -> Option<Node<'a, 'i>> {
        self.node
            .children()
            .filter(|node| node.has_tag_name((DAV, "propstat")) && succeeded(*node))
            .filter_map(|propstat| child(propstat, (DAV, "prop")))
            .find_map(|properties| child(properties, name))
    }
}

/// Collect one value from each resource. A resource that reports a failure,
/// such as a shortened result, fails the whole read: a partial list would make
/// the rest look removed.
fn read_multistatus<T>(
    xml: &str,
    mut read: impl FnMut(DavResponse<'_, '_>) -> Result<Option<T>, Error>,
) -> Result<Vec<T>, Error> {
    let options = ParsingOptions {
        allow_dtd: false,
        nodes_limit: MAX_XML_NODES,
        ..ParsingOptions::default()
    };
    let document = roxmltree::Document::parse_with_options(xml, options)
        .map_err(|_| Error::InvalidResponse)?;
    let root = document.root_element();
    if !root.has_tag_name((DAV, "multistatus")) {
        return Err(Error::InvalidResponse);
    }
    let mut values = Vec::new();
    for node in root
        .children()
        .filter(|node| node.has_tag_name((DAV, "response")))
    {
        let href = child(node, (DAV, "href"))
            .map(text)
            .ok_or(Error::InvalidResponse)?;
        if !succeeded(node) {
            return Err(Error::InvalidResponse);
        }
        values.extend(read(DavResponse { node, href })?);
    }
    Ok(values)
}

async fn connect(
    pool: &SqlitePool,
    secrets: &dyn SecretStore,
    request: ConnectRequest,
) -> Result<ProviderState, Error> {
    let username = request.username.trim().to_owned();
    if username.is_empty() || request.password.is_empty() {
        return Err(Error::SignInFailed);
    }
    let session = Session::new(
        server_address(&request.server_url)?,
        username,
        request.password,
    )?;
    let account = session.discover().await?;
    secrets.save(&session.password)?;
    let config = PROVIDER
        .store_calendars(pool, account.calendars, |config| {
            config.sync_states.clear();
            config.server_url = Some(session.server.to_string());
            config.calendar_home_url = Some(account.home.into());
            config.username = Some(session.username);
        })
        .await?;
    Ok(ProviderState::new(config, true))
}

/// The stored connection, or an error when any part of it is missing.
async fn open(
    pool: &SqlitePool,
    secrets: &dyn SecretStore,
) -> Result<(crate::external_calendar::ProviderConfig, Session), Error> {
    let config = PROVIDER.load(pool).await?;
    let (Some(server), Some(username), Some(password), AuthStatus::Connected) = (
        config.server_url.as_deref(),
        config.username.clone(),
        secrets.load()?,
        config.auth_status,
    ) else {
        return Err(Error::NotConnected);
    };
    let session = Session::new(server_address(server)?, username, password)?;
    Ok((config, session))
}

async fn refresh(pool: &SqlitePool, secrets: &dyn SecretStore) -> Result<ProviderState, Error> {
    let (config, session) = open(pool, secrets).await?;
    let known_home = config
        .calendar_home_url
        .as_deref()
        .and_then(|home| Url::parse(home).ok());
    let known = match known_home {
        Some(home) => match session.calendars(home.clone()).await {
            Err(Error::Rejected(_)) => None,
            result => Some(Account {
                home,
                calendars: result?,
            }),
        },
        None => None,
    };
    let account = match known {
        Some(account) => account,
        None => session.discover().await?,
    };
    let config = PROVIDER
        .store_calendars(pool, account.calendars, |config| {
            config.calendar_home_url = Some(account.home.into());
        })
        .await?;
    Ok(ProviderState::new(config, true))
}

async fn import(
    pool: &SqlitePool,
    secrets: &dyn SecretStore,
    request: ImportRequest,
) -> Result<ImportOutput, Error> {
    let period = ImportPeriod::try_from(request)?;
    let (config, session) = open(pool, secrets).await?;
    let mut reads = Vec::new();
    let mut sync_states = HashMap::new();
    for calendar in selected_calendars(&config)? {
        let stored = config.sync_states.get(&calendar.id);
        let (read, position) = session.read_calendar(calendar, &period, stored).await?;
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

async fn report<T>(pool: &SqlitePool, result: Result<T, Error>) -> Result<T, String> {
    if let Err(error) = &result {
        PROVIDER
            .record_failure(pool, &error.to_string(), *error == Error::SignInFailed)
            .await;
    }
    result.map_err(|error| error.to_string())
}

async fn current_state(pool: &SqlitePool) -> Result<ProviderState, String> {
    let config = PROVIDER.load(pool).await?;
    Ok(ProviderState::new(config, SECRETS.load()?.is_some()))
}

#[tauri::command]
pub async fn caldav_get_state(database: State<'_, SqlitePool>) -> Result<ProviderState, String> {
    current_state(database.inner()).await
}

#[tauri::command]
pub async fn caldav_connect(
    database: State<'_, SqlitePool>,
    request: ConnectRequest,
) -> Result<ProviderState, String> {
    connect(database.inner(), &SECRETS, request)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn caldav_refresh_calendars(
    database: State<'_, SqlitePool>,
) -> Result<ProviderState, String> {
    let result = refresh(database.inner(), &SECRETS).await;
    report(database.inner(), result).await
}

#[tauri::command]
pub async fn caldav_import(
    database: State<'_, SqlitePool>,
    request: ImportRequest,
) -> Result<ImportOutput, String> {
    let result = import(database.inner(), &SECRETS, request).await;
    report(database.inner(), result).await
}

#[tauri::command]
pub async fn caldav_set_selection(
    database: State<'_, SqlitePool>,
    request: SelectionRequest,
) -> Result<ProviderState, String> {
    PROVIDER.select(database.inner(), request).await?;
    current_state(database.inner()).await
}

#[tauri::command]
pub async fn caldav_disconnect(database: State<'_, SqlitePool>) -> Result<ProviderState, String> {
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
        http::mock::{self, Request, Server},
        persistence::load_app_data_from_pool,
    };
    use std::sync::{Arc, Mutex};

    fn multistatus(responses: &str) -> mock::Reply {
        mock::Reply::new(
            207,
            format!(
                r#"<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="{CALDAV}" xmlns:s="{CALENDAR_SERVER}">{responses}</d:multistatus>"#
            ),
        )
    }

    fn response(href: &str, properties: &str) -> String {
        format!(
            "<d:response><d:href>{href}</d:href><d:propstat><d:prop>{properties}</d:prop>\
             <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"
        )
    }

    fn collection(href: &str, name: &str, kind: &str, components: &str) -> String {
        response(
            href,
            &format!(
                "<d:displayname>{name}</d:displayname><d:resourcetype><d:collection/>{kind}</d:resourcetype>{components}"
            ),
        )
    }

    fn event(uid: &str, summary: &str, lines: &str) -> String {
        let data = format!(
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nSUMMARY:{summary}\r\n{lines}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
        );
        response(
            &format!("/cal/work/{uid}.ics"),
            &format!("<d:getetag>\"1\"</d:getetag><c:calendar-data>{data}</c:calendar-data>"),
        )
    }

    const AT_TEN: &str = "DTSTART:20261224T100000Z\r\nDURATION:PT1H";

    /// A server with one account. Tests change its tag and events.
    #[derive(Clone)]
    struct Content {
        tag: String,
        events: String,
        report_status: u16,
    }

    fn account(content: Arc<Mutex<Content>>) -> impl Fn(&str, &Request) -> mock::Reply {
        move |_, request| {
            let content = content.lock().unwrap().clone();
            let calendar = "<c:calendar/>";
            match (request.method.as_str(), request.target.as_str()) {
                ("PROPFIND", "/.well-known/caldav") => mock::Reply {
                    headers: vec![("Location", "/dav/".to_owned())],
                    ..mock::Reply::new(301, "")
                },
                ("PROPFIND", "/dav/") => multistatus(&response(
                    "/dav/",
                    "<d:current-user-principal><d:href>/me/</d:href></d:current-user-principal>",
                )),
                ("PROPFIND", "/me/") => multistatus(&response(
                    "/me/",
                    "<c:calendar-home-set><d:href>/cal/</d:href></c:calendar-home-set>",
                )),
                ("PROPFIND", "/cal/") => multistatus(&[
                    collection("/cal/", "Home", "", ""),
                    collection(
                        "/cal/work/",
                        "FrilDay",
                        calendar,
                        r#"<c:supported-calendar-component-set><c:comp name="VTODO"/><c:comp name="VEVENT"/></c:supported-calendar-component-set>"#,
                    ),
                    collection("/cal/any/", " ", calendar, ""),
                    collection(
                        "/cal/tasks/",
                        "Tasks",
                        calendar,
                        r#"<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>"#,
                    ),
                    collection("/cal/inbox/", "Inbox", "<c:schedule-inbox/>", ""),
                ]
                .concat()),
                ("PROPFIND", "/cal/work/") => {
                    multistatus(&response("/cal/work/", &content.tag))
                }
                ("REPORT", "/cal/work/") if content.report_status == 207 => {
                    multistatus(&content.events)
                }
                ("REPORT", _) => mock::Reply::new(content.report_status, ""),
                _ => mock::Reply::new(404, ""),
            }
        }
    }

    struct Fixture {
        server: Server,
        content: Arc<Mutex<Content>>,
        secrets: MemoryStore,
        password: String,
        pool: SqlitePool,
    }

    impl Fixture {
        async fn connected() -> Self {
            let content = Arc::new(Mutex::new(Content {
                tag: "<s:getctag>1</s:getctag>".to_owned(),
                events: String::new(),
                report_status: 207,
            }));
            let server = Server::start(account(Arc::clone(&content)));
            let request = login(&server.origin);
            let fixture = Self {
                server,
                password: request.password.clone(),
                content,
                secrets: MemoryStore::default(),
                pool: connected_pool(PROVIDER, &[]).await,
            };
            connect(&fixture.pool, &fixture.secrets, request)
                .await
                .unwrap();
            let selected_calendar_ids = vec![format!("{}/cal/work/", fixture.server.origin)];
            let request = SelectionRequest {
                selected_calendar_ids,
            };
            PROVIDER.select(&fixture.pool, request).await.unwrap();
            fixture
        }

        fn serve(&self, tag: &str, events: &[String]) {
            let mut content = self.content.lock().unwrap();
            content.tag = format!("<s:getctag>{tag}</s:getctag>");
            content.events = events.concat();
            content.report_status = 207;
        }

        async fn import(&self) -> Result<ImportOutput, Error> {
            import(&self.pool, &self.secrets, import_request()).await
        }

        fn reports(&self) -> usize {
            self.server
                .take_requests()
                .iter()
                .filter(|request| request.method == "REPORT")
                .count()
        }
    }

    fn login(server: &str) -> ConnectRequest {
        ConnectRequest {
            server_url: server.to_owned(),
            username: " me ".to_owned(),
            password: format!("{:032x}", rand::random::<u128>()),
        }
    }

    fn run(test: impl std::future::Future<Output = ()>) {
        tauri::async_runtime::block_on(test);
    }

    #[test]
    fn an_account_is_discovered_from_a_bare_address() {
        run(async {
            let fixture = Fixture::connected().await;
            let config = PROVIDER.load(&fixture.pool).await.unwrap();
            let origin = &fixture.server.origin;
            let calendars = config
                .calendars
                .iter()
                .map(|calendar| (calendar.id.as_str(), calendar.summary.as_str()))
                .collect::<Vec<_>>();
            assert_eq!(
                calendars,
                [
                    (format!("{origin}/cal/any/").as_str(), "Untitled calendar"),
                    (format!("{origin}/cal/work/").as_str(), "FrilDay")
                ]
            );
            assert_eq!(config.username.as_deref(), Some("me"));

            let state = refresh(&fixture.pool, &fixture.secrets).await.unwrap();
            assert!(state.connected);
            assert_eq!(state.calendars, config.calendars);

            // The password is in the credential store only.
            assert!(fixture.secrets.load().unwrap().as_ref() == Some(&fixture.password));
            let settings: Vec<String> = sqlx::query_scalar("SELECT value FROM settings_kv")
                .fetch_all(&fixture.pool)
                .await
                .unwrap();
            assert!(!settings.concat().contains(&fixture.password));
            assert!(!serde_json::to_string(&state)
                .unwrap()
                .contains(&fixture.password));

            assert!(fixture
                .server
                .take_requests()
                .iter()
                .all(|request| request.method == "PROPFIND"));
        });
    }

    #[test]
    fn events_and_recurrences_become_plans_and_disappear_safely() {
        run(async {
            let fixture = Fixture::connected().await;
            fixture.serve(
                "2",
                &[
                    event("one", "Rust &amp; SQL", AT_TEN),
                    event(
                        "daily",
                        "Focus",
                        "DTSTART:20261228T100000Z\r\nDURATION:PT30M\r\nRRULE:FREQ=DAILY;COUNT=3\r\nEXDATE:20261229T100000Z",
                    ),
                    event("day", "Holiday", "DTSTART;VALUE=DATE:20261225"),
                    // A damaged event is skipped, not the whole calendar.
                    response(
                        "/cal/work/bad.ics",
                        "<c:calendar-data>BEGIN:VCALENDAR</c:calendar-data>",
                    ),
                ],
            );
            assert_eq!(fixture.import().await.unwrap().imported_event_count, 3);
            assert_eq!(
                plan_lines(&fixture.pool).await,
                [
                    "2026-12-24 19:00 60 Rust & SQL",
                    "2026-12-28 19:00 30 Focus",
                    "2026-12-30 19:00 30 Focus"
                ]
            );
            let requests = fixture.server.take_requests();
            let report = requests.last().unwrap();
            assert_eq!(
                (report.method.as_str(), report.header("depth")),
                ("REPORT", Some("1"))
            );
            assert!(report.body.contains(r#"start="20261129T150000Z""#));

            fixture.serve("3", &[event("one", "Rust", AT_TEN)]);
            assert_eq!(fixture.import().await.unwrap().removed_event_count, 2);
            assert_eq!(
                load_app_data_from_pool(&fixture.pool)
                    .await
                    .unwrap()
                    .plans
                    .len(),
                3
            );

            let config = PROVIDER.disconnect(&fixture.pool).await.unwrap();
            assert_eq!((config.server_url, config.username), (None, None));
            let plans = plan_lines(&fixture.pool).await;
            assert_eq!(plans.len(), 3);
            assert!(plans.iter().all(|plan| plan.ends_with("(unavailable)")));
        });
    }

    #[test]
    fn an_unchanged_calendar_is_not_downloaded_again() {
        run(async {
            let fixture = Fixture::connected().await;
            fixture.serve("2", &[event("one", "Rust", AT_TEN)]);
            fixture.import().await.unwrap();
            assert_eq!(fixture.reports(), 1);
            let plans = plan_lines(&fixture.pool).await;
            fixture.import().await.unwrap();
            assert_eq!(fixture.reports(), 0);
            assert_eq!(plan_lines(&fixture.pool).await, plans);

            // A restored backup resets positions, so everything is read again.
            let mut transaction = fixture.pool.begin().await.unwrap();
            crate::external_calendar::forget_sync_positions(&mut transaction)
                .await
                .unwrap();
            transaction.commit().await.unwrap();
            fixture.import().await.unwrap();
            assert_eq!(fixture.reports(), 1);

            // Without a tag, a sync token does the same; without either,
            // every sync reads the period.
            for (tag, downloads) in [("<d:sync-token>t</d:sync-token>", 1), ("", 2)] {
                fixture.content.lock().unwrap().tag = tag.to_owned();
                fixture.import().await.unwrap();
                fixture.import().await.unwrap();
                assert_eq!(fixture.reports(), downloads, "{tag}");
            }
        });
    }

    #[test]
    fn a_partial_or_failed_answer_keeps_plans() {
        run(async {
            let fixture = Fixture::connected().await;
            fixture.serve("2", &[event("one", "Rust", AT_TEN)]);
            fixture.import().await.unwrap();
            let plans = plan_lines(&fixture.pool).await;
            let before = PROVIDER.load(&fixture.pool).await.unwrap();

            for events in [
                // Too many results: the server sent only some of them.
                "<d:response><d:href>/cal/work/</d:href><d:status>HTTP/1.1 507 Insufficient Storage</d:status></d:response>",
                &response("/cal/work/one.ics", "<d:getetag>\"2\"</d:getetag>"),
                "<d:response/>",
                "<broken",
            ] {
                fixture.serve("3", &[events.to_owned()]);
                assert_eq!(fixture.import().await, Err(Error::InvalidResponse), "{events}");
            }
            for (status, expected) in [
                (503, Error::Unavailable),
                (403, Error::PermissionDenied),
                (404, Error::Rejected(StatusCode::NOT_FOUND)),
                (200, Error::InvalidResponse),
                (401, Error::SignInFailed),
            ] {
                fixture.content.lock().unwrap().report_status = status;
                let result = fixture.import().await;
                assert_eq!(result.as_ref().err(), Some(&expected));
                assert!(report(&fixture.pool, result).await.is_err());
            }
            assert_eq!(plan_lines(&fixture.pool).await, plans);
            let after = PROVIDER.load(&fixture.pool).await.unwrap();
            assert_eq!(after.sync_states, before.sync_states);
            assert_eq!(after.auth_status, AuthStatus::ReauthorizationRequired);
            assert!(
                after.server_url.is_some(),
                "the form can be filled in again"
            );
        });
    }

    #[test]
    fn unsafe_addresses_are_refused_before_any_request() {
        run(async {
            let pool = connected_pool(PROVIDER, &[]).await;
            let secrets = MemoryStore::default();
            for (address, expected) in [
                ("http://caldav.example.com", Error::InsecureAddress),
                ("ftp://caldav.example.com", Error::InsecureAddress),
                ("ftp://127.0.0.1", Error::InsecureAddress),
                ("caldav.example.com", Error::InvalidAddress),
                ("", Error::InvalidAddress),
                (
                    "https://me:secret@caldav.example.com",
                    Error::CredentialsInAddress,
                ),
            ] {
                let result = connect(&pool, &secrets, login(address)).await;
                assert_eq!(result.err(), Some(expected), "{address}");
            }
            assert_eq!(secrets.load().unwrap(), None);
        });
    }

    #[test]
    fn the_password_never_reaches_another_server() {
        run(async {
            let other = Server::start(|_, _| mock::Reply::new(207, ""));
            let pool = connected_pool(PROVIDER, &[]).await;
            let secrets = MemoryStore::default();
            let expected = Error::OtherServer(other.origin.clone());

            // By redirect, and by a link in an answer, as iCloud does.
            let location = format!("{}/dav/", other.origin);
            let redirecting = Server::start(move |_, _| mock::Reply {
                headers: vec![("Location", location.clone())],
                ..mock::Reply::new(302, "")
            });
            let home = format!("{}/home/", other.origin);
            let linking = Server::start(move |_, _| {
                multistatus(&response(
                    "/",
                    &format!(
                        "<d:current-user-principal><d:href>/me/</d:href></d:current-user-principal>\
                         <c:calendar-home-set><d:href>{home}</d:href></c:calendar-home-set>"
                    ),
                ))
            });
            for server in [&redirecting, &linking] {
                let request = login(&server.origin);
                let password = request.password.clone();
                let result = connect(&pool, &secrets, request).await;
                let error = result.err().unwrap();
                assert_eq!(error, expected);
                assert!(error.to_string().contains(&other.origin));
                assert!(!error.to_string().contains(&password));
                assert!(server
                    .take_requests()
                    .iter()
                    .all(|request| request.header("authorization").is_some()));
            }
            assert!(other.take_requests().is_empty());
            assert_eq!(secrets.load().unwrap(), None);

            let downgrading = Server::start(|_, _| mock::Reply {
                headers: vec![("Location", "http://caldav.example.com/".to_owned())],
                ..mock::Reply::new(301, "")
            });
            let result = connect(&pool, &secrets, login(&downgrading.origin)).await;
            assert_eq!(result.err(), Some(Error::InsecureAddress));
        });
    }

    #[test]
    fn hostile_answers_are_refused() {
        let entity = r#"<!DOCTYPE d [<!ENTITY a "x">]><d:multistatus xmlns:d="DAV:"/>"#;
        for xml in [entity, "<html/>", ""] {
            let result = read_multistatus(xml, |_| Ok(Some(())));
            assert_eq!(result, Err(Error::InvalidResponse), "{xml}");
        }
        run(async {
            let looping = Server::start(|_, _| mock::Reply {
                headers: vec![("Location", "/again/".to_owned())],
                ..mock::Reply::new(302, "")
            });
            let pool = connected_pool(PROVIDER, &[]).await;
            let result = connect(&pool, &MemoryStore::default(), login(&looping.origin)).await;
            assert_eq!(result.err(), Some(Error::InvalidResponse));
            assert_eq!(looping.take_requests().len(), MAX_REDIRECTS + 1);
        });
    }
}
