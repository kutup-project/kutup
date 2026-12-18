//! The account's own colours for one calendar's events
//! (docs/plans/calendar-event-colours.md): one record of the
//! `calendarEventColours` scope per calendar, sealed under the master key
//! ([`AccountRecordPurpose::CalendarEventColours`]) and filed under
//! `hashed_object` of the calendar id, as `calendarSettings` is. Only the
//! member's own devices read it: the server learns neither the events nor
//! the colours.
//!
//! Keyed by an event's UID, so a series and its changed occurrences share
//! one colour. The plaintext follows docs/plans/format-evolution.md: `v`
//! first, an optional `min`, and fields a newer writer added kept.
//!
//! [`AccountRecordPurpose::CalendarEventColours`]: crate::account_record::AccountRecordPurpose::CalendarEventColours

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::contact_group::is_hex_colour;
use crate::error::{CryptoError, Result};
use crate::format::{self, Extra};

/// The newest version this reader knows.
pub const CALENDAR_EVENT_COLOURS_VERSION: u16 = 1;
/// The most events one record gives a colour.
pub const MAX_COLOURED_EVENTS: usize = 2_000;
/// The longest UID kept (RFC 5545 sets none; Kutup's are UUIDs).
pub const MAX_UID_LEN: usize = 255;
/// The longest plaintext: 2,000 entries of a long UID and a colour fit.
pub const MAX_PLAIN_LEN: usize = 64 * 1024;

const WHAT: &str = "calendar event colours";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventColoursV1 {
    pub v: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<u16>,
    /// An event's UID to `#rrggbb` (lowercase), in UID order.
    pub colours: BTreeMap<String, String>,
    #[serde(flatten, default, skip_serializing_if = "Extra::is_empty")]
    pub extra: Extra,
}

impl Default for CalendarEventColoursV1 {
    fn default() -> Self {
        Self {
            v: CALENDAR_EVENT_COLOURS_VERSION,
            min: None,
            colours: BTreeMap::new(),
            extra: Extra::new(),
        }
    }
}

impl CalendarEventColoursV1 {
    fn check(&self) -> Result<()> {
        format::check_version(WHAT, self.v, self.min, CALENDAR_EVENT_COLOURS_VERSION)?;
        format::check_extra(WHAT, &self.extra)?;
        if self.colours.len() > MAX_COLOURED_EVENTS {
            return Err(CryptoError::InvalidInput(format!(
                "{WHAT}: more than {MAX_COLOURED_EVENTS} events"
            )));
        }
        for (uid, colour) in &self.colours {
            if uid.is_empty() || uid.len() > MAX_UID_LEN || uid.chars().any(char::is_control) {
                return Err(CryptoError::InvalidInput(format!(
                    "{WHAT}: an event UID is 1 to {MAX_UID_LEN} bytes, without control characters"
                )));
            }
            if !is_hex_colour(colour) {
                return Err(CryptoError::InvalidInput(format!(
                    "{WHAT}: a colour is #rrggbb"
                )));
            }
        }
        Ok(())
    }

    /// Reads an opened record. A newer version than this reader's is
    /// `NewerThanMe`, never corrupt.
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        format::check_json_version(WHAT, bytes, CALENDAR_EVENT_COLOURS_VERSION)?;
        let colours: Self = serde_json::from_slice(bytes)
            .map_err(|_| CryptoError::InvalidInput(format!("{WHAT} do not decode")))?;
        colours.check()?;
        Ok(colours)
    }

    /// The plaintext to seal, unknown fields kept.
    pub fn encode(&self) -> Result<Vec<u8>> {
        self.check()?;
        let bytes = serde_json::to_vec(self)
            .map_err(|_| CryptoError::InvalidInput(format!("{WHAT} do not encode")))?;
        if bytes.len() > MAX_PLAIN_LEN {
            return Err(CryptoError::InvalidInput(format!(
                "{WHAT} are longer than {MAX_PLAIN_LEN} bytes"
            )));
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_round_trip_in_uid_order_and_keep_a_newer_writers_fields() {
        let mut colours = CalendarEventColoursV1::default();
        colours.colours.insert("b@kutup".into(), "#1da583".into());
        colours.colours.insert("a@kutup".into(), "#ec3e7c".into());
        let bytes = colours.encode().unwrap();
        assert_eq!(
            std::str::from_utf8(&bytes).unwrap(),
            r##"{"v":1,"colours":{"a@kutup":"#ec3e7c","b@kutup":"#1da583"}}"##
        );
        assert_eq!(CalendarEventColoursV1::decode(&bytes).unwrap(), colours);
        let later = br##"{"v":1,"colours":{},"order":"newest"}"##;
        let read = CalendarEventColoursV1::decode(later).unwrap();
        assert!(String::from_utf8(read.encode().unwrap())
            .unwrap()
            .contains(r#""order":"newest""#));
        assert!(
            CalendarEventColoursV1::decode(br#"{"v":3,"min":2,"colours":{}}"#)
                .unwrap_err()
                .is_newer()
        );
    }

    #[test]
    fn uids_and_colours_are_checked() {
        let bad = |uid: &str, colour: &str| {
            let mut colours = CalendarEventColoursV1::default();
            colours.colours.insert(uid.into(), colour.into());
            colours.encode().is_err()
        };
        assert!(!bad("uid-1", "#8080ff"));
        assert!(bad("", "#8080ff"));
        assert!(bad(&"u".repeat(MAX_UID_LEN + 1), "#8080ff"));
        assert!(bad("tab\there", "#8080ff"));
        assert!(bad("uid-1", "red"));
        assert!(bad("uid-1", "#8080FF"));
        let mut many = CalendarEventColoursV1::default();
        for i in 0..=MAX_COLOURED_EVENTS {
            many.colours.insert(format!("uid-{i}"), "#8080ff".into());
        }
        assert!(many.encode().is_err());
    }
}
