//! Reads the parts of an RFC 5545 stream that FrilDay needs.

use std::collections::HashMap;

/// Refuse larger files before reading them; an iPhone holds them in memory.
pub const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_DEPTH: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Property {
    pub value: String,
    parameters: Vec<(String, String)>,
}

impl Property {
    pub fn parameter(&self, name: &str) -> Option<&str> {
        self.parameters
            .iter()
            .find(|(candidate, _)| candidate == name)
            .map(|(_, value)| value.as_str())
    }
}

/// Raw VEVENT properties. Nothing is interpreted here.
#[derive(Debug, Clone, Default)]
pub struct Event {
    pub uid: String,
    pub summary: String,
    pub cancelled: bool,
    pub sequence: i64,
    pub start: Option<Property>,
    pub end: Option<Property>,
    pub duration: Option<String>,
    pub rules: Vec<String>,
    pub extra_dates: Vec<Property>,
    pub excluded_dates: Vec<Property>,
    pub recurrence_id: Option<Property>,
}

/// One STANDARD or DAYLIGHT part of a VTIMEZONE.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Observance {
    pub start: String,
    pub offset_from: Option<i64>,
    pub offset_to: Option<i64>,
    pub rules: Vec<String>,
    pub extra_dates: Vec<Property>,
}

#[derive(Debug, Clone, Default)]
pub struct Document {
    pub name: Option<String>,
    pub events: Vec<Event>,
    pub zones: HashMap<String, Vec<Observance>>,
}

impl Document {
    /// A damaged or cut-off file is refused as a whole: importing the part
    /// that survived would mark every missing event as removed.
    pub fn parse(contents: &str) -> Result<Self, String> {
        if contents.len() > MAX_BYTES {
            return Err("The calendar file is too large".to_owned());
        }
        let mut reader = Reader::default();
        let mut current: Option<String> = None;
        for line in contents.trim_start_matches('\u{feff}').split('\n') {
            let line = line.strip_suffix('\r').unwrap_or(line);
            match (line.strip_prefix([' ', '\t']), &mut current) {
                (Some(rest), Some(current)) => current.push_str(rest),
                _ => {
                    if let Some(complete) = current.replace(line.to_owned()) {
                        reader.line(&complete)?;
                    }
                }
            }
        }
        if let Some(complete) = current {
            reader.line(&complete)?;
        }
        reader.finish()
    }
}

#[derive(Default)]
struct Reader {
    document: Document,
    open: Vec<String>,
    seen_calendar: bool,
    event: Event,
    zone_id: String,
    observances: Vec<Observance>,
    observance: Observance,
}

impl Reader {
    fn line(&mut self, line: &str) -> Result<(), String> {
        if line.trim().is_empty() {
            return Ok(());
        }
        let parsed = property(line);
        match (&parsed, self.open.is_empty()) {
            (Some((name, property)), _) if name == "BEGIN" => {
                return self.begin(property.value.trim().to_ascii_uppercase());
            }
            (Some((name, property)), false) if name == "END" => {
                return self.end(&property.value.trim().to_ascii_uppercase());
            }
            (_, true) => return Err(not_a_calendar()),
            _ => {}
        }
        if let Some((name, property)) = parsed {
            self.property(&name, property);
        }
        Ok(())
    }

    fn begin(&mut self, component: String) -> Result<(), String> {
        if self.open.is_empty() != (component == "VCALENDAR") {
            return Err(not_a_calendar());
        }
        if self.open.len() >= MAX_DEPTH {
            return Err(damaged());
        }
        match component.as_str() {
            "VCALENDAR" => self.seen_calendar = true,
            "VEVENT" => self.event = Event::default(),
            "VTIMEZONE" => {
                self.zone_id.clear();
                self.observances.clear();
            }
            "STANDARD" | "DAYLIGHT" => self.observance = Observance::default(),
            _ => {}
        }
        self.open.push(component);
        Ok(())
    }

