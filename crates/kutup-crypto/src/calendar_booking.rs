//! Calendar booking pages (docs/plans/calendar-booking-pages.md §3).
//!
//! A booking page's link carries a random 32-byte **secret** in its
//! fragment, as a full calendar link does ([`crate::calendar_link`]):
//!
//! - the page's **content** (title, description, location and the owner's
//!   request key) is sealed under a key derived from the secret and bound to
//!   the page ([`seal_booking_page`]). The owner's request key rides inside,
//!   so a server without the secret cannot put its own key in its place;
//! - the page's public endpoints answer only a caller that shows the
//!   **access proof** derived from the secret ([`booking_access_proof`]);
//!   the server keeps its hash, so the page's id alone opens nothing;
//! - the owner keeps the secret **sealed to its own account key**, bound to
//!   `booking:<page id>` ([`seal_owner_booking_secret`]), so Calendar can
//!   show the link again;
//! - a visitor's **request** (name, email, the slot) is sealed with X-Wing
//!   HPKE to the owner's account key from the page's content, bound to the
//!   page and the slot's start ([`seal_booking_request`]). The visitor has
//!   no Kutup key, so nothing is signed: the owner's Kutup turns the request
//!   into an event it signs itself.
//!
//! The plaintexts follow docs/plans/format-evolution.md: `v` first, an
//! optional `min`, and fields a newer writer added kept.

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::account_ref::AccountRef;
pub use crate::calendar_link::LinkSecret as BookingSecret;
use crate::error::{CryptoError, Result};
use crate::format::{self, Extra};
use crate::hpke_xwing;
use crate::identity::AccountIdentityKeysV1;
pub use crate::named_share::CalendarBookingSecretEnvelopeV1;
use crate::primitives::{hpke_open, hpke_seal, kdf, Aead, Suite};

/// The sealed envelopes' format byte.
pub const BOOKING_ENVELOPE_VERSION: u8 = 1;
/// The newest content and request versions this reader knows.
pub const BOOKING_PAGE_VERSION: u16 = 1;
pub const BOOKING_REQUEST_VERSION: u16 = 1;

/// Content limits, in characters.
pub const MAX_TITLE_CHARS: usize = 255;
pub const MAX_DESCRIPTION_CHARS: usize = 4_000;
pub const MAX_LOCATION_CHARS: usize = 1_000;
pub const MAX_NAME_CHARS: usize = 200;
pub const MAX_EMAIL_LEN: usize = 320;
pub const MAX_NOTE_CHARS: usize = 2_000;
pub const MAX_TIME_ZONE_LEN: usize = 64;
/// The longest plaintext either carries.
pub const MAX_PLAIN_LEN: usize = 32 * 1024;

const PAGE: &str = "booking page";
const REQUEST: &str = "booking request";

/// The owner a page's requests are sealed to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookingOwnerV1 {
    pub account: AccountRef,
    pub incarnation: String,
    /// The owner's account X-Wing public key, base64.
    pub request_key: String,
}

/// What a page shows its visitors, sealed under the link's secret.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookingPageContentV1 {
    pub v: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<u16>,
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub location: String,
    pub owner: BookingOwnerV1,
    #[serde(flatten, default, skip_serializing_if = "Extra::is_empty")]
    pub extra: Extra,
}

/// A visitor's request for one slot, sealed to the owner.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookingRequestV1 {
    pub v: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<u16>,
    pub name: String,
    pub email: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    /// The slot, Unix seconds.
    pub start: i64,
    pub end: i64,
    /// The visitor's IANA time zone, for the invitation's text.
    pub time_zone: String,
    #[serde(flatten, default, skip_serializing_if = "Extra::is_empty")]
    pub extra: Extra,
}

fn text(what: &str, field: &str, value: &str, min: usize, max: usize) -> Result<()> {
    let chars = value.chars().count();
    if chars < min || chars > max || value.chars().any(|c| c.is_control() && c != '\n') {
        return Err(CryptoError::InvalidInput(format!(
            "{what}: {field} is {min} to {max} characters, without control characters"
        )));
    }
    Ok(())
}

