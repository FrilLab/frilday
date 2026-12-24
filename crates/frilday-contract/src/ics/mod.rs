//! iCalendar (RFC 5545) events as Plans, for file import and CalDAV.
//!
//! All absolute times become the device's local time, so an imported Plan sits
//! on the day and hour the person will live it. Floating times are already
//! local. A zone is resolved from the VTIMEZONE in the file, then from UTC
//! names and the device's own zone; an event in any other zone is skipped.

mod import;
mod parse;
mod recurrence;

use std::collections::{BTreeMap, HashMap, HashSet};

use frilday_core::LocalDate;

pub use import::{
    commit_import, preview_import, IcsImportPreview, IcsImportRequest, IcsPreviewEvent, PROVIDER_ID,
};
pub use parse::{Document, MAX_BYTES};
pub use recurrence::Budget;

use parse::{Event, Observance, Property};
use recurrence::Rule;

use crate::{
    external_calendar::{
        planned_minutes, EventFilter, EventIdentity, ExternalEventChange, ExternalImportWindow,
        NormalizedExternalEvent, TimedEvent,
    },
    zone::{
        date_and_minute, date_from_days, start_of_day, LocalTimeZone, ZoneOffsets, DAY_SECONDS,
    },
};

/// Upper bound on Plans from one import.
pub const MAX_OCCURRENCES: usize = 5_000;
const MAX_STEPS: usize = 2_000_000;

impl Budget {
    pub const fn for_import() -> Self {
        Self::new(MAX_STEPS)
    }
}

/// Where events come from and which of them to keep.
#[derive(Debug, Clone, Copy)]
pub struct Selection<'a> {
    pub provider_id: &'a str,
    pub calendar_id: &'a str,
    pub calendar_name: &'a str,
    pub filter: EventFilter,
    pub window: ExternalImportWindow,
    pub local: &'a LocalTimeZone,
}

#[derive(Debug, Default)]
pub struct NormalizedEvents {
    pub events: Vec<NormalizedExternalEvent>,
    /// Events in the file that can never become Plans. Events that are only
    /// outside the window are not counted.
    pub skipped: usize,
}

/// Turn documents of one calendar into date-specific events with stable
/// identities. A CalDAV server sends one document for each event.
pub fn normalize<'a>(
    documents: impl IntoIterator<Item = &'a Document>,
    selection: Selection<'a>,
    budget: &mut Budget,
) -> Result<NormalizedEvents, String> {
    let nothing = HashMap::new();
    let mut normalizer = Normalizer {
        zones: Zones {
            described: &nothing,
            device: selection.local.offsets()?,
            device_id: selection.local.id.as_deref(),
            last_year: selection.window.end.year() + 2,
            resolved: HashMap::new(),
        },
        selection,
        budget,
        output: NormalizedEvents::default(),
    };
    for document in documents {
        normalizer.zones.described = &document.zones;
        normalizer.run(&document.events)?;
    }
    Ok(normalizer.output)
}

/// A point in time as the file states it, with the zone needed to repeat it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Moment {
    wall: i64,
    zone: Zone,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Zone {
    Utc,
    /// The device's clock, wherever it is.
    Floating,
    Named(String),
}

enum Written {
    Date(LocalDate),
    Moment(Moment),
}

struct Zones<'a> {
    described: &'a HashMap<String, Vec<Observance>>,
    device: ZoneOffsets,
    device_id: Option<&'a str>,
    last_year: i32,
    /// Results with the description they came from, because documents repeat
    /// the same zones and could describe one differently.
    resolved: HashMap<String, (Option<&'a Vec<Observance>>, Option<ZoneOffsets>)>,
}

impl Zones<'_> {
    fn offsets(&mut self, zone: &Zone, budget: &mut Budget) -> Result<Option<ZoneOffsets>, String> {
        let name = match zone {
            Zone::Utc => return Ok(Some(ZoneOffsets::utc())),
            Zone::Floating => return Ok(Some(self.device.clone())),
            Zone::Named(name) => name,
        };
        let description = self.described.get(name);
        if let Some((source, known)) = self.resolved.get(name) {
            if *source == description {
                return Ok(known.clone());
            }
        }
        let described = match description {
            Some(observances) => described_offsets(observances, self.last_year, budget)?,
            None => None,
        };
        let offsets = described.or_else(|| {
            if ["UTC", "Etc/UTC", "GMT", "Etc/GMT"].contains(&name.as_str()) {
                Some(ZoneOffsets::utc())
            } else if self.device_id == Some(name.as_str()) {
                Some(self.device.clone())
            } else {
                None
            }
        });
        self.resolved
            .insert(name.clone(), (description, offsets.clone()));
        Ok(offsets)
    }

    fn instant(&mut self, moment: &Moment, budget: &mut Budget) -> Result<Option<i64>, String> {
        Ok(self
            .offsets(&moment.zone, budget)?
            .map(|offsets| offsets.to_utc(moment.wall)))
    }
}

