//! A booking page's slots (docs/plans/calendar-booking-pages.md §4): the
//! page's **rules**, which the server keeps readable (as it keeps event
//! times), and the slots they offer.
//!
//! The rules are weekly ranges (a weekday and a span of wall-clock minutes,
//! in the page's time zone, as Proton's recurring ranges) and one-off ranges
//! (UTC instants), a slot length, a minimum notice and how far ahead the page
//! books. Both the server (to offer slots and check a request names one) and
//! the browser (to preview a page) cut slots here, so they agree.
//!
//! A slot is offered when it lies inside a range, starts no sooner than the
//! notice allows and no later than the horizon. Busy times and held slots
//! are taken out by the caller ([`free`]). Wall-clock times are resolved
//! with jiff's compatible disambiguation: a range starting in a DST gap
//! starts after it, one ending in a fold ends at its first instance.
//!
//! The plaintext follows docs/plans/format-evolution.md: `v` first, an
//! optional `min`, and fields a newer writer added kept.

use jiff::civil::{Date, Time, Weekday};
use jiff::tz::TimeZone;
use jiff::Timestamp;
use serde::{Deserialize, Serialize};

use crate::calendar_event::time_zone;
use crate::error::{CryptoError, Result};
use crate::format::{self, Extra};

/// The newest version this reader knows.
pub const BOOKING_RULES_VERSION: u16 = 1;
/// Slot lengths, in minutes: from 5 to 8 hours, in steps of 5.
pub const MIN_SLOT_MINUTES: u16 = 5;
pub const MAX_SLOT_MINUTES: u16 = 480;
/// The most ranges of each kind a page has.
pub const MAX_WEEKLY_RANGES: usize = 70;
pub const MAX_ONE_OFF_RANGES: usize = 200;
/// The longest notice (30 days) and the furthest horizon (a year).
pub const MAX_NOTICE_MINUTES: u32 = 30 * 24 * 60;
pub const MAX_HORIZON_DAYS: u16 = 366;
/// The most slots one question answers.
pub const MAX_SLOTS: usize = 2_000;
/// The longest window one question covers (a little over a month).
pub const MAX_WINDOW_SECONDS: i64 = 42 * 24 * 60 * 60;
/// The longest plaintext.
pub const MAX_PLAIN_LEN: usize = 32 * 1024;

const WHAT: &str = "booking rules";
const MINUTES_PER_DAY: u16 = 24 * 60;

/// A weekly range: `day` (ISO, 1 = Monday … 7 = Sunday), from `from` to
/// `to` minutes after midnight, wall-clock in the page's time zone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WeeklyRange {
    pub day: u8,
    pub from: u16,
    pub to: u16,
}

/// A one-off range, Unix seconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OneOffRange {
    pub start: i64,
    pub end: i64,
}

/// A page's rules.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookingRulesV1 {
    pub v: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<u16>,
    /// The IANA zone the weekly ranges are in.
    pub time_zone: String,
    pub slot_minutes: u16,
    /// How long before a slot it may be booked, at the latest.
    pub notice_minutes: u32,
    /// How many days ahead slots are offered.
    pub horizon_days: u16,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub weekly: Vec<WeeklyRange>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub one_off: Vec<OneOffRange>,
    #[serde(flatten, default, skip_serializing_if = "Extra::is_empty")]
    pub extra: Extra,
}

fn invalid(message: &str) -> CryptoError {
    CryptoError::InvalidInput(format!("{WHAT}: {message}"))
}

fn weekday(day: u8) -> Option<Weekday> {
    Some(match day {
        1 => Weekday::Monday,
        2 => Weekday::Tuesday,
        3 => Weekday::Wednesday,
        4 => Weekday::Thursday,
        5 => Weekday::Friday,
        6 => Weekday::Saturday,
        7 => Weekday::Sunday,
        _ => return None,
    })
}

fn at(seconds: i64) -> Result<Timestamp> {
    Timestamp::from_second(seconds).map_err(|_| invalid("an instant is out of range"))
}

impl BookingRulesV1 {
    fn zone(&self) -> Result<TimeZone> {
        time_zone(&self.time_zone)
    }