    fn end(&mut self, component: &str) -> Result<(), String> {
        if self.open.pop().as_deref() != Some(component) {
            return Err(damaged());
        }
        match component {
            "VEVENT" => self.document.events.push(std::mem::take(&mut self.event)),
            "STANDARD" | "DAYLIGHT" => {
                self.observances.push(std::mem::take(&mut self.observance));
            }
            "VTIMEZONE" => {
                self.document.zones.insert(
                    std::mem::take(&mut self.zone_id),
                    std::mem::take(&mut self.observances),
                );
            }
            _ => {}
        }
        Ok(())
    }

    /// Only properties directly inside a known component count. An alarm has
    /// its own DURATION, for example.
    fn property(&mut self, name: &str, property: Property) {
        let open = self.open.iter().map(String::as_str).collect::<Vec<_>>();
        match open.as_slice() {
            ["VCALENDAR"] if name == "X-WR-CALNAME" => {
                let calendar_name = unescape(&property.value).trim().to_owned();
                if self.document.name.is_none() && !calendar_name.is_empty() {
                    self.document.name = Some(calendar_name);
                }
            }
            ["VCALENDAR", "VTIMEZONE"] if name == "TZID" => {
                self.zone_id = property.value.trim().to_owned();
            }
            ["VCALENDAR", "VTIMEZONE", "STANDARD" | "DAYLIGHT"] => {
                let observance = &mut self.observance;
                match name {
                    "DTSTART" => observance.start = property.value,
                    "TZOFFSETFROM" => observance.offset_from = utc_offset(&property.value),
                    "TZOFFSETTO" => observance.offset_to = utc_offset(&property.value),
                    "RRULE" => observance.rules.push(property.value),
                    "RDATE" => observance.extra_dates.push(property),
                    _ => {}
                }
            }
            ["VCALENDAR", "VEVENT"] => {
                let event = &mut self.event;
                match name {
                    "UID" => event.uid = property.value.trim().to_owned(),
                    "SUMMARY" => event.summary = unescape(&property.value),
                    "STATUS" => {
                        event.cancelled = property.value.trim().eq_ignore_ascii_case("CANCELLED");
                    }
                    "SEQUENCE" => event.sequence = property.value.trim().parse().unwrap_or(0),
                    "DTSTART" => event.start = Some(property),
                    "DTEND" => event.end = Some(property),
                    "DURATION" => event.duration = Some(property.value),
                    "RRULE" => event.rules.push(property.value),
                    "RDATE" => event.extra_dates.push(property),
                    "EXDATE" => event.excluded_dates.push(property),
                    "RECURRENCE-ID" => event.recurrence_id = Some(property),
                    _ => {}
                }
            }
            _ => {}
        }
    }

    fn finish(self) -> Result<Document, String> {
        if !self.seen_calendar {
            return Err(not_a_calendar());
        }
        if !self.open.is_empty() {
            return Err(damaged());
        }
        Ok(self.document)
    }
}

fn not_a_calendar() -> String {
    "This file is not an iCalendar (.ics) file".to_owned()
}

fn damaged() -> String {
    "The calendar file is damaged or incomplete".to_owned()
}

/// `NAME;PARAM=value;PARAM="quoted:value":content`
fn property(line: &str) -> Option<(String, Property)> {
    let name_end = line.find([';', ':'])?;
    let name = line[..name_end].trim().to_ascii_uppercase();
    let mut rest = &line[name_end..];
    let mut parameters = Vec::new();
    while let Some(parameter) = rest.strip_prefix(';') {
        let equals = parameter.find('=')?;
        let mut quoted = false;
        let end = parameter.find(|character| {
            if character == '"' {
                quoted = !quoted;
            }
            !quoted && matches!(character, ';' | ':')
        })?;
        parameters.push((
            parameter[..equals].trim().to_ascii_uppercase(),
            parameter.get(equals + 1..end)?.trim_matches('"').to_owned(),
        ));
        rest = &parameter[end..];
    }
    Some((
        name,
        Property {
            value: rest.strip_prefix(':')?.to_owned(),
            parameters,
        },
    ))
}