fn encode_json<T: Serialize>(what: &str, value: &T) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(value)
        .map_err(|_| CryptoError::InvalidInput(format!("{what} does not encode")))?;
    if bytes.len() > MAX_PLAIN_LEN {
        return Err(CryptoError::InvalidInput(format!(
            "{what} is longer than {MAX_PLAIN_LEN} bytes"
        )));
    }
    Ok(bytes)
}

impl BookingPageContentV1 {
    fn check(&self) -> Result<()> {
        format::check_version(PAGE, self.v, self.min, BOOKING_PAGE_VERSION)?;
        format::check_extra(PAGE, &self.extra)?;
        text(PAGE, "the title", &self.title, 1, MAX_TITLE_CHARS)?;
        text(
            PAGE,
            "the description",
            &self.description,
            0,
            MAX_DESCRIPTION_CHARS,
        )?;
        text(PAGE, "the location", &self.location, 0, MAX_LOCATION_CHARS)?;
        if self.owner.incarnation.is_empty() || self.owner.incarnation.len() > 255 {
            return Err(CryptoError::InvalidInput(format!(
                "{PAGE}: no owner incarnation"
            )));
        }
        self.request_key()?;
        Ok(())
    }

    /// The owner's request key, checked for length.
    pub fn request_key(&self) -> Result<Vec<u8>> {
        let key = STANDARD
            .decode(&self.owner.request_key)
            .map_err(|_| CryptoError::InvalidInput(format!("{PAGE}: the request key is base64")))?;
        if key.len() != hpke_xwing::PUBLIC_KEY_LEN {
            return Err(CryptoError::InvalidLength {
                expected: hpke_xwing::PUBLIC_KEY_LEN,
                got: key.len(),
            });
        }
        Ok(key)
    }

    /// A page's content for `identity`'s account: its request key is the
    /// account's X-Wing public key.
    pub fn new(
        title: &str,
        description: &str,
        location: &str,
        owner: &AccountRef,
        identity: &AccountIdentityKeysV1,
    ) -> Result<Self> {
        let content = Self {
            v: BOOKING_PAGE_VERSION,
            min: None,
            title: title.to_owned(),
            description: description.to_owned(),
            location: location.to_owned(),
            owner: BookingOwnerV1 {
                account: owner.clone(),
                incarnation: identity.incarnation_id(),
                request_key: STANDARD.encode(identity.drive_xwing_public_key()),
            },
            extra: Extra::new(),
        };
        content.check()?;
        Ok(content)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self> {
        format::check_json_version(PAGE, bytes, BOOKING_PAGE_VERSION)?;
        let content: Self = serde_json::from_slice(bytes)
            .map_err(|_| CryptoError::InvalidInput(format!("{PAGE} does not decode")))?;
        content.check()?;
        Ok(content)
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        self.check()?;
        encode_json(PAGE, self)
    }
}

impl BookingRequestV1 {
    fn check(&self) -> Result<()> {
        format::check_version(REQUEST, self.v, self.min, BOOKING_REQUEST_VERSION)?;
        format::check_extra(REQUEST, &self.extra)?;
        text(REQUEST, "the name", &self.name, 1, MAX_NAME_CHARS)?;
        text(REQUEST, "the note", &self.note, 0, MAX_NOTE_CHARS)?;
        let email = self.email.as_str();
        let at = email.find('@');
        if email.len() > MAX_EMAIL_LEN
            || email.chars().any(|c| c.is_whitespace() || c.is_control())
            || !at.is_some_and(|at| at > 0 && at + 1 < email.len())
        {
            return Err(CryptoError::InvalidInput(format!(
                "{REQUEST}: the email is an address"
            )));
        }
        if self.end <= self.start {
            return Err(CryptoError::InvalidInput(format!(
                "{REQUEST}: the slot ends after it starts"
            )));
        }
        if self.time_zone.is_empty()
            || self.time_zone.len() > MAX_TIME_ZONE_LEN
            || self
                .time_zone
                .chars()
                .any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(CryptoError::InvalidInput(format!(
                "{REQUEST}: the time zone is an IANA name"
            )));
        }
        Ok(())
    }

    pub fn decode(bytes: &[u8]) -> Result<Self> {
        format::check_json_version(REQUEST, bytes, BOOKING_REQUEST_VERSION)?;
        let request: Self = serde_json::from_slice(bytes)
            .map_err(|_| CryptoError::InvalidInput(format!("{REQUEST} does not decode")))?;
        request.check()?;
        Ok(request)
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        self.check()?;
        encode_json(REQUEST, self)
    }
}

