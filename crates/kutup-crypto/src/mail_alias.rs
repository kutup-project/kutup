//! What a Mail alias is for, and the key that signs its key lists
//! (docs/plans/mail-aliases.md §3–4): one record of the `mailAliases` scope
//! per alias, sealed under the master key
//! ([`AccountRecordPurpose::MailAlias`]) and filed under `hashed_object` of
//! the alias's address. Only the owner's own devices read it: the server
//! knows the address and whose it is, never the site or note.
//!
//! `signer` is the seed of an Ed25519 key drawn for this alias alone. Its
//! public half is the first signer of the alias's key-list chain
//! ([`crate::mail_group::verify_group_key_chain`]), so looking an alias up
//! names neither the account nor its authority key.
//!
//! The plaintext follows docs/plans/format-evolution.md: `v` first, an
//! optional `min`, and fields a newer writer added kept.
//!
//! [`AccountRecordPurpose::MailAlias`]: crate::account_record::AccountRecordPurpose::MailAlias

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::{CryptoError, Result};
use crate::format::{self, Extra};

/// The newest version this reader knows.
pub const MAIL_ALIAS_VERSION: u16 = 1;
/// The longest name (what recipients see) and site, in characters.
pub const MAX_NAME_CHARS: usize = 100;
pub const MAX_SITE_CHARS: usize = 255;
/// The longest note, in characters.
pub const MAX_NOTE_CHARS: usize = 1_000;
/// The longest address (as `mail_addresses` keeps).
pub const MAX_ADDRESS_LEN: usize = 320;
/// The longest plaintext: every field at its longest, escaped, fits.
pub const MAX_PLAIN_LEN: usize = 16 * 1024;

const WHAT: &str = "mail alias";

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAliasV1 {
    pub v: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<u16>,
    /// The alias's address, lowercase: the record is this alias's only.
    pub address: String,
    /// The sender name on mail from the alias; empty for none.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    /// Whom the alias was made for.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub site: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    /// The alias's key-list signing seed (base64 of 32 bytes).
    pub signer: String,
    #[serde(flatten, default, skip_serializing_if = "Extra::is_empty")]
    pub extra: Extra,
}

/// Never prints the signing seed, or what the alias is for.
impl std::fmt::Debug for MailAliasV1 {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MailAliasV1")
            .field("v", &self.v)
            .finish_non_exhaustive()
    }
}

fn text(field: &str, value: &str, max: usize, lines: bool) -> Result<()> {
    if value.chars().count() > max
        || value
            .chars()
            .any(|c| c.is_control() && !(lines && c == '\n'))
    {
        return Err(CryptoError::InvalidInput(format!(
            "{WHAT}: the {field} is at most {max} characters, without control characters"
        )));
    }
    Ok(())
}

impl MailAliasV1 {
    fn check(&self) -> Result<()> {
        format::check_version(WHAT, self.v, self.min, MAIL_ALIAS_VERSION)?;
        format::check_extra(WHAT, &self.extra)?;
        let shaped = self.address.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && !domain.is_empty() && !domain.contains('@')
        });
        if !shaped
            || self.address.len() > MAX_ADDRESS_LEN
            || self
                .address
                .bytes()
                .any(|b| !b.is_ascii_graphic() || b.is_ascii_uppercase())
        {
            return Err(CryptoError::InvalidInput(format!(
                "{WHAT}: the address is a lowercase address"
            )));
        }
        text("name", &self.name, MAX_NAME_CHARS, false)?;
        text("site", &self.site, MAX_SITE_CHARS, false)?;
        text("note", &self.note, MAX_NOTE_CHARS, true)?;
        self.signer_seed().map(|_| ())
    }

    /// The key-list signing seed.
    pub fn signer_seed(&self) -> Result<Zeroizing<[u8; 32]>> {
        let bytes = Zeroizing::new(STANDARD.decode(&self.signer).map_err(|_| {
            CryptoError::InvalidInput(format!("{WHAT}: the signing seed is base64"))
        })?);
        let seed: [u8; 32] =
            bytes
                .as_slice()
                .try_into()
                .map_err(|_| CryptoError::InvalidLength {
                    expected: 32,
                    got: bytes.len(),
                })?;
        Ok(Zeroizing::new(seed))
    }

    /// Reads an opened record. A newer version than this reader's is
    /// `NewerThanMe`, never corrupt.
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        format::check_json_version(WHAT, bytes, MAIL_ALIAS_VERSION)?;
        let alias: Self = serde_json::from_slice(bytes)
            .map_err(|_| CryptoError::InvalidInput(format!("a {WHAT} does not decode")))?;
        alias.check()?;
        Ok(alias)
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

    fn alias() -> MailAliasV1 {
        MailAliasV1 {
            v: 1,
            min: None,
            address: "netflix.k7f2q@relay.kutup.test".into(),
            name: String::new(),
            site: "netflix.com".into(),
            note: "Aile planı\nyıllık".into(),
            signer: STANDARD.encode([7u8; 32]),
            extra: Extra::new(),
        }
    }

    #[test]
    fn it_round_trips_and_keeps_a_newer_writers_fields() {
        let bytes = alias().encode().unwrap();
        let back = MailAliasV1::decode(&bytes).unwrap();
        assert!(back == alias());
        assert_eq!(*back.signer_seed().unwrap(), [7u8; 32]);
        let mut later: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        later["colour"] = "blue".into();
        let read = MailAliasV1::decode(&serde_json::to_vec(&later).unwrap()).unwrap();
        assert!(String::from_utf8(read.encode().unwrap())
            .unwrap()
            .contains(r#""colour":"blue""#));
        assert!(MailAliasV1::decode(br#"{"v":3,"min":2}"#)
            .unwrap_err()
            .is_newer());
    }

    #[test]
    fn fields_are_checked() {
        for address in ["", "a", "@b", "a@", "a@b@c", "A@b.c", "a b@c"] {
            let mut bad = alias();
            bad.address = address.into();
            assert!(bad.encode().is_err(), "{address:?}");
        }
        let mut bad = alias();
        bad.name = "line\nbreak".into();
        assert!(bad.encode().is_err(), "a sender name is one line");
        let mut bad = alias();
        bad.note = "x".repeat(MAX_NOTE_CHARS + 1);
        assert!(bad.encode().is_err());
        let mut bad = alias();
        bad.signer = STANDARD.encode([7u8; 31]);
        assert!(bad.encode().is_err());
        let mut longest = alias();
        longest.name = "😀".repeat(MAX_NAME_CHARS);
        longest.site = "\"".repeat(MAX_SITE_CHARS);
        longest.note = "\n".repeat(MAX_NOTE_CHARS);
        assert!(longest.encode().is_ok());
    }

    #[test]
    fn debug_shows_neither_the_seed_nor_the_purpose() {
        let shown = format!("{:?}", alias());
        assert!(!shown.contains("netflix") && !shown.contains(&alias().signer));
    }
}
