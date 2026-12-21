//! Checked-in vectors for calendar booking pages
//! (docs/plans/calendar-booking-pages.md §3): a page's content under its
//! link secret (a fixed nonce, so its bytes are exact), the page's access
//! proof (exact), the secret sealed to the owner's own account key, and a
//! visitor's request sealed to the owner (HPKE output is random, so the
//! request and the owner's copy are fixed values that must open, in Rust
//! here and in the browser through `scripts/test-crypto-wasm.mjs`).
//! Regenerate only for a deliberate format change:
//! `KUTUP_WRITE_BOOKING_VECTORS=1 cargo test -p kutup-crypto --features calendar,test-vectors --test calendar_booking_vectors -- --ignored`

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use serde::{Deserialize, Serialize};

use kutup_crypto::account_ref::AccountRef;
use kutup_crypto::account_roots::IdentityRoot;
use kutup_crypto::calendar_booking::{
    self, booking_access_proof_text, open_booking_page, open_booking_request,
    open_owner_booking_secret, seal_booking_request, seal_owner_booking_secret,
    BookingPageContentV1, BookingRequestV1, BookingSecret, CalendarBookingSecretEnvelopeV1,
};
use kutup_crypto::identity::AccountIdentityKeysV1;

const PATH: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/vectors/calendar-booking-v1.json"
);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Vectors {
    page_id: String,
    owner_account: String,
    owner_identity_root: String,
    /// The link's fragment.
    url_secret: String,
    /// What the page's content opens to (JSON text).
    content: String,
    /// The content under the link secret (fixed nonce).
    sealed_content: String,
    /// The access proof a visitor shows (base64url).
    access_proof: String,
    /// The secret, sealed by the owner to its own account key.
    owner_secret: String,
    /// A visitor's request (JSON text) and the slot it was posted for.
    request: String,
    request_start: i64,
    sealed_request: String,
    refused: Vec<Refused>,
}

#[derive(Serialize, Deserialize)]
struct Refused {
    why: String,
    /// `content` or `request`.
    kind: String,
    /// The page id (and, for a request, the slot start) it is opened for.
    page_id: String,
    start: i64,
    sealed: String,
}

const OWNER_ACCOUNT: &str = "aci:3b0f6a52-7c1e-4d8a-9f2b-5e6c7d8a9b0c@kutup.dev";
const PAGE_ID: &str = "4c2e8f1a-9b3d-4e6f-8a1c-2d3e4f5a6b7c";

fn identity(root: &[u8]) -> AccountIdentityKeysV1 {
    AccountIdentityKeysV1::derive(&IdentityRoot::from_bytes(root.try_into().unwrap())).unwrap()
}

fn b64(value: &str) -> Vec<u8> {
    STANDARD.decode(value).unwrap()
}