/// The version and the page id, length-prefixed.
fn page_context(page_id: &str) -> Result<Vec<u8>> {
    if page_id.is_empty() || page_id.len() > 255 {
        return Err(CryptoError::InvalidInput(
            "a booking page id is 1 to 255 bytes".into(),
        ));
    }
    let mut out = vec![BOOKING_ENVELOPE_VERSION, page_id.len() as u8];
    out.extend_from_slice(page_id.as_bytes());
    Ok(out)
}

fn page_aead(secret: &BookingSecret, context: &[u8]) -> Result<Aead> {
    let mut key = Zeroizing::new([0u8; 32]);
    kdf(
        Suite::V1,
        secret.as_bytes(),
        crate::labels::CALENDAR_BOOKING_PAGE_V1,
        context,
        key.as_mut(),
    )?;
    Aead::new(Suite::V1, key.as_ref())
}

fn envelope_body<'a>(what: &str, sealed: &'a [u8]) -> Result<&'a [u8]> {
    match sealed.split_first() {
        Some((&BOOKING_ENVELOPE_VERSION, body)) => Ok(body),
        Some((version, _)) if *version > BOOKING_ENVELOPE_VERSION => Err(CryptoError::NewerThanMe(
            format!("{what} envelope v{version}"),
        )),
        _ => Err(CryptoError::InvalidInput(format!("not a {what} envelope"))),
    }
}

/// A page's content sealed under its link's secret:
/// `version ‖ nonce ‖ ciphertext` (XChaCha20-Poly1305), the page id bound in.
pub fn seal_booking_page(
    secret: &BookingSecret,
    page_id: &str,
    content: &BookingPageContentV1,
) -> Result<Vec<u8>> {
    seal_booking_page_with(secret, page_id, content, None)
}

fn seal_booking_page_with(
    secret: &BookingSecret,
    page_id: &str,
    content: &BookingPageContentV1,
    nonce: Option<&[u8]>,
) -> Result<Vec<u8>> {
    let context = page_context(page_id)?;
    let aead = page_aead(secret, &context)?;
    let plain = Zeroizing::new(content.encode()?);
    let body = match nonce {
        Some(nonce) => {
            let mut out = nonce.to_vec();
            out.extend(aead.seal_with_nonce(nonce, &context, &plain)?);
            out
        }
        None => aead.seal(&context, &plain)?,
    };
    let mut out = vec![BOOKING_ENVELOPE_VERSION];
    out.extend(body);
    Ok(out)
}

/// Opens what [`seal_booking_page`] sealed; refused under any other secret
/// or page.
pub fn open_booking_page(
    secret: &BookingSecret,
    page_id: &str,
    sealed: &[u8],
) -> Result<BookingPageContentV1> {
    let context = page_context(page_id)?;
    let aead = page_aead(secret, &context)?;
    let plain = aead.open(&context, envelope_body(PAGE, sealed)?)?;
    BookingPageContentV1::decode(&plain)
}

/// What the page's visitor shows the server: derived from the secret and
/// bound to the page. The server keeps its SHA-256.
pub fn booking_access_proof(secret: &BookingSecret, page_id: &str) -> Result<[u8; 32]> {
    let context = page_context(page_id)?;
    let mut proof = [0u8; 32];
    kdf(
        Suite::V1,
        secret.as_bytes(),
        crate::labels::CALENDAR_BOOKING_ACCESS_V1,
        &context,
        &mut proof,
    )?;
    Ok(proof)
}

/// The proof as the request header carries it: base64url without padding.
pub fn booking_access_proof_text(secret: &BookingSecret, page_id: &str) -> Result<String> {
    Ok(URL_SAFE_NO_PAD.encode(booking_access_proof(secret, page_id)?))
}

/// The owner's copy's envelope version (its "number").
pub const OWNER_SECRET_VERSION: u32 = 1;

