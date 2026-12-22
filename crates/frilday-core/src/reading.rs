use std::{collections::BTreeSet, fmt};

use crate::{
    date::{LocalDate, Weekday},
    ids::ReadingItemId,
    time::Timestamp,
};

const MAX_TITLE_CHARS: usize = 200;
const MAX_SOURCE_CHARS: usize = 500;
const MAX_PASSAGE_CHARS: usize = 20_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadingError {
    EmptyPassage,
    PassageTooLong,
    TitleTooLong,
    SourceTooLong,
    EmptyWeekdaySchedule,
    InvalidScheduledTime,
    NotScheduledOnDate,
    DuplicateItemId,
    TooManyItems,
}

impl fmt::Display for ReadingError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::EmptyPassage => "reading text must not be empty",
            Self::PassageTooLong => "reading text exceeds the supported length",
            Self::TitleTooLong => "reading title exceeds the supported length",
            Self::SourceTooLong => "reading source exceeds the supported length",
            Self::EmptyWeekdaySchedule => "a selected-weekday schedule needs at least one day",
            Self::InvalidScheduledTime => "reading time must be within the local day",
            Self::NotScheduledOnDate => "reading item is not scheduled on this date",
            Self::DuplicateItemId => "reading order contains a duplicate item",
            Self::TooManyItems => "reading order exceeds the supported item count",
        })
    }
}

impl std::error::Error for ReadingError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadingSchedule {
    Daily,
    Weekdays(Vec<Weekday>),
}

impl ReadingSchedule {
    pub fn weekdays(days: impl IntoIterator<Item = Weekday>) -> Result<Self, ReadingError> {
        let days = days.into_iter().collect::<BTreeSet<_>>();
        if days.is_empty() {
            return Err(ReadingError::EmptyWeekdaySchedule);
        }
        Ok(Self::Weekdays(days.into_iter().collect()))
    }

    pub fn is_scheduled_on(&self, date: LocalDate) -> bool {
        match self {
            Self::Daily => true,
            Self::Weekdays(days) => days.contains(&date.weekday()),
        }
    }

