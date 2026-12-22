use std::fmt;

use crate::{date::LocalDate, ids::JournalEntryId, time::Timestamp};

const MAX_TEXT_CHARS: usize = 20_000;
const MAX_ASSOCIATION_ID_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JournalError {
    EmptyText,
    TextTooLong,
    InvalidAssociation,
}

impl fmt::Display for JournalError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::EmptyText => "journal entry must not be empty",
            Self::TextTooLong => "journal entry exceeds the supported length",
            Self::InvalidAssociation => "journal association is invalid",
        })
    }
}

impl std::error::Error for JournalError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JournalEntry {
    id: JournalEntryId,
    date: LocalDate,
    text: String,
    routine_id: Option<String>,
    plan_id: Option<String>,
    session_id: Option<String>,
    created_at: Timestamp,
    updated_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JournalEntryInput {
    pub id: JournalEntryId,
    pub date: LocalDate,
    pub text: String,
    pub routine_id: Option<String>,
    pub plan_id: Option<String>,
    pub session_id: Option<String>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

impl JournalEntry {
    pub fn new(input: JournalEntryInput) -> Result<Self, JournalError> {
        let text = input.text.trim().to_owned();
        if text.is_empty() {
            return Err(JournalError::EmptyText);
        }
        if text.chars().count() > MAX_TEXT_CHARS {
            return Err(JournalError::TextTooLong);
        }
        let routine_id = normalize_association(input.routine_id)?;
        let plan_id = normalize_association(input.plan_id)?;
        let session_id = normalize_association(input.session_id)?;
        Ok(Self {
            id: input.id,
            date: input.date,
            text,
            routine_id,
            plan_id,
            session_id,
            created_at: input.created_at,
            updated_at: input.updated_at,
        })
    }

    pub fn id(&self) -> &JournalEntryId {
        &self.id
    }
    pub const fn date(&self) -> LocalDate {
        self.date
    }
    pub fn text(&self) -> &str {
        &self.text
    }
    pub fn routine_id(&self) -> Option<&str> {
        self.routine_id.as_deref()
    }
    pub fn plan_id(&self) -> Option<&str> {
        self.plan_id.as_deref()
    }
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }
    pub const fn created_at(&self) -> Timestamp {
        self.created_at
    }
    pub const fn updated_at(&self) -> Timestamp {
        self.updated_at
    }
}

fn normalize_association(value: Option<String>) -> Result<Option<String>, JournalError> {
    let value = value
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if value
        .as_ref()
        .is_some_and(|value| value.chars().count() > MAX_ASSOCIATION_ID_CHARS)
    {
        return Err(JournalError::InvalidAssociation);
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(text: &str) -> JournalEntry {
        JournalEntry::new(JournalEntryInput {
            id: JournalEntryId::new("journal-1").unwrap(),
            date: LocalDate::parse("2026-01-05").unwrap(),
            text: text.to_owned(),
            routine_id: Some(" routine-1 ".to_owned()),
            plan_id: Some("plan-1".to_owned()),
            session_id: Some("session-1".to_owned()),
            created_at: Timestamp::from_unix_millis(1_000),
            updated_at: Timestamp::from_unix_millis(1_000),
        })
        .unwrap()
    }

    #[test]
    fn trims_entry_text_and_keeps_optional_links_as_opaque_ids() {
        let entry = entry("  A useful note.  ");
        assert_eq!(entry.text(), "A useful note.");
        assert_eq!(entry.routine_id(), Some("routine-1"));
        assert_eq!(entry.plan_id(), Some("plan-1"));
        assert_eq!(entry.session_id(), Some("session-1"));
        assert_eq!(entry.date().to_string(), "2026-01-05");
    }

    #[test]
    fn rejects_empty_or_oversized_text_and_associations() {
        assert_eq!(
            JournalEntry::new(JournalEntryInput {
                id: JournalEntryId::new("journal-empty").unwrap(),
                date: LocalDate::parse("2026-01-05").unwrap(),
                text: "  ".to_owned(),
                routine_id: None,
                plan_id: None,
                session_id: None,
                created_at: Timestamp::from_unix_millis(1),
                updated_at: Timestamp::from_unix_millis(1),
            })
            .unwrap_err(),
            JournalError::EmptyText,
        );
        assert_eq!(
            JournalEntry::new(JournalEntryInput {
                id: JournalEntryId::new("journal-long").unwrap(),
                date: LocalDate::parse("2026-01-05").unwrap(),
                text: "x".repeat(MAX_TEXT_CHARS + 1),
                routine_id: None,
                plan_id: None,
                session_id: None,
                created_at: Timestamp::from_unix_millis(1),
                updated_at: Timestamp::from_unix_millis(1),
            })
            .unwrap_err(),
            JournalError::TextTooLong,
        );
        assert_eq!(
            JournalEntry::new(JournalEntryInput {
                id: JournalEntryId::new("journal-link").unwrap(),
                date: LocalDate::parse("2026-01-05").unwrap(),
                text: "A note".to_owned(),
                routine_id: Some("x".repeat(MAX_ASSOCIATION_ID_CHARS + 1)),
                plan_id: None,
                session_id: None,
                created_at: Timestamp::from_unix_millis(1),
                updated_at: Timestamp::from_unix_millis(1),
            })
            .unwrap_err(),
            JournalError::InvalidAssociation,
        );
    }
}