/// The secret, sealed by `owner` to itself (its account key) and signed by
/// it, bound to the page.
pub fn seal_owner_booking_secret(
    secret: &BookingSecret,
    page_id: &str,
    owner: &AccountRef,
    identity: &AccountIdentityKeysV1,
) -> Result<CalendarBookingSecretEnvelopeV1> {
    let incarnation = identity.incarnation_id();
    CalendarBookingSecretEnvelopeV1::seal(
        secret.as_bytes(),
        page_id,
        OWNER_SECRET_VERSION,
        owner,
        &incarnation,
        identity.drive_signing_key(),
        owner,
        &incarnation,
        &identity.drive_xwing_public_key(),
    )
}

/// Opens what [`seal_owner_booking_secret`] sealed: refused unless the
/// owner's own key signed it for this page.
pub fn open_owner_booking_secret(
    envelope: &CalendarBookingSecretEnvelopeV1,
    page_id: &str,
    owner: &AccountRef,
    identity: &AccountIdentityKeysV1,
) -> Result<BookingSecret> {
    let incarnation = identity.incarnation_id();
    let bytes = Zeroizing::new(envelope.open(
        page_id,
        OWNER_SECRET_VERSION,
        owner,
        &incarnation,
        &identity.drive_signing_public_key(),
        owner,
        &incarnation,
        identity.drive_xwing_private_key(),
    )?);
    BookingSecret::from_bytes(&bytes)
}

/// HPKE's info and associated data for a request: the label, the page and
/// the slot's start.
fn request_context(page_id: &str, start: i64) -> Result<Vec<u8>> {
    let mut out = crate::labels::CALENDAR_BOOKING_REQUEST_HPKE_V1.to_vec();
    out.extend(page_context(page_id)?);
    out.extend_from_slice(&start.to_be_bytes());
    Ok(out)
}

/// A visitor's request, sealed to the owner's request key from the page's
/// content: `version ‖ encapsulated key ‖ ciphertext`.
pub fn seal_booking_request(
    content: &BookingPageContentV1,
    page_id: &str,
    request: &BookingRequestV1,
) -> Result<Vec<u8>> {
    let context = request_context(page_id, request.start)?;
    let plain = Zeroizing::new(request.encode()?);
    let sealed = hpke_seal(
        Suite::V1,
        &content.request_key()?,
        &context,
        &context,
        &plain,
    )?;
    let mut out = vec![BOOKING_ENVELOPE_VERSION];
    out.extend(sealed.encapsulated);
    out.extend(sealed.ciphertext);
    Ok(out)
}

/// Opens a request posted for the slot starting at `start` with the
/// owner's account key; refused for any other page or slot.
pub fn open_booking_request(
    identity: &AccountIdentityKeysV1,
    page_id: &str,
    start: i64,
    sealed: &[u8],
) -> Result<BookingRequestV1> {
    open_booking_request_with_seed(identity.drive_xwing_private_key(), page_id, start, sealed)
}

fn open_booking_request_with_seed(
    seed: &[u8; hpke_xwing::SEED_LEN],
    page_id: &str,
    start: i64,
    sealed: &[u8],
) -> Result<BookingRequestV1> {
    let body = envelope_body(REQUEST, sealed)?;
    if body.len() <= hpke_xwing::ENCAPSULATED_KEY_LEN {
        return Err(CryptoError::InvalidInput(format!("{REQUEST}: too short")));
    }
    let (encapsulated, ciphertext) = body.split_at(hpke_xwing::ENCAPSULATED_KEY_LEN);
    let context = request_context(page_id, start)?;
    let plain = hpke_open(
        Suite::V1,
        seed,
        encapsulated,
        &context,
        &context,
        ciphertext,
    )?;
    let request = BookingRequestV1::decode(&plain)?;
    if request.start != start {
        return Err(CryptoError::InvalidInput(format!(
            "{REQUEST}: names another slot than it was posted for"
        )));
    }
    Ok(request)
}

/// Fixed-nonce sealing, for checked-in vectors only.
#[cfg(feature = "test-vectors")]
pub mod vectors {
    use super::*;

