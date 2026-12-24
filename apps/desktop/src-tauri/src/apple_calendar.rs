//! Calendars of this Mac through EventKit, including iCloud accounts.
//!
//! EventKit only runs on macOS. The rules that turn its events into Plans are
//! plain code, so they are compiled and tested on every platform.

use std::collections::{BTreeMap, HashMap};

use sqlx::SqlitePool;
use tauri::State;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use crate::external_calendar::{
    selected_calendars, AuthStatus, CalendarRead, CalendarSummary, EventFilter, EventIdentity,
    ExternalEventChange, ImportOutput, ImportPeriod, ImportRequest, ImportedCalendars, Provider,
    ProviderConfig, ProviderState, SelectionRequest,
};

const PROVIDER: Provider = Provider {
    id: "appleCalendar",
    config_key: "integration.appleCalendar.config.v1",
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Permission {
    /// No EventKit on this platform.
    Unsupported,
    NotDetermined,
    FullAccess,
    WriteOnly,
    Denied,
    Restricted,
}

impl Permission {
    fn current() -> Self {
        Self::from_status(native::authorization_status())
    }

    /// Values of `EKAuthorizationStatus`; none without EventKit.
    const fn from_status(status: Option<isize>) -> Self {
        match status {
            None => Self::Unsupported,
            Some(0) => Self::NotDetermined,
            Some(2) => Self::Denied,
            // The same value meant "authorized" before macOS 14.
            Some(3) => Self::FullAccess,
            Some(4) => Self::WriteOnly,
            Some(_) => Self::Restricted,
        }
    }

    /// EventKit reports a missing permission as empty calendars, which must
    /// never be mistaken for removed events.
    fn require_full_access(self) -> Result<(), String> {
        match self {
            Self::FullAccess => Ok(()),
            Self::Unsupported => Err("Apple Calendar is only available on macOS.".to_owned()),
            Self::Restricted => Err("Calendar access is restricted on this Mac.".to_owned()),
            Self::NotDetermined | Self::Denied | Self::WriteOnly => Err(
                "FrilDay needs full calendar access to read events. Allow it in System \
                     Settings → Privacy & Security → Calendars."
                    .to_owned(),
            ),
        }
    }

    const fn name(self) -> &'static str {
        match self {
            Self::Unsupported => "unsupported",
            Self::NotDetermined => "notDetermined",
            Self::FullAccess => "fullAccess",
            Self::WriteOnly => "writeOnly",
            Self::Denied => "denied",
            Self::Restricted => "restricted",
        }
    }
}

/// The fields of an EventKit event that matter here.
#[derive(Debug, Clone, Default, PartialEq)]
struct AppleEvent {
    external_id: Option<String>,
    event_id: Option<String>,
    title: String,
    start: i64,
    end: i64,
    all_day: bool,
    cancelled: bool,
    recurring: bool,
    /// Original start of this occurrence, kept when it is moved.
    occurrence: Option<i64>,
}

fn identity(event: &AppleEvent, calendar_id: &str) -> Option<EventIdentity> {
    // The external identifier survives a resync and is the same on every Mac.
    // A changed occurrence gets a suffix, but still belongs to its series.
    let event_id = [event.external_id.as_deref(), event.event_id.as_deref()]
        .into_iter()
        .flatten()
        .map(|id| match id.split_once("/RID=") {
            Some((series, _)) if event.recurring => series,
            _ => id,
        })
        .find(|id| !id.trim().is_empty())?;
    let occurrence_id = if event.recurring {
        let original = event.occurrence.unwrap_or(event.start);
        Some(
            OffsetDateTime::from_unix_timestamp(original)
                .ok()?
                .format(&Rfc3339)
                .ok()?,
        )
    } else {
        None
    };
    Some(EventIdentity {
        provider_id: PROVIDER.id.to_owned(),
        calendar_id: calendar_id.to_owned(),
        event_id: event_id.to_owned(),
        occurrence_id,
    })
}