    fn check(&self) -> Result<()> {
        format::check_version(WHAT, self.v, self.min, BOOKING_RULES_VERSION)?;
        format::check_extra(WHAT, &self.extra)?;
        self.zone()?;
        if self.slot_minutes < MIN_SLOT_MINUTES
            || self.slot_minutes > MAX_SLOT_MINUTES
            || !self.slot_minutes.is_multiple_of(5)
        {
            return Err(invalid("a slot is 5 minutes to 8 hours, in steps of 5"));
        }
        if self.notice_minutes > MAX_NOTICE_MINUTES {
            return Err(invalid("the notice is at most 30 days"));
        }
        if self.horizon_days == 0 || self.horizon_days > MAX_HORIZON_DAYS {
            return Err(invalid("a page books 1 to 366 days ahead"));
        }
        if self.weekly.is_empty() && self.one_off.is_empty() {
            return Err(invalid("a page has at least one range"));
        }
        if self.weekly.len() > MAX_WEEKLY_RANGES || self.one_off.len() > MAX_ONE_OFF_RANGES {
            return Err(invalid("too many ranges"));
        }
        for range in &self.weekly {
            if weekday(range.day).is_none()
                || range.to > MINUTES_PER_DAY
                || range.to < range.from + self.slot_minutes
            {
                return Err(invalid(
                    "a weekly range is on a weekday (1-7) and holds at least one slot within its day",
                ));
            }
        }
        for range in &self.one_off {
            at(range.start)?;
            at(range.end)?;
            if range.end < range.start + i64::from(self.slot_minutes) * 60 {
                return Err(invalid("a one-off range holds at least one slot"));
            }
        }
        Ok(())
    }

    pub fn decode(bytes: &[u8]) -> Result<Self> {
        format::check_json_version(WHAT, bytes, BOOKING_RULES_VERSION)?;
        let rules: Self =
            serde_json::from_slice(bytes).map_err(|_| invalid("they do not decode"))?;
        rules.check()?;
        Ok(rules)
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        self.check()?;
        let bytes = serde_json::to_vec(self).map_err(|_| invalid("they do not encode"))?;
        if bytes.len() > MAX_PLAIN_LEN {
            return Err(invalid("they are too long"));
        }
        Ok(bytes)
    }

    /// The span slots may start in at `now`: from the notice to the horizon.
    fn bookable(&self, now: i64) -> (i64, i64) {
        (
            now + i64::from(self.notice_minutes) * 60,
            now + i64::from(self.horizon_days) * 24 * 60 * 60,
        )
    }

    /// The slots offered in `[from, to)` at `now`, by start, without
    /// repeats (ranges may overlap). At most [`MAX_SLOTS`]; a window longer
    /// than [`MAX_WINDOW_SECONDS`] is refused.
    pub fn offered(&self, from: i64, to: i64, now: i64) -> Result<Vec<(i64, i64)>> {
        if to <= from || to - from > MAX_WINDOW_SECONDS {
            return Err(invalid("a window is up to 42 days"));
        }
        let (first, last) = self.bookable(now);
        let (from, to) = (from.max(first), to.min(last));
        let length = i64::from(self.slot_minutes) * 60;
        let mut out = Vec::new();
        if to <= from {
            return Ok(out);
        }
        let mut cut = |start: i64, end: i64| {
            let mut slot = start;
            while slot + length <= end && out.len() < MAX_SLOTS * 2 {
                if slot >= from && slot < to {
                    out.push((slot, slot + length));
                }
                slot += length;
            }
        };
        for range in &self.one_off {
            if range.end > from && range.start < to {
                cut(range.start, range.end);
            }
        }
        if !self.weekly.is_empty() {
            let zone = self.zone()?;
            let date_of =
                |seconds: i64| -> Result<Date> { Ok(at(seconds)?.to_zoned(zone.clone()).date()) };
            // A day before and after: a range's day in the zone may start
            // before the window's first UTC day.
            let (mut day, end_day) = (
                date_of(from)?
                    .yesterday()
                    .map_err(|_| invalid("a date is out of range"))?,
                date_of(to)?
                    .tomorrow()
                    .map_err(|_| invalid("a date is out of range"))?,
            );
            let wall = |date: Date, minutes: u16| -> Result<i64> {
                let time = if minutes >= MINUTES_PER_DAY {
                    return Ok(date
                        .tomorrow()
                        .map_err(|_| invalid("a date is out of range"))?
                        .to_zoned(zone.clone())
                        .map_err(|_| invalid("a time is out of range"))?
                        .timestamp()
                        .as_second());
                } else {
                    Time::new((minutes / 60) as i8, (minutes % 60) as i8, 0, 0)
                        .map_err(|_| invalid("a time is out of range"))?
                };
                Ok(date
                    .to_datetime(time)
                    .to_zoned(zone.clone())
                    .map_err(|_| invalid("a time is out of range"))?
                    .timestamp()
                    .as_second())
            };
            while day <= end_day {
                for range in &self.weekly {
                    if weekday(range.day) == Some(day.weekday()) {
                        cut(wall(day, range.from)?, wall(day, range.to)?);
                    }
                }
                day = day
                    .tomorrow()
                    .map_err(|_| invalid("a date is out of range"))?;
            }
        }
        out.sort_unstable();
        out.dedup();
        out.truncate(MAX_SLOTS);
        Ok(out)
    }