/// Transitions of a VTIMEZONE from its first rule until `last_year`.
fn described_offsets(
    observances: &[Observance],
    last_year: i32,
    budget: &mut Budget,
) -> Result<Option<ZoneOffsets>, String> {
    let Ok(end) = LocalDate::new(last_year, 12, 31) else {
        return Ok(None);
    };
    let mut transitions = Vec::new();
    let mut first: Option<(i64, i64)> = None;
    for observance in observances {
        let (Some(start), Some(before), Some(after)) = (
            wall_time(&observance.start),
            observance.offset_from,
            observance.offset_to,
        ) else {
            return Ok(None);
        };
        let mut onsets = vec![start];
        for rule in &observance.rules {
            let Some(rule) = Rule::parse(rule) else {
                return Ok(None);
            };
            let until = match rule.until.as_deref() {
                None => None,
                Some(until) => match until_wall(until, |utc| utc + before) {
                    Some(until) => Some(until),
                    None => return Ok(None),
                },
            };
            onsets.extend(rule.expand(start, until, start, start_of_day(end), budget)?);
        }
        for dates in &observance.extra_dates {
            onsets.extend(dates.value.split(',').filter_map(wall_time));
        }
        if first.is_none_or(|(earliest, _)| start - before < earliest) {
            first = Some((start - before, before));
        }
        transitions.extend(onsets.into_iter().map(|onset| (onset - before, after)));
    }
    transitions.sort_unstable();
    transitions.dedup();
    Ok(first.map(|(_, initial)| ZoneOffsets::from_transitions(initial, transitions)))
}

struct Normalizer<'a, 'b> {
    zones: Zones<'a>,
    selection: Selection<'a>,
    budget: &'b mut Budget,
    output: NormalizedEvents,
}

/// One event whose own fields are readable and accepted by the convention.
struct Accepted {
    start: Moment,
    offsets: ZoneOffsets,
    duration_seconds: i64,
}

impl Normalizer<'_, '_> {
    fn run(&mut self, events: &[Event]) -> Result<(), String> {
        // A changed occurrence is its own event and replaces the one its
        // series would produce. Repeated revisions keep only the newest.
        let mut series = BTreeMap::<&str, &Event>::new();
        let mut changed = BTreeMap::<(&str, String), &Event>::new();
        for event in events {
            if event.uid.is_empty() {
                self.output.skipped += 1;
                continue;
            }
            if event.recurrence_id.is_none() {
                newest(&mut series, event.uid.as_str(), event);
            } else if let Some(key) = self.occurrence_id(event)? {
                newest(&mut changed, (event.uid.as_str(), key), event);
            } else {
                self.output.skipped += 1;
            }
        }
        for event in series.values() {
            match self.accept(event)? {
                Some(accepted) if is_recurring(event) => {
                    self.series(event, &accepted, &changed)?;
                }
                Some(accepted) => self.emit(event, &accepted, accepted.start.wall, None)?,
                None => self.output.skipped += 1,
            }
        }
        for ((_, key), event) in &changed {
            match self.accept(event)? {
                Some(accepted) => {
                    self.emit(event, &accepted, accepted.start.wall, Some(key.clone()))?;
                }
                None => self.output.skipped += 1,
            }
        }
        Ok(())
    }

    fn accept(&mut self, event: &Event) -> Result<Option<Accepted>, String> {
        let title = crate::external_calendar::plan_title(
            &event.summary,
            self.selection.calendar_name,
            self.selection.filter,
        );
        if event.cancelled || title.is_none() {
            return Ok(None);
        }
        let Some(Written::Moment(start)) = event.start.as_ref().and_then(written) else {
            return Ok(None);
        };
        let Some(offsets) = self.zones.offsets(&start.zone, self.budget)? else {
            return Ok(None);
        };
        let duration = match (&event.end, &event.duration) {
            (Some(end), _) => match written(end) {
                Some(Written::Moment(end)) => self
                    .zones
                    .instant(&end, self.budget)?
                    .map(|end| end - offsets.to_utc(start.wall)),
                _ => None,
            },
            (None, Some(duration)) => duration_seconds(duration),
            (None, None) => None,
        };
        Ok(duration
            .filter(|seconds| planned_minutes(*seconds).is_some())
            .map(|duration_seconds| Accepted {
                start,
                offsets,
                duration_seconds,
            }))
    }

