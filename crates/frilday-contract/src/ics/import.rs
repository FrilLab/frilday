//! Preview and commit of one calendar file.

use serde::{Deserialize, Serialize};

use super::{normalize, Budget, Document, NormalizedEvents, Selection};
use crate::{
    external_calendar::{
        reconcile_calendar_reads, CalendarRead, EventFilter, ExternalEventChange,
        ExternalImportWindow, ExternalPlanUpdate,
    },
    records::{AppData, PlanRecord},
    zone::LocalTimeZone,
};

pub const PROVIDER_ID: &str = "ics";
const SAMPLE_SIZE: usize = 5;
const MAX_CALENDAR_ID_CHARACTERS: usize = 64;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IcsImportRequest {
    pub contents: String,
    #[serde(default)]
    pub file_name: Option<String>,
    /// Empty or absent to use the suggestion from the file.
    #[serde(default)]
    pub calendar_id: Option<String>,
    #[serde(default)]
    pub filter_mode: EventFilter,
    pub start_ymd: String,
    pub end_ymd: String,
    pub local_time_zone: LocalTimeZone,
}

/// What an import does, computed the same way before and while doing it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IcsImportPreview {
    pub calendar_name: Option<String>,
    pub calendar_id: String,
    /// Whether Plans were already imported under this source.
    pub calendar_exists: bool,
    pub to_add: usize,
    pub to_update: usize,
    pub to_mark_unavailable: usize,
    pub preserved_with_history: usize,
    pub skipped: usize,
    pub matching: usize,
    pub sample: Vec<IcsPreviewEvent>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IcsPreviewEvent {
    pub title: String,
    pub date_ymd: String,
    pub start_minute: Option<u16>,
    pub planned_duration_minutes: u32,
}

pub fn preview_import(
    data: &AppData,
    request: &IcsImportRequest,
) -> Result<IcsImportPreview, String> {
    prepare(data, request).map(|(_, preview)| preview)
}

/// Plans to store in one transaction, and the final counts. The file is
/// checked again, so a commit never depends on an earlier preview.
pub fn commit_import(
    data: &AppData,
    request: &IcsImportRequest,
) -> Result<(Vec<PlanRecord>, IcsImportPreview), String> {
    prepare(data, request).map(|(update, preview)| (update.changed, preview))
}

fn prepare(
    data: &AppData,
    request: &IcsImportRequest,
) -> Result<(ExternalPlanUpdate, IcsImportPreview), String> {
    let window = ExternalImportWindow::parse(&request.start_ymd, &request.end_ymd)
        .map_err(|error| error.to_string())?;
    let document = Document::parse(&request.contents)?;
    let calendar_id = request
        .calendar_id
        .as_deref()
        .and_then(source_key)
        .or_else(|| document.name.as_deref().and_then(source_key))
        .or_else(|| request.file_name.as_deref().and_then(file_key))
        .unwrap_or_else(|| "calendar".to_owned());
    let NormalizedEvents {
        mut events,
        skipped,
    } = normalize(
        [&document],
        Selection {
            provider_id: PROVIDER_ID,
            calendar_id: &calendar_id,
            calendar_name: document.name.as_deref().unwrap_or_default(),
            filter: request.filter_mode,
            window,
            local: &request.local_time_zone,
        },
        &mut Budget::for_import(),
    )?;
    events.sort_by(|left, right| {
        (&left.date_ymd, left.start_minute, &left.title).cmp(&(
            &right.date_ymd,
            right.start_minute,
            &right.title,
        ))
    });
    let sample = events
        .iter()
        .take(SAMPLE_SIZE)
        .map(|event| IcsPreviewEvent {
            title: event.title.clone(),
            date_ymd: event.date_ymd.clone(),
            start_minute: event.start_minute,
            planned_duration_minutes: event.planned_duration_minutes,
        })
        .collect();
    let matching = events.len();
    let update = reconcile_calendar_reads(
        data,
        PROVIDER_ID,
        &[CalendarRead {
            calendar_id: calendar_id.clone(),
            changes: events
                .into_iter()
                .map(ExternalEventChange::Upsert)
                .collect(),
            window,
            complete: true,
        }],
    )?;
    let preview = IcsImportPreview {
        calendar_name: document.name,
        calendar_exists: data.plans.iter().any(|plan| {
            plan.source.provider_id.as_deref() == Some(PROVIDER_ID)
                && plan.source.calendar_id.as_deref() == Some(calendar_id.as_str())
        }),
        calendar_id,
        to_add: update.added,
        to_update: update.updated,
        to_mark_unavailable: update.made_unavailable,
        preserved_with_history: update.preserved_with_history,
        skipped,
        matching,
        sample,
    };
    Ok((update, preview))
}

/// A readable key that survives re-exporting: letters and digits in any
/// script, joined by hyphens.
fn source_key(name: &str) -> Option<String> {
    let mut key = String::new();
    for character in name.chars().flat_map(char::to_lowercase) {
        if character.is_alphanumeric() {
            key.push(character);
        } else if !key.is_empty() && !key.ends_with('-') {
            key.push('-');
        }
    }
    let key = key
        .chars()
        .take(MAX_CALENDAR_ID_CHARACTERS)
        .collect::<String>();
    let key = key.trim_end_matches('-');
    (!key.is_empty()).then(|| key.to_owned())
}

fn file_key(file_name: &str) -> Option<String> {
    source_key(
        file_name
            .rsplit_once('.')
            .map_or(file_name, |(stem, _)| stem),
    )
}