fn read(
    calendar: &CalendarSummary,
    events: Vec<AppleEvent>,
    period: &ImportPeriod,
) -> CalendarRead {
    let mut changes = BTreeMap::new();
    for event in events {
        let Some(identity) = identity(&event, &calendar.id) else {
            continue;
        };
        let key = (identity.event_id.clone(), identity.occurrence_id.clone());
        let timed = (!event.all_day && !event.cancelled)
            .then(|| period.timed_event(&event.title, event.start, event.end))
            .flatten();
        let change = ExternalEventChange::from_event(
            identity,
            timed,
            &calendar.summary,
            EventFilter::TaggedOrDedicated,
        )
        .within(period.window);
        // Two copies of one event can exist while accounts sync. Keep one
        // that can be planned.
        let known = changes.get(&key);
        if known.is_none_or(ExternalEventChange::is_removal) {
            changes.insert(key, change);
        }
    }
    CalendarRead {
        calendar_id: calendar.id.clone(),
        changes: changes.into_values().collect(),
        window: period.window,
        complete: true,
    }
}

fn state(config: ProviderConfig, permission: Permission) -> ProviderState {
    ProviderState {
        supported: permission != Permission::Unsupported,
        permission: Some(permission.name()),
        ..ProviderState::new(config, permission == Permission::FullAccess)
    }
}

/// EventKit calls block, and the permission prompt waits for a person.
async fn blocking<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(operation)
        .await
        .map_err(|_| "Apple Calendar stopped unexpectedly. Try again.".to_owned())?
}

async fn import(pool: &SqlitePool, request: ImportRequest) -> Result<ImportOutput, String> {
    let period = ImportPeriod::try_from(request)?;
    let config = PROVIDER.load(pool).await?;
    if config.auth_status != AuthStatus::Connected {
        return Err("Allow access to Apple Calendar first.".to_owned());
    }
    let calendars = selected_calendars(&config)?
        .into_iter()
        .cloned()
        .collect::<Vec<_>>();
    let reads = blocking(move || {
        Permission::current().require_full_access()?;
        let (start, end) = period.utc_range(period.window);
        let mut events = native::events(&calendars, start, end)?;
        // Access can be withdrawn while reading.
        Permission::current().require_full_access()?;
        Ok(calendars
            .iter()
            .map(|calendar| {
                let events = events.remove(&calendar.id).unwrap_or_default();
                read(calendar, events, &period)
            })
            .collect())
    })
    .await?;
    PROVIDER
        .store_events(
            pool,
            ImportedCalendars {
                selected_calendar_ids: config.selected_calendar_ids,
                reads,
                sync_states: HashMap::new(),
            },
        )
        .await
}

#[tauri::command]
pub async fn apple_calendar_get_state(
    database: State<'_, SqlitePool>,
) -> Result<ProviderState, String> {
    Ok(state(
        PROVIDER.load(database.inner()).await?,
        Permission::current(),
    ))
}