    fn series(
        &mut self,
        event: &Event,
        accepted: &Accepted,
        changed: &BTreeMap<(&str, String), &Event>,
    ) -> Result<(), String> {
        let Accepted { start, offsets, .. } = accepted;
        // Zones differ by at most a day; the exact date is checked on output.
        let from = start_of_day(self.selection.window.start) - 2 * DAY_SECONDS;
        let to = start_of_day(self.selection.window.end) + 3 * DAY_SECONDS;
        let mut occurrences = std::collections::BTreeSet::new();
        if event.rules.is_empty() {
            occurrences.insert(start.wall);
        }
        for rule in &event.rules {
            let parsed = Rule::parse(rule).and_then(|rule| {
                let until = match rule.until.as_deref() {
                    Some(until) => Some(until_wall(until, |utc| offsets.to_wall(utc))?),
                    None => None,
                };
                Some((rule, until))
            });
            let Some((rule, until)) = parsed else {
                self.output.skipped += 1;
                return Ok(());
            };
            occurrences.extend(rule.expand(start.wall, until, from, to, self.budget)?);
        }
        for dates in &event.extra_dates {
            for moment in moments(dates) {
                match moment {
                    Some(Written::Moment(moment)) => {
                        if let Some(utc) = self.zones.instant(&moment, self.budget)? {
                            occurrences.insert(offsets.to_wall(utc));
                        }
                    }
                    // A period has its own length, which a Plan of this
                    // series would get wrong.
                    _ => self.output.skipped += 1,
                }
            }
        }

        let mut excluded = HashSet::new();
        let mut excluded_days = HashSet::new();
        for dates in &event.excluded_dates {
            for moment in moments(dates).flatten() {
                match moment {
                    Written::Date(date) => {
                        excluded_days.insert(date);
                    }
                    Written::Moment(moment) => {
                        excluded.extend(self.key(&moment)?);
                    }
                }
            }
        }
        // Two wall times can be one instant when a clock change skips an hour.
        let mut emitted = HashSet::new();
        for wall in occurrences {
            if !(from..=to).contains(&wall) {
                continue;
            }
            let day = date_from_days(wall.div_euclid(DAY_SECONDS));
            let Some(key) = self.key(&Moment {
                wall,
                zone: start.zone.clone(),
            })?
            else {
                continue;
            };
            let replaced = changed.contains_key(&(event.uid.as_str(), key.clone()));
            if !replaced
                && !excluded.contains(&key)
                && emitted.insert(key.clone())
                && !day.is_some_and(|day| excluded_days.contains(&day))
            {
                self.emit(event, accepted, wall, Some(key))?;
            }
        }
        Ok(())
    }

    fn emit(
        &mut self,
        event: &Event,
        accepted: &Accepted,
        wall: i64,
        occurrence_id: Option<String>,
    ) -> Result<(), String> {
        let local = self.zones.device.to_wall(accepted.offsets.to_utc(wall));
        let Some((start_date, start_minute)) = date_and_minute(local) else {
            return Ok(());
        };
        let change = ExternalEventChange::from_event(
            EventIdentity {
                provider_id: self.selection.provider_id.to_owned(),
                calendar_id: self.selection.calendar_id.to_owned(),
                event_id: event.uid.clone(),
                occurrence_id,
            },
            Some(TimedEvent {
                title: &event.summary,
                start_date,
                start_minute,
                duration_seconds: accepted.duration_seconds,
            }),
            self.selection.calendar_name,
            self.selection.filter,
        );
        if let ExternalEventChange::Upsert(event) = change.within(self.selection.window) {
            if self.output.events.len() >= MAX_OCCURRENCES {
                return Err(too_many_events());
            }
            self.output.events.push(event);
        }
        Ok(())
    }

    /// Which occurrence a changed event replaces.
    fn occurrence_id(&mut self, event: &Event) -> Result<Option<String>, String> {
        match event.recurrence_id.as_ref().and_then(written) {
            Some(Written::Moment(moment)) => self.key(&moment),
            _ => Ok(None),
        }
    }

