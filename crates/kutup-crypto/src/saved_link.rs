//! A public link the account saved (docs/plans/drive-saved-links.md): one
//! record of the `savedLinks` scope per link, sealed under the master key
//! ([`AccountRecordPurpose::SavedLink`]) and filed under `hashed_object` of
//! the link's token. It holds the link's key, which opens what the link
//! shares, so only the account's own devices read it: the server sees that
//! links are saved and how many, never which, their names or their keys.
//!
//! A bookmark, not a share: nothing is copied and nobody gains a right. A
//! protected link's password is not kept.
//!
//! The plaintext follows docs/plans/format-evolution.md: `v` first, an
//! optional `min`, and fields a newer writer added kept.
//!
//! [`AccountRecordPurpose::SavedLink`]: crate::account_record::AccountRecordPurpose::SavedLink

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::{CryptoError, Result};
use crate::format::{self, Extra};

/// The newest version this reader knows.
pub const SAVED_LINK_VERSION: u16 = 1;
/// The longest token, name (in characters) and owner address.
pub const MAX_TOKEN_LEN: usize = 128;
pub const MAX_NAME_CHARS: usize = 255;
pub const MAX_OWNER_LEN: usize = 320;
/// The longest plaintext: every field at its longest, escaped, fits.
pub const MAX_PLAIN_LEN: usize = 4 * 1024;

const WHAT: &str = "saved link";

/// What the link shares.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SavedLinkKind {
    /// A folder.
    Collection,
    /// One file.
    File,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLinkV1 {
    pub v: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<u16>,
    /// The link's token, as in its address (base64url characters).
    pub token: String,
    /// The link key (base64 of 32 bytes), its address's fragment.
    pub key: String,
    pub kind: SavedLinkKind,
    /// What the account calls it.
    pub name: String,
    /// Who shared it, as the link's page said (`alice@example.org`).
    pub owner: String,
    /// When it was saved, UTC milliseconds.
    pub saved_at: u64,
    #[serde(flatten, default, skip_serializing_if = "Extra::is_empty")]
    pub extra: Extra,
}

/// Never prints the link, its key or what it is.
impl std::fmt::Debug for SavedLinkV1 {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SavedLinkV1")
            .field("v", &self.v)
            .finish_non_exhaustive()
    }
}

impl SavedLinkV1 {
    fn check(&self) -> Result<()> {
        let bad = |why: &str| Err(CryptoError::InvalidInput(format!("{WHAT}: {why}")));
        format::check_version(WHAT, self.v, self.min, SAVED_LINK_VERSION)?;
        format::check_extra(WHAT, &self.extra)?;
        if self.token.is_empty()
            || self.token.len() > MAX_TOKEN_LEN
            || !self
                .token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return bad("the token is base64url characters");
        }
        let key = STANDARD.decode(&self.key).map(Zeroizing::new);
        if !key.is_ok_and(|key| key.len() == 32) {
            return bad("the key is base64 of 32 bytes");
        }
        if self.name.trim().is_empty()
            || self.name.chars().count() > MAX_NAME_CHARS
            || self.name.chars().any(char::is_control)
        {
            return bad("the name is 1 to 255 characters, without control characters");
        }
        if self.owner.is_empty()
            || self.owner.len() > MAX_OWNER_LEN
            || !self.owner.bytes().all(|b| b.is_ascii_graphic())
        {
            return bad("the owner is an account address");
        }
        Ok(())
    }

    /// Reads an opened record. A newer version than this reader's is
    /// `NewerThanMe`, never corrupt.
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        format::check_json_version(WHAT, bytes, SAVED_LINK_VERSION)?;
        let link: Self = serde_json::from_slice(bytes)
            .map_err(|_| CryptoError::InvalidInput(format!("a {WHAT} does not decode")))?;
        link.check()?;
        Ok(link)
    }

    /// The plaintext to seal, unknown fields kept.
    pub fn encode(&self) -> Result<Vec<u8>> {
        self.check()?;
        let bytes = serde_json::to_vec(self)
            .map_err(|_| CryptoError::InvalidInput(format!("a {WHAT} does not encode")))?;
        if bytes.len() > MAX_PLAIN_LEN {
            return Err(CryptoError::InvalidInput(format!(
                "a {WHAT} is longer than {MAX_PLAIN_LEN} bytes"
            )));
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link() -> SavedLinkV1 {
        SavedLinkV1 {
            v: 1,
            min: None,
            token: "Zk3_9-aQ".into(),
            key: STANDARD.encode([7u8; 32]),
            kind: SavedLinkKind::Collection,
            name: "Tatil fotoğrafları".into(),
            owner: "alice@kutup.test".into(),
            saved_at: 1_798_600_000_000,
            extra: Extra::new(),
        }
    }

    #[test]
    fn it_round_trips_and_keeps_a_newer_writers_fields() {
        let bytes = link().encode().unwrap();
        assert!(SavedLinkV1::decode(&bytes).unwrap() == link());
        let mut later: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(later["kind"], "collection");
        later["server"] = "other.example".into();
        let read = SavedLinkV1::decode(&serde_json::to_vec(&later).unwrap()).unwrap();
        assert!(String::from_utf8(read.encode().unwrap())
            .unwrap()
            .contains(r#""server":"other.example""#));
        assert!(SavedLinkV1::decode(br#"{"v":3,"min":2}"#)
            .unwrap_err()
            .is_newer());
    }

    #[test]
    fn fields_are_checked() {
        let refused = |change: fn(&mut SavedLinkV1)| {
            let mut bad = link();
            change(&mut bad);
            assert!(bad.encode().is_err());
        };
        refused(|l| l.token.clear());
        // Nothing that would change the address it is put in.
        refused(|l| l.token = "a/../b".into());
        refused(|l| l.token = "a?b#c".into());
        refused(|l| l.token = "a".repeat(MAX_TOKEN_LEN + 1));
        refused(|l| l.key = STANDARD.encode([7u8; 31]));
        refused(|l| l.key = "not base64".into());
        refused(|l| l.name = "  ".into());
        refused(|l| l.name = "two\nlines".into());
        refused(|l| l.name = "x".repeat(MAX_NAME_CHARS + 1));
        refused(|l| l.owner.clear());
        refused(|l| l.owner = "alice @kutup.test".into());
        let mut longest = link();
        longest.token = "a".repeat(MAX_TOKEN_LEN);
        longest.name = "😀".repeat(MAX_NAME_CHARS);
        longest.owner = "\\".repeat(MAX_OWNER_LEN);
        assert!(longest.encode().is_ok());
    }

    #[test]
    fn debug_shows_neither_the_link_nor_its_key() {
        let shown = format!("{:?}", link());
        assert!(!shown.contains(&link().token) && !shown.contains(&link().key));
        assert!(!shown.contains("alice"));
    }
}