    /// A full-day busy block, its dates as UTC midnights (`[start, end)`;
    /// an empty one is its start's day), as those days in the page's zone.
    pub fn local_days(&self, start_utc: i64, end_utc: i64) -> Result<(i64, i64)> {
        let zone = self.zone()?;
        let date =
            |seconds: i64| -> Result<Date> { Ok(at(seconds)?.to_zoned(TimeZone::UTC).date()) };
        let first = date(start_utc)?;
        let mut last = date(end_utc)?;
        if last <= first {
            last = first
                .tomorrow()
                .map_err(|_| invalid("a date is out of range"))?;
        }
        let midnight = |day: Date| -> Result<i64> {
            Ok(day
                .to_zoned(zone.clone())
                .map_err(|_| invalid("a date is out of range"))?
                .timestamp()
                .as_second())
        };
        Ok((midnight(first)?, midnight(last)?))
    }

    /// The end of the slot starting at `start`, if the page offers it at
    /// `now`.
    pub fn offers(&self, start: i64, now: i64) -> Result<Option<i64>> {
        let length = i64::from(self.slot_minutes) * 60;
        Ok(self
            .offered(start, start + length, now)?
            .into_iter()
            .find(|(slot, _)| *slot == start)
            .map(|(_, end)| end))
    }
}