fn unescape(value: &str) -> String {
    let mut text = String::with_capacity(value.len());
    let mut characters = value.chars();
    while let Some(character) = characters.next() {
        if character != '\\' {
            text.push(character);
            continue;
        }
        match characters.next() {
            // A Plan title is one line.
            Some('n' | 'N') => text.push(' '),
            Some(escaped) => text.push(escaped),
            None => text.push('\\'),
        }
    }
    text
}

/// `+0900`, `-0330` or the rare `+HHMMSS`, in seconds.
fn utc_offset(value: &str) -> Option<i64> {
    let value = value.trim();
    let (sign, digits) = match value.split_at_checked(1)? {
        ("+", digits) => (1, digits),
        ("-", digits) => (-1, digits),
        _ => return None,
    };
    if !matches!(digits.len(), 4 | 6) || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let part = |from: usize| {
        digits
            .get(from..from + 2)
            .map_or(Some(0), |it| it.parse().ok())
    };
    let (hours, minutes, seconds): (i64, i64, i64) = (part(0)?, part(2)?, part(4)?);
    (hours <= 18 && minutes < 60 && seconds < 60)
        .then_some(sign * (hours * 3_600 + minutes * 60 + seconds))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folded_lines_parameters_and_escapes_are_read() {
        let document = Document::parse(
            "\u{feff}BEGIN:VCALENDAR\r\nX-WR-CALNAME:Work\\, home\r\nBEGIN:VEVENT\r\n\
             UID:event-1\r\nSUMMARY;LANGUAGE=ko:[frilday] 공부\\; Rust\\, \r\n  and\r\n\tmore\\nlines\\\\\r\n\
             dtstart;X-NOTE=\"a:b;c\";TZID=\"Asia/Seoul\":20260105T090000\r\n\
             BEGIN:VALARM\r\nDURATION:PT5M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
        )
        .unwrap();
        assert_eq!(document.name.as_deref(), Some("Work, home"));
        let event = &document.events[0];
        assert_eq!(event.summary, "[frilday] 공부; Rust,  andmore lines\\");
        assert_eq!(event.duration, None);
        let start = event.start.as_ref().unwrap();
        assert_eq!(start.parameter("TZID"), Some("Asia/Seoul"));
        assert_eq!(start.parameter("X-NOTE"), Some("a:b;c"));
        assert_eq!(start.value, "20260105T090000");
    }

    #[test]
    fn newline_only_files_are_tolerated() {
        let document = Document::parse(
            "\nBEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\n b\nEND:VEVENT\nEND:VCALENDAR",
        )
        .unwrap();
        assert_eq!(document.events[0].uid, "ab");
    }

    #[test]
    fn damaged_and_foreign_files_are_refused() {
        for contents in [
            "",
            "<html></html>",
            "{\"format\":\"frilday-readable-backup\"}",
            "BEGIN:VEVENT\nEND:VEVENT",
            // Cut off in the middle of an export.
            "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nEND:VEVENT",
            "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nEND:VCALENDAR",
            "BEGIN:VCALENDAR\nEND:VCALENDAR\ntrailing",
        ] {
            assert!(Document::parse(contents).is_err(), "{contents:?}");
        }
        let nested = "BEGIN:X\n".repeat(20);
        assert!(Document::parse(&format!("BEGIN:VCALENDAR\n{nested}")).is_err());
        assert!(Document::parse(&" ".repeat(MAX_BYTES + 1)).is_err());
    }

    #[test]
    fn utc_offsets_are_validated() {
        assert_eq!(utc_offset("+0900"), Some(32_400));
        assert_eq!(utc_offset("-0330"), Some(-12_600));
        assert_eq!(utc_offset("+012730"), Some(5_250));
        for value in ["", "0900", "+9", "+9900", "+09é"] {
            assert_eq!(utc_offset(value), None, "{value}");
        }
    }
}
