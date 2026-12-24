//! Wall-clock conversion from explicit UTC offsets.
//!
//! The contract carries no time zone database. A client describes its own zone
//! as the offsets in force around an import, and an iCalendar file describes
//! other zones itself. Both become the same ordered list of offsets.

use frilday_core::LocalDate;
use serde::{Deserialize, Serialize};

pub(crate) const DAY_SECONDS: i64 = 86_400;
const MAX_OFFSET_MINUTES: i32 = 18 * 60;
const MAX_LOCAL_OFFSETS: usize = 256;

/// Offset in force from an instant until the next entry begins.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalOffset {
    pub from_unix_seconds: i64,
    pub offset_minutes: i32,
}

/// The device's time zone, as offsets covering an import window. One fixed
/// offset would move events by an hour on the other side of a clock change.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalTimeZone {
    /// IANA name, used only to recognize a file that names this same zone.
    #[serde(default)]
    pub id: Option<String>,
    pub offsets: Vec<LocalOffset>,
}

impl LocalTimeZone {
    pub fn offsets(&self) -> Result<ZoneOffsets, String> {
        let ordered = self
            .offsets
            .windows(2)
            .all(|pair| pair[0].from_unix_seconds < pair[1].from_unix_seconds);
        let in_range = self.offsets.iter().all(|entry| {
            (-MAX_OFFSET_MINUTES..=MAX_OFFSET_MINUTES).contains(&entry.offset_minutes)
        });
        if self.offsets.is_empty()
            || self.offsets.len() > MAX_LOCAL_OFFSETS
            || !ordered
            || !in_range
        {
            return Err("The local time zone is invalid".to_owned());
        }
        Ok(ZoneOffsets {
            segments: self
                .offsets
                .iter()
                .map(|entry| {
                    (
                        entry.from_unix_seconds,
                        i64::from(entry.offset_minutes) * 60,
                    )
                })
                .collect(),
        })
    }
}

/// UTC offsets ordered by the instant they begin. The first entry also covers
/// everything before it, and the last everything after it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZoneOffsets {
    segments: Vec<(i64, i64)>,
}

impl ZoneOffsets {
    pub const fn utc() -> Self {
        Self {
            segments: Vec::new(),
        }
    }

    /// `initial` applies before the first transition.
    pub(crate) fn from_transitions(initial: i64, mut transitions: Vec<(i64, i64)>) -> Self {
        transitions.sort_unstable();
        let mut segments = vec![(i64::MIN, initial)];
        segments.extend(transitions);
        Self { segments }
    }

    fn offset_at(&self, utc: i64) -> i64 {
        let next = self.segments.partition_point(|(from, _)| *from <= utc);
        self.segments
            .get(next.saturating_sub(1))
            .map_or(0, |(_, offset)| *offset)
    }

    /// Seconds since 1970-01-01T00:00 on the zone's wall clock.
    pub fn to_wall(&self, utc: i64) -> i64 {
        utc.saturating_add(self.offset_at(utc))
    }

    /// RFC 5545 rules: a repeated wall time means its first occurrence, and a
    /// skipped one is read with the offset in force before the gap.
    pub fn to_utc(&self, wall: i64) -> i64 {
        let mut before = None;
        for (index, (from, offset)) in self.segments.iter().enumerate() {
            let utc = wall.saturating_sub(*offset);
            if index > 0 && utc < *from {
                return wall.saturating_sub(before.unwrap_or(*offset));
            }
            match self.segments.get(index + 1) {
                Some((next, _)) if utc >= *next => before = Some(*offset),
                _ => return utc,
            }
        }
        wall
    }
}

pub(crate) fn days_from_date(date: LocalDate) -> i64 {
    epoch().days_until(date)
}

pub(crate) fn date_from_days(days: i64) -> Option<LocalDate> {
    epoch().checked_add_days(i32::try_from(days).ok()?).ok()
}

fn epoch() -> LocalDate {
    LocalDate::new(1970, 1, 1).expect("the Unix epoch is a valid date")
}

/// Split wall seconds into a calendar date and the minute of that day.
pub fn date_and_minute(wall: i64) -> Option<(LocalDate, u16)> {
    let date = date_from_days(wall.div_euclid(DAY_SECONDS))?;
    let minute = u16::try_from(wall.rem_euclid(DAY_SECONDS) / 60).ok()?;
    Some((date, minute))
}

/// The wall time at which a date begins.
pub fn start_of_day(date: LocalDate) -> i64 {
    days_from_date(date) * DAY_SECONDS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wall(date: &str, hour: i64, minute: i64) -> i64 {
        start_of_day(LocalDate::parse(date).unwrap()) + hour * 3_600 + minute * 60
    }

    /// New York around 2026: standard, daylight from March 8, standard again.
    fn new_york() -> ZoneOffsets {
        LocalTimeZone {
            id: Some("America/New_York".to_owned()),
            offsets: vec![
                LocalOffset {
                    from_unix_seconds: 0,
                    offset_minutes: -300,
                },
                LocalOffset {
                    from_unix_seconds: wall("2026-03-08", 7, 0),
                    offset_minutes: -240,
                },
                LocalOffset {
                    from_unix_seconds: wall("2026-11-01", 6, 0),
                    offset_minutes: -300,
                },
            ],
        }
        .offsets()
        .unwrap()
    }

    #[test]
    fn conversion_follows_the_offset_on_each_side_of_a_clock_change() {
        let zone = new_york();
        for (date, utc_hour) in [("2026-01-05", 14), ("2026-07-06", 13), ("2026-12-07", 14)] {
            assert_eq!(zone.to_utc(wall(date, 9, 0)), wall(date, utc_hour, 0));
            assert_eq!(zone.to_wall(wall(date, utc_hour, 0)), wall(date, 9, 0));
        }
        assert_eq!(ZoneOffsets::utc().to_utc(7), 7);
        assert_eq!(ZoneOffsets::utc().to_wall(7), 7);
    }

    #[test]
    fn repeated_and_skipped_wall_times_are_deterministic() {
        let zone = new_york();
        // 01:30 happens twice on November 1; the first is still daylight time.
        assert_eq!(
            zone.to_utc(wall("2026-11-01", 1, 30)),
            wall("2026-11-01", 5, 30)
        );
        // 02:30 does not exist on March 8; the clock shows 03:30 instead.
        let skipped = zone.to_utc(wall("2026-03-08", 2, 30));
        assert_eq!(skipped, wall("2026-03-08", 7, 30));
        assert_eq!(zone.to_wall(skipped), wall("2026-03-08", 3, 30));
    }

    #[test]
    fn invalid_descriptions_are_rejected() {
        let entry = |from_unix_seconds, offset_minutes| LocalOffset {
            from_unix_seconds,
            offset_minutes,
        };
        for offsets in [
            vec![],
            vec![entry(5, 0), entry(5, 60)],
            vec![entry(0, 5_000)],
            (0..300).map(|from| entry(from, 0)).collect(),
        ] {
            assert!(LocalTimeZone { id: None, offsets }.offsets().is_err());
        }
    }
}