    pub fn weekdays_list(&self) -> &[Weekday] {
        match self {
            Self::Daily => &[],
            Self::Weekdays(days) => days,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadingItem {
    id: ReadingItemId,
    title: Option<String>,
    source: Option<String>,
    original_text: String,
    translation: Option<String>,
    schedule: ReadingSchedule,
    scheduled_minutes_after_midnight: Option<u16>,
    position: u32,
    archived: bool,
    created_at: Timestamp,
    updated_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadingItemInput {
    pub id: ReadingItemId,
    pub title: Option<String>,
    pub source: Option<String>,
    pub original_text: String,
    pub translation: Option<String>,
    pub schedule: ReadingSchedule,
    pub scheduled_minutes_after_midnight: Option<u16>,
    pub position: u32,
    pub archived: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

impl ReadingItem {
    pub fn new(input: ReadingItemInput) -> Result<Self, ReadingError> {
        let title = normalize_optional(input.title);
        let source = normalize_optional(input.source);
        let translation = normalize_optional(input.translation);
        let original_text = input.original_text.trim().to_owned();

        if original_text.is_empty() {
            return Err(ReadingError::EmptyPassage);
        }
        if original_text.chars().count() > MAX_PASSAGE_CHARS
            || translation
                .as_ref()
                .is_some_and(|value| value.chars().count() > MAX_PASSAGE_CHARS)
        {
            return Err(ReadingError::PassageTooLong);
        }
        if title
            .as_ref()
            .is_some_and(|value| value.chars().count() > MAX_TITLE_CHARS)
        {
            return Err(ReadingError::TitleTooLong);
        }
        if source
            .as_ref()
            .is_some_and(|value| value.chars().count() > MAX_SOURCE_CHARS)
        {
            return Err(ReadingError::SourceTooLong);
        }
        if input
            .scheduled_minutes_after_midnight
            .is_some_and(|minutes| minutes >= 24 * 60)
        {
            return Err(ReadingError::InvalidScheduledTime);
        }

        let schedule = match input.schedule {
            ReadingSchedule::Daily => ReadingSchedule::Daily,
            ReadingSchedule::Weekdays(days) => ReadingSchedule::weekdays(days)?,
        };

        Ok(Self {
            id: input.id,
            title,
            source,
            original_text,
            translation,
            schedule,
            scheduled_minutes_after_midnight: input.scheduled_minutes_after_midnight,
            position: input.position,
            archived: input.archived,
            created_at: input.created_at,
            updated_at: input.updated_at,
        })
    }

    pub fn id(&self) -> &ReadingItemId {
        &self.id
    }
    pub fn title(&self) -> Option<&str> {
        self.title.as_deref()
    }
    pub fn source(&self) -> Option<&str> {
        self.source.as_deref()
    }
    pub fn original_text(&self) -> &str {
        &self.original_text
    }
    pub fn translation(&self) -> Option<&str> {
        self.translation.as_deref()
    }
    pub fn schedule(&self) -> &ReadingSchedule {
        &self.schedule
    }
    pub const fn scheduled_minutes_after_midnight(&self) -> Option<u16> {
        self.scheduled_minutes_after_midnight
    }
    pub const fn position(&self) -> u32 {
        self.position
    }
    pub const fn is_archived(&self) -> bool {
        self.archived
    }
    pub const fn created_at(&self) -> Timestamp {
        self.created_at
    }
    pub const fn updated_at(&self) -> Timestamp {
        self.updated_at
    }

    pub fn is_scheduled_on(&self, date: LocalDate) -> bool {
        !self.archived && self.schedule.is_scheduled_on(date)
    }

    pub fn with_archive_state(&self, archived: bool, updated_at: Timestamp) -> Self {
        let mut next = self.clone();
        next.archived = archived;
        next.updated_at = updated_at;
        next
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadingAcknowledgement {
    item_id: ReadingItemId,
    date: LocalDate,
    read_at: Option<Timestamp>,
}

impl ReadingAcknowledgement {
    pub fn new(item_id: ReadingItemId, date: LocalDate, read_at: Option<Timestamp>) -> Self {
        Self {
            item_id,
            date,
            read_at,
        }
    }

    pub fn item_id(&self) -> &ReadingItemId {
        &self.item_id
    }
    pub const fn date(&self) -> LocalDate {
        self.date
    }
    pub const fn read_at(&self) -> Option<Timestamp> {
        self.read_at
    }
    pub const fn is_read(&self) -> bool {
        self.read_at.is_some()
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ReadingDue<'a> {
    pub item: &'a ReadingItem,
    pub is_read: bool,
}

pub fn reading_due_on_date<'a>(
    items: &'a [ReadingItem],
    acknowledgements: &[ReadingAcknowledgement],
    date: LocalDate,
) -> Vec<ReadingDue<'a>> {
    let mut due = items
        .iter()
        .filter(|item| item.is_scheduled_on(date))
        .map(|item| ReadingDue {
            item,
            is_read: acknowledgements
                .iter()
                .any(|ack| ack.item_id == item.id && ack.date == date && ack.is_read()),
        })
        .collect::<Vec<_>>();
    due.sort_by(|left, right| {
        left.item
            .position
            .cmp(&right.item.position)
            .then_with(|| left.item.id.cmp(&right.item.id))
    });
    due
}

pub fn set_reading_status(
    item: &ReadingItem,
    existing: Option<&ReadingAcknowledgement>,
    date: LocalDate,
    is_read: bool,
    read_at: Timestamp,
) -> Result<Option<ReadingAcknowledgement>, ReadingError> {
    if item.is_archived() || !item.schedule.is_scheduled_on(date) {
        return Err(ReadingError::NotScheduledOnDate);
    }
    if is_read {
        let acknowledged_at = existing
            .filter(|ack| ack.item_id == item.id && ack.date == date)
            .and_then(|ack| ack.read_at)
            .unwrap_or(read_at);
        return Ok(Some(ReadingAcknowledgement::new(
            item.id.clone(),
            date,
            Some(acknowledged_at),
        )));
    }
    Ok(existing
        .filter(|ack| ack.item_id == item.id && ack.date == date)
        .map(|_| ReadingAcknowledgement::new(item.id.clone(), date, None)))
}

pub fn reindex_reading_items(
    item_ids: &[ReadingItemId],
) -> Result<Vec<(ReadingItemId, u32)>, ReadingError> {
    let mut seen = BTreeSet::new();
    item_ids
        .iter()
        .enumerate()
        .map(|(position, id)| {
            if !seen.insert(id.clone()) {
                return Err(ReadingError::DuplicateItemId);
            }
            let position = u32::try_from(position).map_err(|_| ReadingError::TooManyItems)?;
            Ok((id.clone(), position))
        })
        .collect()
}

fn normalize_optional(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, schedule: ReadingSchedule, position: u32, archived: bool) -> ReadingItem {
        ReadingItem::new(ReadingItemInput {
            id: ReadingItemId::new(id).unwrap(),
            title: Some("  Pause  ".to_owned()),
            source: None,
            original_text: "  Take one steady breath.  ".to_owned(),
            translation: None,
            schedule,
            scheduled_minutes_after_midnight: None,
            position,
            archived,
            created_at: Timestamp::from_unix_seconds(100),
            updated_at: Timestamp::from_unix_seconds(100),
        })
        .unwrap()
    }

    #[test]
    fn daily_and_selected_weekday_recurrence_use_local_date_weekday() {
        let daily = item("daily", ReadingSchedule::Daily, 0, false);
        let weekdays = item(
            "weekdays",
            ReadingSchedule::weekdays([Weekday::Mon, Weekday::Wed]).unwrap(),
            1,
            false,
        );

        assert!(daily.is_scheduled_on(LocalDate::parse("2026-01-06").unwrap()));
        assert!(weekdays.is_scheduled_on(LocalDate::parse("2026-01-05").unwrap()));
        assert!(weekdays.is_scheduled_on(LocalDate::parse("2026-01-07").unwrap()));
        assert!(!weekdays.is_scheduled_on(LocalDate::parse("2026-01-06").unwrap()));
        assert!(
            !item("archived", ReadingSchedule::Daily, 2, true)
                .is_scheduled_on(LocalDate::parse("2026-01-06").unwrap())
        );
    }

    #[test]
    fn acknowledgement_identity_is_idempotent_and_unmarking_does_not_create_time() {
        let item = item("reading-1", ReadingSchedule::Daily, 0, false);
        let date = LocalDate::parse("2026-01-06").unwrap();
        let first_read_at = Timestamp::from_unix_seconds(200);
        let first = set_reading_status(&item, None, date, true, first_read_at)
            .unwrap()
            .unwrap();
        let repeated = set_reading_status(
            &item,
            Some(&first),
            date,
            true,
            Timestamp::from_unix_seconds(300),
        )
        .unwrap()
        .unwrap();

        assert_eq!(first, repeated);
        let unread = set_reading_status(&item, Some(&first), date, false, first_read_at)
            .unwrap()
            .unwrap();
        assert!(!unread.is_read());
        assert!(
            set_reading_status(&item, None, date, false, first_read_at)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn today_projection_orders_due_items_and_excludes_archived_or_wrong_days() {
        let date = LocalDate::parse("2026-01-05").unwrap();
        let items = vec![
            item("later", ReadingSchedule::Daily, 5, false),
            item(
                "not-today",
                ReadingSchedule::weekdays([Weekday::Tue]).unwrap(),
                0,
                false,
            ),
            item("archived", ReadingSchedule::Daily, 0, true),
            item("first", ReadingSchedule::Daily, 1, false),
        ];
        let acknowledgements = vec![ReadingAcknowledgement::new(
            ReadingItemId::new("first").unwrap(),
            date,
            Some(Timestamp::from_unix_seconds(200)),
        )];

        let due = reading_due_on_date(&items, &acknowledgements, date);
        assert_eq!(due.len(), 2);
        assert_eq!(due[0].item.id().as_str(), "first");
        assert!(due[0].is_read);
        assert_eq!(due[1].item.id().as_str(), "later");
        assert!(!due[1].is_read);
    }

    #[test]
    fn schedule_and_text_validation_rejects_invalid_values_and_normalizes_days() {
        assert_eq!(
            ReadingSchedule::weekdays(std::iter::empty()),
            Err(ReadingError::EmptyWeekdaySchedule)
        );
        assert_eq!(
            ReadingSchedule::weekdays([Weekday::Fri, Weekday::Mon, Weekday::Fri]).unwrap(),
            ReadingSchedule::Weekdays(vec![Weekday::Mon, Weekday::Fri])
        );
        assert_eq!(
            ReadingItem::new(ReadingItemInput {
                id: ReadingItemId::new("x").unwrap(),
                title: None,
                source: None,
                original_text: "  ".to_owned(),
                translation: None,
                schedule: ReadingSchedule::Daily,
                scheduled_minutes_after_midnight: None,
                position: 0,
                archived: false,
                created_at: Timestamp::from_unix_seconds(0),
                updated_at: Timestamp::from_unix_seconds(0),
            }),
            Err(ReadingError::EmptyPassage)
        );
    }

    #[test]
    fn reorder_assigns_unique_stable_positions() {
        let ids = vec![
            ReadingItemId::new("b").unwrap(),
            ReadingItemId::new("a").unwrap(),
        ];
        let indexed = reindex_reading_items(&ids).unwrap();
        assert_eq!(indexed[0], (ids[0].clone(), 0));
        assert_eq!(indexed[1], (ids[1].clone(), 1));
        assert_eq!(
            reindex_reading_items(&[ids[0].clone(), ids[0].clone()]),
            Err(ReadingError::DuplicateItemId)
        );
    }
}