#[tauri::command]
pub async fn apple_calendar_connect(
    database: State<'_, SqlitePool>,
) -> Result<ProviderState, String> {
    let calendars = blocking(|| {
        if Permission::current() == Permission::NotDetermined {
            native::request_access()?;
        }
        Permission::current()
            .require_full_access()
            .and_then(|()| native::calendars())
    })
    .await;
    match calendars {
        Ok(calendars) => {
            let config = PROVIDER
                .store_calendars(database.inner(), calendars, |_| {})
                .await?;
            Ok(state(config, Permission::current()))
        }
        // The state explains a refused permission better than an error does.
        Err(_)
            if matches!(
                Permission::current(),
                Permission::Denied | Permission::WriteOnly | Permission::Restricted
            ) =>
        {
            apple_calendar_get_state(database).await
        }
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub async fn apple_calendar_refresh_calendars(
    database: State<'_, SqlitePool>,
) -> Result<ProviderState, String> {
    let calendars = blocking(|| {
        Permission::current().require_full_access()?;
        native::calendars()
    })
    .await?;
    let config = PROVIDER
        .store_calendars(database.inner(), calendars, |_| {})
        .await?;
    Ok(state(config, Permission::current()))
}

#[tauri::command]
pub async fn apple_calendar_set_selection(
    database: State<'_, SqlitePool>,
    request: SelectionRequest,
) -> Result<ProviderState, String> {
    let config = PROVIDER.select(database.inner(), request).await?;
    Ok(state(config, Permission::current()))
}

#[tauri::command]
pub async fn apple_calendar_import(
    database: State<'_, SqlitePool>,
    request: ImportRequest,
) -> Result<ImportOutput, String> {
    let result = import(database.inner(), request).await;
    if let Err(error) = &result {
        PROVIDER
            .record_failure(database.inner(), error, false)
            .await;
    }
    result
}

/// macOS keeps the permission; only System Settings can withdraw it.
#[tauri::command]
pub async fn apple_calendar_disconnect(
    database: State<'_, SqlitePool>,
) -> Result<ProviderState, String> {
    let config = PROVIDER.disconnect(database.inner()).await?;
    Ok(state(config, Permission::current()))
}

#[cfg(target_os = "macos")]
mod native {
    //! Every call creates its own store: one created before access was granted
    //! keeps returning nothing, and stores must not cross threads.

    use std::{collections::HashMap, sync::mpsc};

    use block2::RcBlock;
    use objc2::{available, rc::Retained, runtime::Bool};
    use objc2_event_kit::{EKCalendar, EKEntityType, EKEvent, EKEventStatus, EKEventStore};
    use objc2_foundation::{NSArray, NSDate, NSError};

    use super::{AppleEvent, CalendarSummary};

    pub fn authorization_status() -> Option<isize> {
        // SAFETY: a class method without preconditions.
        Some(unsafe { EKEventStore::authorizationStatusForEntityType(EKEntityType::Event) }.0)
    }

    pub fn request_access() -> Result<(), String> {
        let (sender, receiver) = mpsc::channel();
        let completion = RcBlock::new(move |_granted: Bool, error: *mut NSError| {
            let _ = sender.send(error.is_null());
        });
        // SAFETY: the store and the block outlive the request, because this
        // waits for the completion, and each method exists where it is called.
        let store = unsafe { EKEventStore::new() };
        unsafe {
            if available!(macos = 14.0) {
                store.requestFullAccessToEventsWithCompletion(RcBlock::as_ptr(&completion));
            } else {
                #[allow(deprecated)]
                store.requestAccessToEntityType_completion(
                    EKEntityType::Event,
                    RcBlock::as_ptr(&completion),
                );
            }
        }
        match receiver.recv() {
            Ok(true) => Ok(()),
            _ => Err("macOS could not ask for calendar access. Try again.".to_owned()),
        }
    }

    pub fn calendars() -> Result<Vec<CalendarSummary>, String> {
        // SAFETY: plain property reads on objects owned by a live store.
        unsafe {
            let store = EKEventStore::new();
            let mut calendars = store
                .calendarsForEntityType(EKEntityType::Event)
                .iter()
                .map(|calendar| CalendarSummary {
                    id: calendar.calendarIdentifier().to_string(),
                    summary: calendar.title().to_string(),
                    description: calendar.source().map(|source| source.title().to_string()),
                    primary: false,
                })
                .collect::<Vec<_>>();
            calendars.sort_by(|left, right| {
                (&left.description, &left.summary).cmp(&(&right.description, &right.summary))
            });
            Ok(calendars)
        }
    }

    /// Occurrences between two instants, by calendar identifier.
    pub fn events(
        calendars: &[CalendarSummary],
        start: i64,
        end: i64,
    ) -> Result<HashMap<String, Vec<AppleEvent>>, String> {
        // SAFETY: as in `calendars`; the predicate comes from the same store.
        unsafe {
            let store = EKEventStore::new();
            let available = store.calendarsForEntityType(EKEntityType::Event);
            let selected = calendars
                .iter()
                .map(|wanted| {
                    available
                        .iter()
                        .find(|calendar| calendar.calendarIdentifier().to_string() == wanted.id)
                })
                .collect::<Option<Vec<Retained<EKCalendar>>>>()
                .ok_or_else(|| {
                    "A selected calendar is no longer on this Mac. Refresh calendars.".to_owned()
                })?;
            // An empty list would mean every calendar.
            if selected.is_empty() {
                return Ok(HashMap::new());
            }
            let predicate = store.predicateForEventsWithStartDate_endDate_calendars(
                &NSDate::dateWithTimeIntervalSince1970(start as f64),
                &NSDate::dateWithTimeIntervalSince1970(end as f64),
                Some(&NSArray::from_retained_slice(&selected)),
            );
            let mut events = HashMap::<String, Vec<AppleEvent>>::new();
            for event in store.eventsMatchingPredicate(&predicate).iter() {
                if let Some(calendar) = event.calendar() {
                    events
                        .entry(calendar.calendarIdentifier().to_string())
                        .or_default()
                        .push(convert(&event));
                }
            }
            Ok(events)
        }
    }

    /// # Safety
    /// The store of `event` must still exist.
    pub unsafe fn convert(event: &EKEvent) -> AppleEvent {
        let seconds = |date: Retained<NSDate>| date.timeIntervalSince1970().floor() as i64;
        unsafe {
            AppleEvent {
                external_id: event
                    .calendarItemExternalIdentifier()
                    .map(|id| id.to_string()),
                event_id: event.eventIdentifier().map(|id| id.to_string()),
                title: event.title().to_string(),
                start: seconds(event.startDate()),
                end: seconds(event.endDate()),
                all_day: event.isAllDay(),
                cancelled: event.status() == EKEventStatus::Canceled,
                recurring: event.hasRecurrenceRules() || event.isDetached(),
                occurrence: event.occurrenceDate().map(seconds),
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use std::collections::HashMap;

    use super::{AppleEvent, CalendarSummary, Permission};

    pub fn authorization_status() -> Option<isize> {
        None
    }

    pub fn request_access() -> Result<(), String> {
        Permission::Unsupported.require_full_access()
    }

    pub fn calendars() -> Result<Vec<CalendarSummary>, String> {
        Permission::Unsupported
            .require_full_access()
            .map(|()| Vec::new())
    }

    pub fn events(
        _calendars: &[CalendarSummary],
        _start: i64,
        _end: i64,
    ) -> Result<HashMap<String, Vec<AppleEvent>>, String> {
        Permission::Unsupported
            .require_full_access()
            .map(|()| HashMap::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::external_calendar::tests::{connected_pool, import_request, plan_lines};

    // 2026-12-24T19:00:00+09:00
    const START: i64 = 1_798_106_400;

    fn event(id: &str, title: &str, start: i64) -> AppleEvent {
        AppleEvent {
            external_id: Some(id.to_owned()),
            event_id: Some(format!("local-{id}")),
            title: title.to_owned(),
            start,
            end: start + 5_400,
            ..AppleEvent::default()
        }
    }

    fn calendar(id: &str, summary: &str) -> CalendarSummary {
        CalendarSummary {
            id: id.to_owned(),
            summary: summary.to_owned(),
            description: Some("iCloud".to_owned()),
            primary: false,
        }
    }

    fn plans(events: Vec<AppleEvent>) -> Vec<(String, String)> {
        let period = ImportPeriod::try_from(import_request()).unwrap();
        read(&calendar("home", "FrilDay"), events, &period)
            .changes
            .into_iter()
            .filter_map(|change| match change {
                ExternalEventChange::Upsert(event) => Some((
                    format!(
                        "{}#{}",
                        event.event_id,
                        event.occurrence_id.unwrap_or_default()
                    ),
                    format!(
                        "{} {} {} {}",
                        event.date_ymd,
                        event.start_minute.unwrap(),
                        event.planned_duration_minutes,
                        event.title
                    ),
                )),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn events_become_local_timed_plans() {
        let kept = plans(vec![
            event("a", " Rust ", START),
            AppleEvent {
                all_day: true,
                ..event("b", "Holiday", START)
            },
            AppleEvent {
                cancelled: true,
                ..event("c", "Cancelled", START)
            },
            AppleEvent {
                end: START + 13 * 3_600,
                ..event("d", "Too long", START)
            },
            event("e", " ", START),
        ]);
        assert_eq!(
            kept,
            [("a#".to_owned(), "2026-12-24 1140 90 Rust".to_owned())]
        );
    }

    #[test]
    fn a_moved_occurrence_keeps_the_identity_of_its_original_start() {
        let occurrence = |external: &str, start: i64, original: i64| AppleEvent {
            recurring: true,
            occurrence: Some(original),
            ..event(external, "Rust", start)
        };
        let day = 86_400;
        let before = plans(vec![
            occurrence("s", START, START),
            occurrence("s", START + day, START + day),
        ]);
        let after = plans(vec![
            occurrence("s", START, START),
            occurrence("s/RID=819799200", START + day + 7_200, START + day),
        ]);
        let ids =
            |plans: &[(String, String)]| plans.iter().map(|(id, _)| id.clone()).collect::<Vec<_>>();
        assert_eq!(
            ids(&before),
            ["s#2026-12-24T10:00:00Z", "s#2026-12-25T10:00:00Z"]
        );
        assert_eq!(ids(&after), ids(&before));
        assert_eq!(after[1].1, "2026-12-25 1260 90 Rust");
    }

    #[test]
    fn copies_and_missing_identifiers_are_tolerated() {
        let copy = AppleEvent {
            cancelled: true,
            ..event("a", "Rust", START)
        };
        let local = AppleEvent {
            external_id: Some(String::new()),
            ..event("b", "Local", START)
        };
        let nameless = AppleEvent {
            event_id: None,
            ..local.clone()
        };
        let kept = plans(vec![copy, event("a", "Rust", START), local, nameless]);
        let ids = kept.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>();
        assert_eq!(ids, ["a#", "local-b#"]);
    }

    #[test]
    fn a_missing_permission_is_an_error_and_never_an_empty_calendar() {
        let names = [None, Some(0), Some(1), Some(2), Some(3), Some(4), Some(9)]
            .map(|status| Permission::from_status(status).name());
        assert_eq!(
            names,
            [
                "unsupported",
                "notDetermined",
                "restricted",
                "denied",
                "fullAccess",
                "writeOnly",
                "restricted"
            ]
        );
        for permission in [
            Permission::Unsupported,
            Permission::NotDetermined,
            Permission::WriteOnly,
            Permission::Denied,
            Permission::Restricted,
        ] {
            assert!(permission.require_full_access().is_err());
            let config = ProviderConfig {
                auth_status: AuthStatus::Connected,
                ..ProviderConfig::default()
            };
            let state = state(config, permission);
            assert!(!state.connected && state.reauthorization_required);
            assert_eq!(state.supported, permission != Permission::Unsupported);
        }
        let state = state(ProviderConfig::default(), Permission::FullAccess);
        assert!(!state.connected && !state.reauthorization_required);
    }

    #[test]
    fn events_removed_from_the_mac_leave_unavailable_plans() {
        tauri::async_runtime::block_on(async {
            let pool = connected_pool(PROVIDER, &[calendar("home", "FrilDay")]).await;
            let period = ImportPeriod::try_from(import_request()).unwrap();
            for events in [
                vec![event("a", "Rust", START), event("b", "Go", START)],
                vec![event("a", "Rust", START + 3_600)],
            ] {
                PROVIDER
                    .store_events(
                        &pool,
                        ImportedCalendars {
                            selected_calendar_ids: vec!["home".to_owned()],
                            reads: vec![read(&calendar("home", "FrilDay"), events, &period)],
                            sync_states: HashMap::new(),
                        },
                    )
                    .await
                    .unwrap();
            }
            assert_eq!(
                plan_lines(&pool).await,
                [
                    "2026-12-24 19:00 90 Go (unavailable)",
                    "2026-12-24 20:00 90 Rust"
                ]
            );
        });
    }

    /// Reads properties of an event that is never saved, so this needs neither
    /// permission nor a calendar.
    #[cfg(target_os = "macos")]
    #[test]
    fn native_event_properties_are_converted() {
        use objc2_event_kit::{EKEvent, EKEventStore};
        use objc2_foundation::{NSDate, NSString};

        // SAFETY: the store outlives the event.
        let converted = unsafe {
            let store = EKEventStore::new();
            let event = EKEvent::eventWithEventStore(&store);
            event.setTitle(Some(&NSString::from_str("[frilday] 공부")));
            let date = |seconds| NSDate::dateWithTimeIntervalSince1970(seconds);
            event.setStartDate(Some(&date(START as f64)));
            event.setEndDate(Some(&date((START + 1_800) as f64)));
            native::convert(&event)
        };
        assert_eq!(converted.title, "[frilday] 공부");
        assert_eq!((converted.start, converted.end), (START, START + 1_800));
        assert!(!converted.all_day && !converted.cancelled && !converted.recurring);
    }
}