#[test]
#[ignore = "writes the vectors"]
fn write_vectors() {
    if std::env::var("KUTUP_WRITE_BOOKING_VECTORS").is_err() {
        return;
    }
    let owner_root = [0x5au8; 32];
    let owner: AccountRef = OWNER_ACCOUNT.parse().unwrap();
    let keys = identity(&owner_root);
    let secret = BookingSecret::from_bytes(&[0x3eu8; 32]).unwrap();
    let nonce = [0x22u8; 24];
    let content = BookingPageContentV1::new(
        "Tanışma görüşmesi",
        "Yarım saat, görüntülü.",
        "Kutup Meet",
        &owner,
        &keys,
    )
    .unwrap();
    let sealed_content =
        calendar_booking::vectors::seal_booking_page(&secret, PAGE_ID, &content, &nonce).unwrap();
    let start = 1_790_000_000;
    let request = BookingRequestV1::decode(
        format!(
            r#"{{"v":1,"name":"Ayşe Yılmaz","email":"ayse@example.org","note":"İlk görüşme","start":{start},"end":{},"timeZone":"Europe/Istanbul"}}"#,
            start + 1800
        )
        .as_bytes(),
    )
    .unwrap();
    let sealed_request = seal_booking_request(&content, PAGE_ID, &request).unwrap();
    let other_page = "5d3f9a2b-0c4e-4f7a-9b2d-3e4f5a6b7c8d";
    let mut tampered = sealed_content.clone();
    *tampered.last_mut().unwrap() ^= 1;
    let refused = vec![
        Refused {
            why: "another page's content".into(),
            kind: "content".into(),
            page_id: other_page.into(),
            start: 0,
            sealed: STANDARD.encode(&sealed_content),
        },
        Refused {
            why: "a changed tag".into(),
            kind: "content".into(),
            page_id: PAGE_ID.into(),
            start: 0,
            sealed: STANDARD.encode(&tampered),
        },
        Refused {
            why: "a request opened for another slot".into(),
            kind: "request".into(),
            page_id: PAGE_ID.into(),
            start: start + 1800,
            sealed: STANDARD.encode(&sealed_request),
        },
        Refused {
            why: "a request opened for another page".into(),
            kind: "request".into(),
            page_id: other_page.into(),
            start,
            sealed: STANDARD.encode(&sealed_request),
        },
    ];
    let vectors = Vectors {
        page_id: PAGE_ID.into(),
        owner_account: OWNER_ACCOUNT.into(),
        owner_identity_root: STANDARD.encode(owner_root),
        url_secret: secret.to_url(),
        content: String::from_utf8(content.encode().unwrap()).unwrap(),
        sealed_content: STANDARD.encode(&sealed_content),
        access_proof: booking_access_proof_text(&secret, PAGE_ID).unwrap(),
        owner_secret: seal_owner_booking_secret(&secret, PAGE_ID, &owner, &keys)
            .unwrap()
            .encode_b64()
            .unwrap(),
        request: String::from_utf8(request.encode().unwrap()).unwrap(),
        request_start: start,
        sealed_request: STANDARD.encode(&sealed_request),
        refused,
    };
    std::fs::write(PATH, serde_json::to_string_pretty(&vectors).unwrap() + "\n").unwrap();
}

#[test]
fn checked_in_vectors_hold() {
    let v: Vectors = serde_json::from_str(&std::fs::read_to_string(PATH).unwrap()).unwrap();
    let owner: AccountRef = v.owner_account.parse().unwrap();
    let keys = identity(&b64(&v.owner_identity_root));
    let secret = BookingSecret::from_url(&v.url_secret).unwrap();

    // The content opens to the text, and seals to the same bytes.
    let content = open_booking_page(&secret, &v.page_id, &b64(&v.sealed_content)).unwrap();
    assert_eq!(
        content,
        BookingPageContentV1::decode(v.content.as_bytes()).unwrap()
    );
    let nonce = &b64(&v.sealed_content)[1..25];
    assert_eq!(
        calendar_booking::vectors::seal_booking_page(&secret, &v.page_id, &content, nonce).unwrap(),
        b64(&v.sealed_content)
    );
    // The owner's request key is the account's.
    assert_eq!(
        content.request_key().unwrap(),
        keys.drive_xwing_public_key().to_vec()
    );
    assert_eq!(
        booking_access_proof_text(&secret, &v.page_id).unwrap(),
        v.access_proof
    );
    assert_eq!(URL_SAFE_NO_PAD.decode(&v.access_proof).unwrap().len(), 32);

    let envelope = CalendarBookingSecretEnvelopeV1::decode_b64(&v.owner_secret).unwrap();
    let opened = open_owner_booking_secret(&envelope, &v.page_id, &owner, &keys).unwrap();
    assert_eq!(opened.as_bytes(), secret.as_bytes());
    // Its own kind: not a calendar link's envelope for the same id.
    assert!(
        kutup_crypto::calendar_link::CalendarLinkSecretEnvelopeV1::decode_b64(&v.owner_secret)
            .is_err()
    );
    assert!(open_owner_booking_secret(
        &envelope,
        "5d3f9a2b-0c4e-4f7a-9b2d-3e4f5a6b7c8d",
        &owner,
        &keys
    )
    .is_err());

    let request =
        open_booking_request(&keys, &v.page_id, v.request_start, &b64(&v.sealed_request)).unwrap();
    assert_eq!(
        request,
        BookingRequestV1::decode(v.request.as_bytes()).unwrap()
    );

    for refused in &v.refused {
        let sealed = b64(&refused.sealed);
        let failed = match refused.kind.as_str() {
            "content" => open_booking_page(&secret, &refused.page_id, &sealed).is_err(),
            "request" => {
                open_booking_request(&keys, &refused.page_id, refused.start, &sealed).is_err()
            }
            other => panic!("unknown kind {other}"),
        };
        assert!(failed, "{} is refused", refused.why);
    }
}