    /// The original start, written the same way however the file states it. A
    /// floating time keeps its own form so travel does not change identities.
    fn key(&mut self, moment: &Moment) -> Result<Option<String>, String> {
        if moment.zone == Zone::Floating {
            return Ok(compact(moment.wall));
        }
        Ok(self
            .zones
            .instant(moment, self.budget)?
            .and_then(compact)
            .map(|key| key + "Z"))
    }
}

pub(crate) fn too_many_events() -> String {
    format!("More than {MAX_OCCURRENCES} events match. Choose a shorter period")
}

fn is_recurring(event: &Event) -> bool {
    !event.rules.is_empty() || !event.extra_dates.is_empty()
}

fn newest<'a, K: Ord>(events: &mut BTreeMap<K, &'a Event>, key: K, event: &'a Event) {
    let kept = events.entry(key).or_insert(event);
    if event.sequence >= kept.sequence {
        *kept = event;
    }
}

fn written(property: &Property) -> Option<Written> {
    written_value(property, property.value.trim())
}

fn moments(property: &Property) -> impl Iterator<Item = Option<Written>> + '_ {
    property
        .value
        .split(',')
        .map(|value| written_value(property, value.trim()))
}

fn written_value(property: &Property, value: &str) -> Option<Written> {
    if value.len() == 8 {
        return compact_date(value).map(Written::Date);
    }
    let (wall, zone) = match value.strip_suffix(['Z', 'z']) {
        Some(value) => (wall_time(value)?, Zone::Utc),
        None => (
            wall_time(value)?,
            property
                .parameter("TZID")
                .map_or(Zone::Floating, |name| Zone::Named(name.to_owned())),
        ),
    };
    Some(Written::Moment(Moment { wall, zone }))
}

fn digits(value: &str) -> Option<u32> {
    value
        .bytes()
        .all(|byte| byte.is_ascii_digit())
        .then(|| value.parse().ok())?
}

fn compact_date(value: &str) -> Option<LocalDate> {
    LocalDate::new(
        i32::try_from(digits(value.get(..4)?)?).ok()?,
        u8::try_from(digits(value.get(4..6)?)?).ok()?,
        u8::try_from(digits(value.get(6..)?)?).ok()?,
    )
    .ok()
}

/// `YYYYMMDDTHHMMSS` as seconds on its own clock.
fn wall_time(value: &str) -> Option<i64> {
    let (date, time) = value.trim().split_once(['T', 't'])?;
    if date.len() != 8 || time.len() != 6 {
        return None;
    }
    let date = compact_date(date)?;
    let part = |from: usize| digits(time.get(from..from + 2)?).map(i64::from);
    let (hour, minute, second) = (part(0)?, part(2)?, part(4)?);
    (hour < 24 && minute < 60 && second <= 60)
        .then(|| start_of_day(date) + hour * 3_600 + minute * 60 + second.min(59))
}

fn compact(wall: i64) -> Option<String> {
    let (date, minute) = date_and_minute(wall)?;
    Some(format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}",
        date.year(),
        date.month(),
        date.day(),
        minute / 60,
        minute % 60,
        wall.rem_euclid(60)
    ))
}

/// UNTIL is a date, a wall time, or UTC converted by the caller.
fn until_wall(value: &str, from_utc: impl Fn(i64) -> i64) -> Option<i64> {
    let value = value.trim();
    if value.len() == 8 {
        return Some(start_of_day(compact_date(value)?) + DAY_SECONDS - 1);
    }
    match value.strip_suffix(['Z', 'z']) {
        Some(value) => wall_time(value).map(from_utc),
        None => wall_time(value),
    }
}

/// `P1W`, `PT1H30M` and similar. Negative or malformed lengths are rejected.
fn duration_seconds(value: &str) -> Option<i64> {
    let value = value.trim().to_ascii_uppercase();
    let value = value
        .strip_prefix('+')
        .unwrap_or(&value)
        .strip_prefix('P')?;
    let mut total = 0_i64;
    let mut number = String::new();
    let mut in_time = false;
    for character in value.chars() {
        let unit = match character {
            '0'..='9' => {
                number.push(character);
                continue;
            }
            'T' if number.is_empty() && !in_time => {
                in_time = true;
                continue;
            }
            'W' if !in_time => 7 * DAY_SECONDS,
            'D' if !in_time => DAY_SECONDS,
            'H' if in_time => 3_600,
            'M' if in_time => 60,
            'S' if in_time => 1,
            _ => return None,
        };
        let amount = std::mem::take(&mut number).parse::<i64>().ok()?;
        total = total.checked_add(amount.checked_mul(unit)?)?;
    }
    number.is_empty().then_some(total)
}
