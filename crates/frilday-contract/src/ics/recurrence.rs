//! Bounded RFC 5545 recurrence expansion on a wall clock.

use std::collections::BTreeSet;

use frilday_core::{LocalDate, Weekday};

use crate::zone::{date_from_days, days_from_date, DAY_SECONDS};

/// Work left for one import. It bounds hostile rules, not ordinary calendars.
pub struct Budget(usize);

impl Budget {
    pub const fn new(steps: usize) -> Self {
        Self(steps)
    }

    fn spend(&mut self, steps: usize) -> Result<(), String> {
        self.0 = self
            .0
            .checked_sub(steps)
            .ok_or("The calendar has too many repeating events to import")?;
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Frequency {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

/// `until` as written; the caller knows the zone needed to interpret it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rule {
    frequency: Frequency,
    interval: i64,
    count: Option<u64>,
    pub until: Option<String>,
    week_start: Weekday,
    by_day: Vec<(i64, Weekday)>,
    by_month_day: Vec<i64>,
    by_month: Vec<u8>,
    by_set_pos: Vec<i64>,
}

impl Rule {
    /// `None` for rules FrilDay does not expand. Guessing would plan time on
    /// days the calendar does not have.
    pub fn parse(value: &str) -> Option<Self> {
        let mut frequency = None;
        let mut rule = Self {
            frequency: Frequency::Daily,
            interval: 1,
            count: None,
            until: None,
            week_start: Weekday::Mon,
            by_day: Vec::new(),
            by_month_day: Vec::new(),
            by_month: Vec::new(),
            by_set_pos: Vec::new(),
        };
        for part in value.trim().split(';').filter(|part| !part.is_empty()) {
            let (name, value) = part.split_once('=')?;
            let value = value.trim();
            match name.trim().to_ascii_uppercase().as_str() {
                "FREQ" => {
                    frequency = Some(match value.to_ascii_uppercase().as_str() {
                        "DAILY" => Frequency::Daily,
                        "WEEKLY" => Frequency::Weekly,
                        "MONTHLY" => Frequency::Monthly,
                        "YEARLY" => Frequency::Yearly,
                        _ => return None,
                    });
                }
                "INTERVAL" => {
                    rule.interval = value
                        .parse()
                        .ok()
                        .filter(|interval| (1..=100_000).contains(interval))?;
                }
                "COUNT" => rule.count = Some(value.parse().ok().filter(|count| *count > 0)?),
                "UNTIL" => rule.until = Some(value.to_owned()),
                "WKST" => rule.week_start = weekday(value)?,
                "BYDAY" => {
                    rule.by_day = list(value, |item| {
                        let split = item.len().checked_sub(2)?;
                        let ordinal = match item.get(..split)? {
                            "" => 0,
                            ordinal => number(ordinal, 53)?,
                        };
                        Some((ordinal, weekday(item.get(split..)?)?))
                    })?;
                }
                "BYMONTHDAY" => rule.by_month_day = list(value, |item| number(item, 31))?,
                "BYMONTH" => {
                    rule.by_month = list(value, |item| {
                        item.parse().ok().filter(|month| (1..=12).contains(month))
                    })?;
                }
                "BYSETPOS" => rule.by_set_pos = list(value, |item| number(item, 366))?,
                _ => return None,
            }
        }
        rule.frequency = frequency?;
        let by_week_or_day = matches!(rule.frequency, Frequency::Daily | Frequency::Weekly);
        let has_ordinal = rule.by_day.iter().any(|(ordinal, _)| *ordinal != 0);
        let unsupported = by_week_or_day && has_ordinal
            || rule.frequency == Frequency::Weekly && !rule.by_month_day.is_empty()
            || has_ordinal && !rule.by_month_day.is_empty();
        (!unsupported).then_some(rule)
    }

    /// Occurrences within `from..=to`, all as wall-clock seconds. `start` is
    /// always the first occurrence, as RFC 5545 defines.
    pub fn expand(
        &self,
        start: i64,
        until: Option<i64>,
        from: i64,
        to: i64,
        budget: &mut Budget,
    ) -> Result<Vec<i64>, String> {
        let last = until.map_or(to, |until| until.min(to));
        let mut found = Vec::new();
        if (from..=to).contains(&start) {
            found.push(start);
        }
        let mut remaining = self.count.map(|count| count - 1);
        let Some(start_date) = date_from_days(start.div_euclid(DAY_SECONDS)) else {
            return Ok(found);
        };
        let time = start.rem_euclid(DAY_SECONDS);
        // Without COUNT nothing before the window matters, so skip it.
        let mut index = match self.count {
            Some(_) => 0,
            None => self.periods_before(start_date, from.div_euclid(DAY_SECONDS)),
        };
        while remaining != Some(0) {
            let Some(period) = self.period(start_date, index) else {
                break;
            };
            if period.first_day() * DAY_SECONDS > last {
                break;
            }
            let days = self.days(start_date, period);
            budget.spend(days.len() + period.cost())?;
            for day in days {
                let occurrence = day * DAY_SECONDS + time;
                if occurrence <= start {
                    continue;
                }
                if occurrence > last || remaining == Some(0) {
                    return Ok(found);
                }
                remaining = remaining.map(|remaining| remaining - 1);
                if occurrence >= from {
                    found.push(occurrence);
                }
            }
            index += 1;
        }
        Ok(found)
    }

    fn periods_before(&self, start: LocalDate, from_day: i64) -> i64 {
        let Some(from) = date_from_days(from_day).filter(|from| *from > start) else {
            return 0;
        };
        let elapsed = match self.frequency {
            Frequency::Daily => start.days_until(from),
            Frequency::Weekly => start.days_until(from) / 7,
            Frequency::Monthly => month_index(from) - month_index(start),
            Frequency::Yearly => i64::from(from.year() - start.year()),
        };
        (elapsed / self.interval - 1).max(0)
    }

    fn period(&self, start: LocalDate, index: i64) -> Option<Period> {
        let step = index.checked_mul(self.interval)?;
        let start_day = days_from_date(start);
        let period = match self.frequency {
            Frequency::Daily => Period::Day(start_day.checked_add(step)?),
            Frequency::Weekly => {
                let into_week =
                    (weekday_index(start.weekday()) - weekday_index(self.week_start)).rem_euclid(7);
                Period::Week(start_day - into_week + step.checked_mul(7)?)
            }
            Frequency::Monthly => {
                let month = month_index(start).checked_add(step)?;
                Period::Month(first_of_month(
                    month.div_euclid(12),
                    month.rem_euclid(12) + 1,
                )?)
            }
            Frequency::Yearly => Period::Year(first_of_month(
                i64::from(start.year()).checked_add(step)?,
                1,
            )?),
        };
        date_from_days(period.first_day()).map(|_| period)
    }

    /// Matching days of one period in order.
    fn days(&self, start: LocalDate, period: Period) -> BTreeSet<i64> {
        let mut days = BTreeSet::new();
        match period {
            Period::Day(day) => {
                if self.keeps_day(day) {
                    days.insert(day);
                }
            }
            Period::Week(first) => {
                days.extend((first..first + 7).filter(|day| {
                    let Some(date) = date_from_days(*day) else {
                        return false;
                    };
                    if self.by_day.is_empty() {
                        date.weekday() == start.weekday() && self.keeps_month(date)
                    } else {
                        self.keeps_day(*day)
                    }
                }));
            }
            Period::Month(first) => {
                if self.keeps_month(first) {
                    self.month_days(start, first, &mut days);
                }
            }
            Period::Year(first) => {
                let months = (0..12).filter_map(|month| first.checked_add_months(month).ok());
                if !self.by_month.is_empty() {
                    for month in months.filter(|month| self.keeps_month(*month)) {
                        self.month_days(start, month, &mut days);
                    }
                } else if !self.by_month_day.is_empty() {
                    for month in months {
                        self.month_days(start, month, &mut days);
                    }
                } else if !self.by_day.is_empty() {
                    let first_day = days_from_date(first);
                    let length = if LocalDate::new(first.year(), 2, 29).is_ok() {
                        366
                    } else {
                        365
                    };
                    self.weekdays_in(first_day, length, &mut days);
                } else if let Ok(date) = LocalDate::new(first.year(), start.month(), start.day()) {
                    days.insert(days_from_date(date));
                }
            }
        }
        self.keep_positions(days)
    }

    fn month_days(&self, start: LocalDate, first: LocalDate, days: &mut BTreeSet<i64>) {
        let first_day = days_from_date(first);
        let length = i64::from(first.days_in_month());
        if !self.by_month_day.is_empty() {
            for number in &self.by_month_day {
                let offset = if *number > 0 {
                    number - 1
                } else {
                    length + number
                };
                let day = first_day + offset;
                if (0..length).contains(&offset) && self.keeps_weekday(day) {
                    days.insert(day);
                }
            }
        } else if !self.by_day.is_empty() {
            self.weekdays_in(first_day, length, days);
        } else if i64::from(start.day()) <= length {
            days.insert(first_day + i64::from(start.day()) - 1);
        }
    }

    /// BYDAY within a month or year; an ordinal counts from either end.
    fn weekdays_in(&self, first_day: i64, length: i64, days: &mut BTreeSet<i64>) {
        for (ordinal, weekday) in &self.by_day {
            let matching = (first_day..first_day + length)
                .filter(|day| date_from_days(*day).is_some_and(|date| date.weekday() == *weekday))
                .collect::<Vec<_>>();
            if *ordinal == 0 {
                days.extend(matching);
            } else {
                days.extend(at_position(&matching, *ordinal));
            }
        }
    }

    fn keep_positions(&self, days: BTreeSet<i64>) -> BTreeSet<i64> {
        if self.by_set_pos.is_empty() {
            return days;
        }
        let days = days.into_iter().collect::<Vec<_>>();
        self.by_set_pos
            .iter()
            .filter_map(|position| at_position(&days, *position))
            .collect()
    }

    fn keeps_day(&self, day: i64) -> bool {
        let Some(date) = date_from_days(day) else {
            return false;
        };
        let from_end = i64::from(date.day()) - i64::from(date.days_in_month()) - 1;
        self.keeps_month(date)
            && self.keeps_weekday(day)
            && (self.by_month_day.is_empty()
                || self.by_month_day.contains(&i64::from(date.day()))
                || self.by_month_day.contains(&from_end))
    }

    fn keeps_weekday(&self, day: i64) -> bool {
        self.by_day.is_empty()
            || date_from_days(day).is_some_and(|date| {
                self.by_day
                    .iter()
                    .any(|(_, weekday)| *weekday == date.weekday())
            })
    }

    fn keeps_month(&self, date: LocalDate) -> bool {
        self.by_month.is_empty() || self.by_month.contains(&date.month())
    }
}

#[derive(Debug, Clone, Copy)]
enum Period {
    Day(i64),
    Week(i64),
    Month(LocalDate),
    Year(LocalDate),
}

impl Period {
    fn first_day(self) -> i64 {
        match self {
            Self::Day(day) | Self::Week(day) => day,
            Self::Month(date) | Self::Year(date) => days_from_date(date),
        }
    }

    /// Years are searched month by month or day by day.
    const fn cost(self) -> usize {
        match self {
            Self::Year(_) => 12,
            _ => 1,
        }
    }
}

fn at_position(days: &[i64], position: i64) -> Option<i64> {
    let index = if position > 0 {
        position - 1
    } else {
        days.len() as i64 + position
    };
    usize::try_from(index)
        .ok()
        .and_then(|index| days.get(index))
        .copied()
}

fn list<T>(value: &str, parse: impl Fn(&str) -> Option<T>) -> Option<Vec<T>> {
    value.split(',').map(|item| parse(item.trim())).collect()
}

fn number(value: &str, limit: i64) -> Option<i64> {
    value
        .parse::<i64>()
        .ok()
        .filter(|number| *number != 0 && (-limit..=limit).contains(number))
}

fn weekday(value: &str) -> Option<Weekday> {
    Some(match value.to_ascii_uppercase().as_str() {
        "MO" => Weekday::Mon,
        "TU" => Weekday::Tue,
        "WE" => Weekday::Wed,
        "TH" => Weekday::Thu,
        "FR" => Weekday::Fri,
        "SA" => Weekday::Sat,
        "SU" => Weekday::Sun,
        _ => return None,
    })
}

fn weekday_index(weekday: Weekday) -> i64 {
    Weekday::ALL
        .iter()
        .position(|candidate| *candidate == weekday)
        .unwrap_or_default() as i64
}

fn month_index(date: LocalDate) -> i64 {
    i64::from(date.year()) * 12 + i64::from(date.month()) - 1
}

fn first_of_month(year: i64, month: i64) -> Option<LocalDate> {
    LocalDate::new(i32::try_from(year).ok()?, u8::try_from(month).ok()?, 1).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seconds(date: &str) -> i64 {
        days_from_date(LocalDate::parse(date).unwrap()) * DAY_SECONDS + 9 * 3_600
    }

    fn dates(rule: &str, start: &str, until: Option<&str>, from: &str, to: &str) -> Vec<String> {
        Rule::parse(rule)
            .unwrap()
            .expand(
                seconds(start),
                until.map(seconds),
                seconds(from),
                seconds(to),
                &mut Budget::new(100_000),
            )
            .unwrap()
            .into_iter()
            .map(|value| {
                assert_eq!(value.rem_euclid(DAY_SECONDS), 9 * 3_600);
                let date = date_from_days(value.div_euclid(DAY_SECONDS)).unwrap();
                date.to_string()[5..].to_owned()
            })
            .collect()
    }

    fn january(rule: &str, start: &str) -> Vec<String> {
        dates(rule, start, None, "2026-01-01", "2026-01-31")
    }

    #[test]
    fn daily_and_weekly_rules() {
        assert_eq!(
            january("FREQ=DAILY;INTERVAL=10", "2025-12-25"),
            ["01-04", "01-14", "01-24"]
        );
        assert_eq!(
            january("FREQ=DAILY;COUNT=3", "2025-12-31"),
            ["01-01", "01-02"]
        );
        assert_eq!(
            january("FREQ=WEEKLY;BYDAY=MO,FR", "2025-01-06"),
            ["01-02", "01-05", "01-09", "01-12", "01-16", "01-19", "01-23", "01-26", "01-30"]
        );
        // RFC 5545: the week start decides which weeks an interval skips.
        let every_other = |week_start: &str| {
            dates(
                &format!("FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST={week_start}"),
                "1997-08-05",
                None,
                "1997-08-01",
                "1997-12-31",
            )
        };
        assert_eq!(every_other("MO"), ["08-05", "08-10", "08-19", "08-24"]);
        assert_eq!(every_other("SU"), ["08-05", "08-17", "08-19", "08-31"]);
    }

    #[test]
    fn monthly_and_yearly_rules() {
        let year = |rule: &str, start: &str| dates(rule, start, None, "2026-01-01", "2026-12-31");
        // A month without the 31st is skipped, not moved.
        assert_eq!(
            year("FREQ=MONTHLY", "2025-12-31"),
            ["01-31", "03-31", "05-31", "07-31", "08-31", "10-31", "12-31"]
        );
        assert_eq!(
            year("FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=-1", "2025-11-30"),
            ["02-28", "05-31", "08-31", "11-30"]
        );
        assert_eq!(
            year("FREQ=MONTHLY;INTERVAL=6;BYDAY=-1FR,2MO", "2026-01-12"),
            ["01-12", "01-30", "07-13", "07-31"]
        );
        // Last working day, as Outlook writes it.
        assert_eq!(
            year(
                "FREQ=MONTHLY;INTERVAL=4;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
                "2026-01-30"
            ),
            ["01-30", "05-29", "09-30"]
        );
        assert_eq!(
            year("FREQ=YEARLY;BYMONTH=3,11;BYDAY=1SU", "2025-03-02"),
            ["03-01", "11-01"]
        );
        assert_eq!(year("FREQ=YEARLY;BYDAY=20MO", "2025-05-19"), ["05-18"]);
        assert_eq!(year("FREQ=YEARLY", "2024-02-29"), Vec::<String>::new());
        assert_eq!(
            dates(
                "FREQ=YEARLY",
                "2024-02-29",
                None,
                "2025-01-01",
                "2030-01-01"
            ),
            ["02-29"]
        );
    }

    #[test]
    fn until_is_inclusive_and_the_start_always_counts() {
        assert_eq!(
            dates(
                "FREQ=DAILY",
                "2026-01-01",
                Some("2026-01-03"),
                "2026-01-01",
                "2026-01-31"
            ),
            ["01-01", "01-02", "01-03"]
        );
        // January 1 is a Thursday, so the rule alone would not produce it.
        assert_eq!(
            january("FREQ=WEEKLY;BYDAY=MO;COUNT=2", "2026-01-01"),
            ["01-01", "01-05"]
        );
    }

    #[test]
    fn unsupported_or_damaged_rules_are_not_guessed() {
        for rule in [
            "",
            "FREQ=HOURLY",
            "FREQ=DAILY;BYHOUR=9,17",
            "FREQ=YEARLY;BYWEEKNO=20",
            "FREQ=DAILY;INTERVAL=0",
            "FREQ=DAILY;COUNT=0",
            "FREQ=WEEKLY;BYDAY=1MO",
            "FREQ=WEEKLY;BYDAY=XX",
            "FREQ=WEEKLY;BYDAY=é",
            "FREQ=MONTHLY;BYMONTHDAY=0",
            "BYDAY=MO",
        ] {
            assert_eq!(Rule::parse(rule), None, "{rule}");
        }
    }

    #[test]
    fn hostile_rules_stop_at_the_budget_or_the_window() {
        // Never matches, but still ends with the window.
        assert!(january("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", "2025-02-01").is_empty());
        let expand = |rule: &str, steps| {
            Rule::parse(rule).unwrap().expand(
                seconds("0001-01-01"),
                None,
                seconds("2026-01-01"),
                seconds("2026-01-31"),
                &mut Budget::new(steps),
            )
        };
        assert!(expand("FREQ=DAILY;COUNT=99999999", 1_000).is_err());
        assert_eq!(expand("FREQ=DAILY", 1_000).unwrap().len(), 31);
    }
}