/// `slots` without those meeting any of `taken` (`[start, end)` spans:
/// busy times and held slots).
pub fn free(slots: &[(i64, i64)], taken: &[(i64, i64)]) -> Vec<(i64, i64)> {
    slots
        .iter()
        .copied()
        .filter(|(start, end)| !taken.iter().any(|(s, e)| s < end && e > start))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(weekly: Vec<WeeklyRange>, one_off: Vec<OneOffRange>) -> BookingRulesV1 {
        BookingRulesV1 {
            v: 1,
            min: None,
            time_zone: "Europe/Istanbul".into(),
            slot_minutes: 30,
            notice_minutes: 0,
            horizon_days: 90,
            weekly,
            one_off,
            extra: Extra::new(),
        }
    }

    /// 2026-12-21 (a Monday) 00:00 in Istanbul (UTC+3) is 2026-12-20 21:00 UTC.
    const MONDAY: i64 = 1_797_800_400;
    const HOUR: i64 = 3600;

    #[test]
    fn weekly_ranges_are_cut_in_the_pages_zone() {
        let page = rules(
            vec![WeeklyRange {
                day: 1,
                from: 9 * 60,
                to: 11 * 60,
            }],
            vec![],
        );
        let slots = page
            .offered(MONDAY, MONDAY + 7 * 24 * HOUR, MONDAY - HOUR)
            .unwrap();
        let starts: Vec<i64> = slots.iter().map(|(s, _)| s - MONDAY).collect();
        assert_eq!(
            starts,
            [9 * HOUR, 9 * HOUR + 1800, 10 * HOUR, 10 * HOUR + 1800]
        );
        assert!(slots.iter().all(|(s, e)| e - s == 1800));
    }

    #[test]
    fn notice_and_horizon_bound_the_slots() {
        let mut page = rules(
            vec![WeeklyRange {
                day: 1,
                from: 9 * 60,
                to: 11 * 60,
            }],
            vec![],
        );
        page.notice_minutes = 90;
        // At 08:00 with 90 minutes' notice the first slot is 09:30.
        let now = MONDAY + 8 * HOUR;
        let slots = page.offered(MONDAY, MONDAY + 24 * HOUR, now).unwrap();
        assert_eq!(slots.first().unwrap().0 - MONDAY, 9 * HOUR + 1800);
        page.notice_minutes = 0;
        page.horizon_days = 1;
        // Next Monday is beyond a one-day horizon.
        let later = page
            .offered(MONDAY + 7 * 24 * HOUR, MONDAY + 8 * 24 * HOUR, now)
            .unwrap();
        assert!(later.is_empty());
    }

    #[test]
    fn one_off_and_overlapping_ranges_give_each_slot_once() {
        let page = rules(
            vec![WeeklyRange {
                day: 1,
                from: 9 * 60,
                to: 10 * 60,
            }],
            vec![OneOffRange {
                start: MONDAY + 9 * HOUR,
                end: MONDAY + 11 * HOUR,
            }],
        );
        let slots = page.offered(MONDAY, MONDAY + 24 * HOUR, MONDAY).unwrap();
        assert_eq!(slots.len(), 4);
        assert_eq!(
            page.offers(MONDAY + 10 * HOUR, MONDAY).unwrap(),
            Some(MONDAY + 10 * HOUR + 1800)
        );
        assert_eq!(page.offers(MONDAY + 10 * HOUR + 60, MONDAY).unwrap(), None);
        assert_eq!(page.offers(MONDAY + 12 * HOUR, MONDAY).unwrap(), None);
    }

    #[test]
    fn busy_and_held_times_are_taken_out() {
        let slots = [(0, 30), (30, 60), (60, 90)];
        assert_eq!(free(&slots, &[(45, 50)]), [(0, 30), (60, 90)]);
        assert_eq!(free(&slots, &[(30, 30)]), slots);
        assert_eq!(free(&slots, &[(90, 120)]), slots);
    }

    #[test]
    fn a_range_across_a_dst_change_follows_the_wall_clock() {
        // Berlin moves to summer time on 2026-03-29 (a Sunday) at 02:00.
        let mut page = rules(
            vec![WeeklyRange {
                day: 7,
                from: 9 * 60,
                to: 10 * 60,
            }],
            vec![],
        );
        page.time_zone = "Europe/Berlin".into();
        let before: i64 = 1_774_170_000; // 2026-03-22 09:00 UTC, a Sunday
        let slots = page
            .offered(
                before - 24 * HOUR,
                before + 14 * 24 * HOUR,
                before - 24 * HOUR,
            )
            .unwrap();
        let starts: Vec<i64> = slots.iter().map(|(s, _)| *s).step_by(2).collect();
        // 09:00 CET (08:00 UTC) on the 22nd, 09:00 CEST (07:00 UTC) on the 29th.
        assert_eq!(starts[0] % (24 * HOUR), 8 * HOUR);
        assert_eq!(starts[1] % (24 * HOUR), 7 * HOUR);
    }

    #[test]
    fn a_full_day_block_takes_the_pages_local_day() {
        let page = rules(
            vec![WeeklyRange {
                day: 1,
                from: 0,
                to: 24 * 60,
            }],
            vec![],
        );
        // 2026-12-21 as a date (UTC midnight) is Istanbul's whole Monday.
        let utc_midnight = MONDAY + 3 * HOUR;
        assert_eq!(
            page.local_days(utc_midnight, utc_midnight + 24 * HOUR)
                .unwrap(),
            (MONDAY, MONDAY + 24 * HOUR)
        );
        assert_eq!(
            page.local_days(utc_midnight, utc_midnight).unwrap(),
            (MONDAY, MONDAY + 24 * HOUR)
        );
        let slots = page.offered(MONDAY, MONDAY + 24 * HOUR, MONDAY).unwrap();
        assert!(free(&slots, &[(MONDAY, MONDAY + 24 * HOUR)]).is_empty());
    }

    #[test]
    fn rules_are_checked() {
        let good = rules(
            vec![WeeklyRange {
                day: 1,
                from: 540,
                to: 600,
            }],
            vec![],
        );
        assert!(good.encode().is_ok());
        let mut bad = good.clone();
        bad.slot_minutes = 7;
        assert!(bad.encode().is_err());
        let mut bad = good.clone();
        bad.weekly[0].day = 8;
        assert!(bad.encode().is_err());
        let mut bad = good.clone();
        bad.weekly[0].to = 550;
        assert!(bad.encode().is_err());
        let mut bad = good.clone();
        bad.time_zone = "Mars/Olympus".into();
        assert!(bad.encode().is_err());
        let mut bad = good.clone();
        bad.weekly.clear();
        assert!(bad.encode().is_err());
        assert!(good.offered(0, MAX_WINDOW_SECONDS + 1, 0).is_err());
        let text = String::from_utf8(good.encode().unwrap()).unwrap();
        assert_eq!(
            text,
            r#"{"v":1,"timeZone":"Europe/Istanbul","slotMinutes":30,"noticeMinutes":0,"horizonDays":90,"weekly":[{"day":1,"from":540,"to":600}]}"#
        );
        assert!(BookingRulesV1::decode(br#"{"v":3,"min":2}"#)
            .unwrap_err()
            .is_newer());
    }
}