    pub fn seal_booking_page(
        secret: &BookingSecret,
        page_id: &str,
        content: &BookingPageContentV1,
        nonce: &[u8],
    ) -> Result<Vec<u8>> {
        seal_booking_page_with(secret, page_id, content, Some(nonce))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owner() -> AccountRef {
        AccountRef {
            server: "kutup.test".into(),
            account_id: "6f1d8a52-6a0c-4f43-9a55-3c1a2b9d0e11".into(),
        }
    }

    fn content(seed: &[u8; 32]) -> BookingPageContentV1 {
        BookingPageContentV1 {
            v: 1,
            min: None,
            title: "Görüşme".into(),
            description: "Thirty minutes".into(),
            location: String::new(),
            owner: BookingOwnerV1 {
                account: owner(),
                incarnation: "inc-1".into(),
                request_key: STANDARD.encode(hpke_xwing::public_key(seed)),
            },
            extra: Extra::new(),
        }
    }

    fn request(start: i64) -> BookingRequestV1 {
        BookingRequestV1 {
            v: 1,
            min: None,
            name: "Ayşe Yılmaz".into(),
            email: "ayse@example.org".into(),
            note: String::new(),
            start,
            end: start + 1800,
            time_zone: "Europe/Istanbul".into(),
            extra: Extra::new(),
        }
    }

    #[test]
    fn a_page_opens_only_under_its_secret_and_id() {
        let secret = BookingSecret::generate();
        let page = content(&[7; 32]);
        let sealed = seal_booking_page(&secret, "page-1", &page).unwrap();
        assert_eq!(open_booking_page(&secret, "page-1", &sealed).unwrap(), page);
        assert!(open_booking_page(&secret, "page-2", &sealed).is_err());
        assert!(open_booking_page(&BookingSecret::generate(), "page-1", &sealed).is_err());
        let mut newer = sealed.clone();
        newer[0] = 2;
        assert!(open_booking_page(&secret, "page-1", &newer)
            .unwrap_err()
            .is_newer());
    }

    #[test]
    fn the_access_proof_is_bound_to_the_page() {
        let secret = BookingSecret::generate();
        let one = booking_access_proof(&secret, "page-1").unwrap();
        assert_ne!(one, booking_access_proof(&secret, "page-2").unwrap());
        assert_ne!(
            one,
            booking_access_proof(&BookingSecret::generate(), "page-1").unwrap()
        );
        // Not a calendar link's proof for the same id.
        assert_ne!(
            one,
            crate::calendar_link::link_access_proof(&secret, "page-1").unwrap()
        );
    }

    #[test]
    fn a_request_opens_for_its_page_and_slot_only() {
        let seed = [9u8; 32];
        let page = content(&seed);
        let ask = request(1_766_000_000);
        let sealed = seal_booking_request(&page, "page-1", &ask).unwrap();
        assert_eq!(
            open_booking_request_with_seed(&seed, "page-1", ask.start, &sealed).unwrap(),
            ask
        );
        assert!(open_booking_request_with_seed(&seed, "page-2", ask.start, &sealed).is_err());
        assert!(
            open_booking_request_with_seed(&seed, "page-1", ask.start + 1800, &sealed).is_err()
        );
        assert!(open_booking_request_with_seed(&[8; 32], "page-1", ask.start, &sealed).is_err());
    }

    #[test]
    fn fields_are_checked() {
        let seed = [9u8; 32];
        let mut page = content(&seed);
        page.title = String::new();
        assert!(page.encode().is_err());
        let mut page = content(&seed);
        page.owner.request_key = STANDARD.encode([1u8; 32]);
        assert!(page.encode().is_err());
        for email in ["", "no-at", "@x", "a@", "a b@c"] {
            let mut ask = request(0);
            ask.email = email.into();
            assert!(ask.encode().is_err(), "{email}");
        }
        let mut ask = request(0);
        ask.end = ask.start;
        assert!(ask.encode().is_err());
        let mut ask = request(0);
        ask.name = "x".repeat(MAX_NAME_CHARS + 1);
        assert!(ask.encode().is_err());
        assert!(BookingRequestV1::decode(
            br#"{"v":3,"min":2,"name":"a","email":"a@b","start":0,"end":1,"timeZone":"UTC"}"#
        )
        .unwrap_err()
        .is_newer());
    }

    #[test]
    fn a_newer_writers_fields_are_kept() {
        let bytes = br#"{"v":1,"name":"A","email":"a@b.c","start":0,"end":60,"timeZone":"UTC","phone":"+90"}"#;
        let read = BookingRequestV1::decode(bytes).unwrap();
        assert!(String::from_utf8(read.encode().unwrap())
            .unwrap()
            .contains(r#""phone":"+90""#));
    }
}
