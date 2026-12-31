//! Calendar booking pages (docs/plans/calendar-booking-pages.md §4) against
//! a live server: the owner's pages and their checks, the public page behind
//! its access proof, free slots (busy times of conflict calendars and slots
//! held on any of the owner's pages taken out), a request sealed to the
//! owner and held once, its completion, pausing and deleting. Needs
//! `KUTUP_LIVE_SERVER`. The client side is the Rust core, as the browser
//! runs it through WASM.

use reqwest::blocking::Client;
use reqwest::StatusCode;
use serde_json::{json, Value};

use kutup_crypto::calendar::{
    self as cal, Passphrase, SealedEventV1, SealedMetadataV1, UnlockedCalendarKey,
    FIRST_KEY_GENERATION,
};
use kutup_crypto::calendar_booking::{
    self as booking, BookingPageContentV1, BookingRequestV1, BookingSecret,
    CalendarBookingSecretEnvelopeV1,
};
use kutup_crypto::calendar_event::{EventFieldsV1, TimeV1};
use kutup_crypto::mail_key::{self, MailKeyEntryV1, MailKeyListV1, DEFAULT_FLAGS};

mod common;
use common::*;

/// An account with an address key, as the Account app sets one up.
struct Person {
    user: User,
    address_id: String,
    secret_key: Vec<u8>,
}

fn person(c: &Client, base: &str) -> Person {
    let user = register(c, base);
    let addresses: Value = bearer(c.get(format!("{base}/api/v1/mail/addresses")), &user.token)
        .send()
        .unwrap()
        .json()
        .unwrap();
    let id = addresses[0]["id"].as_str().unwrap().to_string();
    let address = addresses[0]["address"].as_str().unwrap().to_string();
    let key = mail_key::generate_address_key(&address, 1_790_000_000).unwrap();
    let envelope = mail_key::seal_address_key(
        &user.master_key,
        kutup_crypto::account_record::MasterKeyGeneration::FIRST,
        &user.binding,
        &address,
        &key.secret_key,
    )
    .unwrap();
    let hex32 = |value: String| -> [u8; 32] { hex::decode(value).unwrap().try_into().unwrap() };
    let list = MailKeyListV1 {
        incarnation_id: hex32(user.identity.incarnation_id()),
        authority_key_id: hex32(user.identity.authority_key_id()),
        address: address.clone(),
        sequence: 1,
        previous_hash: None,
        issued_at: "2026-10-21T12:00:00Z".into(),
        keys: vec![MailKeyEntryV1::v4(
            key.fingerprint,
            key.sha256_fingerprint,
            true,
            DEFAULT_FLAGS,
        )],
    }
    .sign(user.identity.authority_signing_key())
    .unwrap();
    let r = bearer(
        c.post(format!("{base}/api/v1/mail/addresses/{id}/keys")),
        &user.token,
    )
    .json(&json!({
        "publicKey": b64(&key.public_key),
        "privateKeyEnvelope": b64(&envelope),
        "keyList": { "data": b64(&list.data), "signature": b64(&list.signature) },
    }))
    .send()
    .unwrap();
    assert!(r.status().is_success(), "add key: {}", r.status());
    Person {
        user,
        address_id: id,
        secret_key: key.secret_key.to_vec(),
    }
}

fn make_calendar(
    c: &Client,
    base: &str,
    owner: &Person,
    name: &str,
) -> (String, UnlockedCalendarKey) {
    let id = uuid::Uuid::new_v4();
    let passphrase = Passphrase::generate();
    let key = cal::generate_calendar_key(&passphrase, 1_790_000_000).unwrap();
    let share = cal::seal_own_passphrase(
        &passphrase,
        &id.to_string(),
        FIRST_KEY_GENERATION,
        &owner.user.person,
        &owner.user.identity,
    )
    .unwrap();
    let metadata = key
        .unlocked
        .seal_metadata(&id.to_string(), name, "", &owner.secret_key)
        .unwrap();
    let r = bearer(
        c.post(format!("{base}/api/v1/calendar/calendars")),
        &owner.user.token,
    )
    .json(&json!({
        "id": id,
        "publicKey": b64(&key.public_key),
        "lockedSecretKey": b64(&key.locked_secret_key),
        "passphraseShare": share.encode_b64().unwrap(),
        "metadata": SealedMetadataV1::of(&metadata),
    }))
    .send()
    .unwrap();
    assert_eq!(
        r.status(),
        StatusCode::CREATED,
        "{}",
        r.text().unwrap_or_default()
    );
    (id.to_string(), key.unlocked)
}

fn rfc3339(seconds: i64) -> String {
    time::OffsetDateTime::from_unix_timestamp(seconds)
        .unwrap()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap()
}

/// A busy event in `calendar`, `[start, end)` in Unix seconds.
fn busy_event(
    c: &Client,
    base: &str,
    author: &Person,
    calendar: &str,
    key: &UnlockedCalendarKey,
    start: i64,
    end: i64,
) {
    let fields = EventFieldsV1 {
        uid: format!("{}@kutup.test", uuid::Uuid::new_v4()),
        dtstamp: "2026-11-20T08:00:00Z".into(),
        created: None,
        start: TimeV1::Utc(rfc3339(start)),
        end: Some(TimeV1::Utc(rfc3339(end))),
        recurrence_id: None,
        rrule: None,
        exdates: Vec::new(),
        organizer: None,
        sequence: 0,
        summary: Some("Dentist".into()),
        description: None,
        location: None,
        conference: None,
        status: Some("confirmed".into()),
        transp: Some("opaque".into()),
        comment: None,
        other: Vec::new(),
        signed_other: Vec::new(),
        calendar_other: Vec::new(),
        comment_other: Vec::new(),
    };
    let sealed = key
        .seal_event(&fields.to_parts().unwrap(), &author.secret_key, None, None)
        .unwrap();
    let r = bearer(
        c.post(format!("{base}/api/v1/calendar/calendars/{calendar}/events/sync")),
        &author.user.token,
    )
    .json(&json!({
        "addressId": author.address_id,
        "changes": [{ "create": { "id": uuid::Uuid::new_v4(), "event": SealedEventV1::of(&sealed) } }],
    }))
    .send()
    .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
}

fn code(r: reqwest::blocking::Response) -> (StatusCode, String) {
    let status = r.status();
    let body: Value = r.json().unwrap_or(Value::Null);
    (status, body["code"].as_str().unwrap_or_default().to_owned())
}

/// A page the owner made: its id and secret.
struct Page {
    id: String,
    secret: BookingSecret,
}

fn page_body(owner: &Person, calendar: &str, rules: Value, conflicts: &[&str]) -> (Page, Value) {
    let id = uuid::Uuid::new_v4().to_string();
    let secret = BookingSecret::generate();
    let content = BookingPageContentV1::new(
        "Tanışma",
        "Yarım saat",
        "",
        &owner.user.person,
        &owner.user.identity,
    )
    .unwrap();
    let body = json!({
        "id": id,
        "calendarId": calendar,
        "accessProof": booking::booking_access_proof_text(&secret, &id).unwrap(),
        "content": b64(&booking::seal_booking_page(&secret, &id, &content).unwrap()),
        "ownerSecret": booking::seal_owner_booking_secret(&secret, &id, &owner.user.person, &owner.user.identity)
            .unwrap()
            .encode_b64()
            .unwrap(),
        "rules": rules,
        "conflictCalendarIds": conflicts,
    });
    (Page { id, secret }, body)
}

fn create_page(
    c: &Client,
    base: &str,
    owner: &Person,
    body: &Value,
) -> reqwest::blocking::Response {
    bearer(
        c.post(format!("{base}/api/v1/calendar/booking-pages")),
        &owner.user.token,
    )
    .json(body)
    .send()
    .unwrap()
}

fn one_off(start: i64, end: i64) -> Value {
    json!({
        "v": 1,
        "timeZone": "Europe/Istanbul",
        "slotMinutes": 30,
        "noticeMinutes": 0,
        "horizonDays": 30,
        "oneOff": [{ "start": start, "end": end }],
    })
}

fn public(
    c: &Client,
    base: &str,
    page: &Page,
    path: &str,
    proof: Option<&str>,
) -> reqwest::blocking::Response {
    let mut r = c.get(format!("{base}/api/v1/calendar/booking/{}{path}", page.id));
    let proof = proof
        .map(str::to_owned)
        .unwrap_or_else(|| booking::booking_access_proof_text(&page.secret, &page.id).unwrap());
    if !proof.is_empty() {
        r = r.header("X-Kutup-Booking-Proof", proof);
    }
    r.send().unwrap()
}

fn slots(c: &Client, base: &str, page: &Page, from: i64, to: i64) -> Vec<i64> {
    let r = public(c, base, page, &format!("/slots?from={from}&to={to}"), None);
    assert_eq!(r.status(), StatusCode::OK);
    let body: Value = r.json().unwrap();
    body["slots"]
        .as_array()
        .unwrap()
        .iter()
        .map(|slot| slot["start"].as_i64().unwrap())
        .collect()
}

fn ask(c: &Client, base: &str, page: &Page, start: i64, name: &str) -> reqwest::blocking::Response {
    let r = public(c, base, page, "", None);
    let opened: Value = r.json().unwrap();
    let content = booking::open_booking_page(
        &page.secret,
        &page.id,
        &b64_decode(opened["content"].as_str().unwrap()),
    )
    .unwrap();
    let request = BookingRequestV1 {
        v: 1,
        min: None,
        name: name.into(),
        email: "visitor@example.org".into(),
        note: String::new(),
        start,
        end: start + 1800,
        time_zone: "Europe/Istanbul".into(),
        extra: Default::default(),
    };
    let sealed = booking::seal_booking_request(&content, &page.id, &request).unwrap();
    c.post(format!(
        "{base}/api/v1/calendar/booking/{}/requests",
        page.id
    ))
    .header(
        "X-Kutup-Booking-Proof",
        booking::booking_access_proof_text(&page.secret, &page.id).unwrap(),
    )
    .json(&json!({ "start": start, "sealed": b64(&sealed) }))
    .send()
    .unwrap()
}

fn live() -> Option<String> {
    match std::env::var("KUTUP_LIVE_SERVER") {
        Ok(base) => Some(base.trim_end_matches('/').to_string()),
        Err(_) => {
            eprintln!("KUTUP_LIVE_SERVER not set; skipping");
            None
        }
    }
}

#[test]
fn booking_pages_offer_hold_and_complete_slots() {
    let Some(base) = live() else { return };
    let c = client();
    let owner = person(&c, &base);
    let stranger = person(&c, &base);
    let (work, _) = make_calendar(&c, &base, &owner, "Work");
    let (home, home_key) = make_calendar(&c, &base, &owner, "Home");
    let (theirs, _) = make_calendar(&c, &base, &stranger, "Theirs");

    // Tomorrow 10:00–12:00 UTC: four half-hour slots.
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    let day = (now / 86_400 + 1) * 86_400;
    let (ten, twelve) = (day + 10 * 3600, day + 12 * 3600);

    // Checks: the format, the horizon, the calendars being the owner's.
    let (_, mut body) = page_body(&owner, &work, one_off(ten, twelve), &[]);
    body["rules"]["slotMinutes"] = json!(7);
    assert_eq!(
        code(create_page(&c, &base, &owner, &body)),
        (StatusCode::BAD_REQUEST, "bookingRules".into())
    );
    let (_, mut body) = page_body(&owner, &work, one_off(ten, twelve), &[]);
    body["rules"]["horizonDays"] = json!(200);
    assert_eq!(
        code(create_page(&c, &base, &owner, &body)),
        (StatusCode::BAD_REQUEST, "bookingHorizon".into())
    );
    let (_, body) = page_body(&owner, &theirs, one_off(ten, twelve), &[]);
    assert_eq!(
        code(create_page(&c, &base, &owner, &body)),
        (StatusCode::BAD_REQUEST, "notOwnCalendar".into())
    );
    let (_, body) = page_body(&owner, &work, one_off(ten, twelve), &[&theirs]);
    assert_eq!(
        code(create_page(&c, &base, &owner, &body)),
        (StatusCode::BAD_REQUEST, "notOwnCalendar".into())
    );

    let (page, body) = page_body(&owner, &work, one_off(ten, twelve), &[&home]);
    let r = create_page(&c, &base, &owner, &body);
    assert_eq!(r.status(), StatusCode::CREATED);
    let made: Value = r.json().unwrap();
    // The owner shows the link again from its own copy.
    let envelope =
        CalendarBookingSecretEnvelopeV1::decode_b64(made["ownerSecret"].as_str().unwrap()).unwrap();
    let again = booking::open_owner_booking_secret(
        &envelope,
        &page.id,
        &owner.user.person,
        &owner.user.identity,
    )
    .unwrap();
    assert_eq!(again.to_url(), page.secret.to_url());
    // The same id again is taken.
    assert_eq!(
        create_page(&c, &base, &owner, &body).status(),
        StatusCode::CONFLICT
    );

    // The public page: nothing without the proof, or with a wrong one.
    assert_eq!(
        public(&c, &base, &page, "", Some("")).status(),
        StatusCode::NOT_FOUND
    );
    let wrong = booking::booking_access_proof_text(&BookingSecret::generate(), &page.id).unwrap();
    assert_eq!(
        public(&c, &base, &page, "", Some(&wrong)).status(),
        StatusCode::NOT_FOUND
    );
    let r = public(&c, &base, &page, "", None);
    assert_eq!(r.status(), StatusCode::OK);
    let opened: Value = r.json().unwrap();
    assert_eq!(opened["slotMinutes"], 30);
    let content = booking::open_booking_page(
        &page.secret,
        &page.id,
        &b64_decode(opened["content"].as_str().unwrap()),
    )
    .unwrap();
    assert_eq!(content.title, "Tanışma");

    // Free slots: four, then three once Home (a conflict calendar) is busy
    // at 10:30.
    assert_eq!(
        slots(&c, &base, &page, day, day + 86_400),
        [ten, ten + 1800, ten + 3600, ten + 5400]
    );
    busy_event(&c, &base, &owner, &home, &home_key, ten + 1800, ten + 3600);
    assert_eq!(
        slots(&c, &base, &page, day, day + 86_400),
        [ten, ten + 3600, ten + 5400]
    );

    // A request holds its slot; the busy one and an unoffered time are refused.
    assert_eq!(
        ask(&c, &base, &page, ten, "Ayşe").status(),
        StatusCode::CREATED
    );
    assert_eq!(
        code(ask(&c, &base, &page, ten, "Can")),
        (StatusCode::CONFLICT, "slotTaken".into())
    );
    assert_eq!(
        code(ask(&c, &base, &page, ten + 1800, "Can")),
        (StatusCode::CONFLICT, "slotTaken".into())
    );
    assert_eq!(
        code(ask(&c, &base, &page, ten + 900, "Can")),
        (StatusCode::BAD_REQUEST, "slotNotOffered".into())
    );
    assert_eq!(
        slots(&c, &base, &page, day, day + 86_400),
        [ten + 3600, ten + 5400]
    );

    // Held on one page is taken on the owner's others.
    let (other, body) = page_body(&owner, &home, one_off(ten, twelve), &[]);
    assert_eq!(
        create_page(&c, &base, &owner, &body).status(),
        StatusCode::CREATED
    );
    assert_eq!(
        slots(&c, &base, &other, day, day + 86_400),
        [ten + 3600, ten + 5400]
    );

    // Two visitors after one slot: one gets it.
    let racers: Vec<_> = (0..2)
        .map(|i| {
            let (c, base) = (c.clone(), base.clone());
            let page = Page {
                id: page.id.clone(),
                secret: BookingSecret::from_url(&page.secret.to_url()).unwrap(),
            };
            std::thread::spawn(move || {
                ask(&c, &base, &page, ten + 3600, &format!("Racer {i}")).status()
            })
        })
        .collect();
    let mut outcomes: Vec<StatusCode> = racers.into_iter().map(|r| r.join().unwrap()).collect();
    outcomes.sort();
    assert_eq!(outcomes, [StatusCode::CREATED, StatusCode::CONFLICT]);

    // The owner's Kutup reads the requests: sealed to it, bound to the slot.
    let r = bearer(
        c.get(format!("{base}/api/v1/calendar/booking-requests")),
        &owner.user.token,
    )
    .send()
    .unwrap();
    let requests: Vec<Value> = r.json().unwrap();
    assert_eq!(requests.len(), 2);
    let first = &requests[0];
    assert_eq!(first["pageId"], page.id.as_str());
    let opened = booking::open_booking_request(
        &owner.user.identity,
        &page.id,
        first["start"].as_i64().unwrap(),
        &b64_decode(first["sealed"].as_str().unwrap()),
    )
    .unwrap();
    assert_eq!((opened.name.as_str(), opened.start), ("Ayşe", ten));
    // Not the stranger's to read or remove.
    let r = bearer(
        c.get(format!("{base}/api/v1/calendar/booking-requests")),
        &stranger.user.token,
    )
    .send()
    .unwrap();
    assert_eq!(r.json::<Vec<Value>>().unwrap().len(), 0);
    let request_id = first["id"].as_str().unwrap();
    let r = bearer(
        c.delete(format!(
            "{base}/api/v1/calendar/booking-requests/{request_id}"
        )),
        &stranger.user.token,
    )
    .send()
    .unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    // Completed (the event would now hold it): the slot is free again here.
    let r = bearer(
        c.delete(format!(
            "{base}/api/v1/calendar/booking-requests/{request_id}"
        )),
        &owner.user.token,
    )
    .send()
    .unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        slots(&c, &base, &page, day, day + 86_400),
        [ten, ten + 5400]
    );

    // Paused: no slots, no requests.
    let r = bearer(
        c.put(format!("{base}/api/v1/calendar/booking-pages/{}", page.id)),
        &owner.user.token,
    )
    .json(&json!({ "paused": true }))
    .send()
    .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert!(slots(&c, &base, &page, day, day + 86_400).is_empty());
    assert_eq!(
        code(ask(&c, &base, &page, ten, "Deniz")),
        (StatusCode::CONFLICT, "bookingPaused".into())
    );

    // The owner lists its pages; a stranger cannot change or delete them.
    let r = bearer(
        c.get(format!("{base}/api/v1/calendar/booking-pages")),
        &owner.user.token,
    )
    .send()
    .unwrap();
    let pages: Vec<Value> = r.json().unwrap();
    assert_eq!(pages.len(), 2);
    let r = bearer(
        c.delete(format!("{base}/api/v1/calendar/booking-pages/{}", page.id)),
        &stranger.user.token,
    )
    .send()
    .unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);

    // Deleted: its link opens nothing, its requests are gone.
    let r = bearer(
        c.delete(format!("{base}/api/v1/calendar/booking-pages/{}", page.id)),
        &owner.user.token,
    )
    .send()
    .unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        public(&c, &base, &page, "", None).status(),
        StatusCode::NOT_FOUND
    );
    let r = bearer(
        c.get(format!("{base}/api/v1/calendar/booking-requests")),
        &owner.user.token,
    )
    .send()
    .unwrap();
    assert!(r.json::<Vec<Value>>().unwrap().is_empty());

    // A calendar's deletion takes its pages with it; nothing stays charged.
    for (person, calendar) in [(&owner, &work), (&owner, &home), (&stranger, &theirs)] {
        let r = bearer(
            c.delete(format!("{base}/api/v1/calendar/calendars/{calendar}")),
            &person.user.token,
        )
        .send()
        .unwrap();
        assert_eq!(r.status(), StatusCode::NO_CONTENT);
    }
    let r = bearer(
        c.get(format!("{base}/api/v1/calendar/booking-pages")),
        &owner.user.token,
    )
    .send()
    .unwrap();
    assert!(r.json::<Vec<Value>>().unwrap().is_empty());
    assert_eq!(
        public(&c, &base, &other, "", None).status(),
        StatusCode::NOT_FOUND
    );
    for person in [&owner, &stranger] {
        let r = bearer(
            c.get(format!("{base}/api/v1/account/storage")),
            &person.user.token,
        )
        .send()
        .unwrap();
        assert_eq!(
            r.json::<Value>().unwrap()["calendar"]["bytes"].as_i64(),
            Some(0)
        );
    }
}

/// An operator's block on one booking page, and on a calendar's link: found
/// by the address's id, refused to visitors, and not gone around by making
/// another link; lifted, both open again (docs/plans/server-personal-data.md,
/// A11).
#[test]
fn an_operator_blocks_a_booking_page_and_a_calendars_links() {
    let Some(base) = live() else { return };
    let Ok(admin) = std::env::var("KUTUP_LIVE_ADMIN") else {
        eprintln!("KUTUP_LIVE_ADMIN unset; skipping");
        return;
    };
    let c = client();
    let (name, password) = admin.split_once(':').expect("name:password");
    let admin = admin_token(&c, &base, password, name);
    let owner = person(&c, &base);
    let (work, _) = make_calendar(&c, &base, &owner, "Work");
    let (home, _) = make_calendar(&c, &base, &owner, "Home");
    let day = (time::OffsetDateTime::now_utc().unix_timestamp() / 86_400 + 1) * 86_400;
    let rules = || one_off(day + 36_000, day + 43_200);
    let (page, body) = page_body(&owner, &work, rules(), &[]);
    assert_eq!(
        create_page(&c, &base, &owner, &body).status(),
        StatusCode::CREATED
    );
    let (other_page, body) = page_body(&owner, &work, rules(), &[]);
    assert_eq!(
        create_page(&c, &base, &owner, &body).status(),
        StatusCode::CREATED
    );
    let links = |calendar: &str| format!("{base}/api/v1/calendar/calendars/{calendar}/links");
    let make_link = |calendar: &str| {
        let id = uuid::Uuid::new_v4().to_string();
        let r = bearer(c.post(links(calendar)), &owner.user.token)
            .json(&json!({ "id": id, "kind": "busy" }))
            .send()
            .unwrap();
        (id, r)
    };
    let (link, r) = make_link(&work);
    assert_eq!(r.status(), StatusCode::CREATED);
    let (second, _) = make_link(&work);
    let (elsewhere, _) = make_link(&home);
    // Every public answer of a link: its page, its times and its feed.
    let visit = |link: &str| -> Vec<(StatusCode, String)> {
        [
            "",
            "/busy?start=2026-12-05T00:00:00Z&end=2026-12-06T00:00:00Z",
            "/calendar.ics",
        ]
        .iter()
        .map(|rest| {
            let r = c
                .get(format!("{base}/api/v1/calendar/links/{link}{rest}"))
                .send()
                .unwrap();
            if r.status() == StatusCode::OK {
                (StatusCode::OK, String::new())
            } else {
                code(r)
            }
        })
        .collect()
    };
    let open = |answers: &[(StatusCode, String)]| answers.iter().all(|a| a.0 == StatusCode::OK);
    assert!(open(&visit(&link)));

    let lookup = |kind: &str, id: &str| {
        bearer(
            c.post(format!("{base}/api/v1/admin/public-links/lookup")),
            &admin,
        )
        .json(&json!({ "kind": kind, "token": id }))
        .send()
        .unwrap()
    };
    let found: Value = lookup("calendar", &link).json().unwrap();
    assert_eq!(found["ownerAccountId"], owner.user.id.as_str());
    assert_eq!(found["shareType"], "calendar");
    // An id is looked for only as what the address says it is.
    assert_eq!(lookup("bookingPage", &link).status(), StatusCode::NOT_FOUND);
    assert_eq!(lookup("calendar", "x").status(), StatusCode::NOT_FOUND);
    assert_eq!(lookup("bookingPage", &page.id).status(), StatusCode::OK);

    let block_url = |of: &str, id: &str| format!("{base}/api/v1/admin/{of}/{id}/block");
    let block = |of: &str, id: &str, by: &str, reason: &str| {
        bearer(c.post(block_url(of, id)), by)
            .json(&json!({ "reason": reason, "reference": "order 19" }))
            .send()
            .unwrap()
            .status()
    };
    assert_eq!(
        block("calendar-links", &link, &owner.user.token, "legalOrder"),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        block("calendar-links", &link, &admin, "whim"),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        block("calendar-links", &page.id, &admin, "legalOrder"),
        StatusCode::NOT_FOUND
    );

    // A calendar's link: with it the calendar's others and new ones, not
    // another calendar's.
    assert_eq!(
        block("calendar-links", &link, &admin, "legalOrder"),
        StatusCode::NO_CONTENT
    );
    let legal = (
        StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS,
        "linkBlocked".to_owned(),
    );
    for id in [&link, &second] {
        assert!(visit(id).iter().all(|a| *a == legal), "{:?}", visit(id));
    }
    assert!(open(&visit(&elsewhere)));
    let refused = (StatusCode::CONFLICT, "targetBlocked".to_owned());
    assert_eq!(code(make_link(&work).1), refused);
    let listed: Value = bearer(c.get(links(&work)), &owner.user.token)
        .send()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(listed["links"][0]["blockedReason"], "legalOrder");
    // Deleting the link doesn't end the block, nor hide it.
    let r = bearer(
        c.delete(format!("{}/{link}", links(&work))),
        &owner.user.token,
    )
    .send()
    .unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    assert_eq!(code(make_link(&work).1), refused);
    let blocked = || -> Vec<String> {
        let all: Value = bearer(
            c.get(format!("{base}/api/v1/admin/public-links/blocked")),
            &admin,
        )
        .send()
        .unwrap()
        .json()
        .unwrap();
        all.as_array()
            .unwrap()
            .iter()
            .map(|l| l["shareId"].as_str().unwrap().to_owned())
            .collect()
    };
    assert!(blocked().contains(&link));
    assert_eq!(
        lookup("calendar", &link).json::<Value>().unwrap()["blockedReference"],
        "order 19"
    );

    // A booking page: itself alone. Blocked for abuse it is gone, not 451.
    assert_eq!(public(&c, &base, &page, "", None).status(), StatusCode::OK);
    assert_eq!(
        block("booking-pages", &page.id, &admin, "abuse"),
        StatusCode::NO_CONTENT
    );
    let gone = (StatusCode::GONE, "linkBlocked".to_owned());
    assert_eq!(code(public(&c, &base, &page, "", None)), gone);
    let times = format!("/slots?from={day}&to={}", day + 86_400);
    assert_eq!(code(public(&c, &base, &page, &times, None)), gone);
    // A request from a page opened before the block.
    let r = c
        .post(format!(
            "{base}/api/v1/calendar/booking/{}/requests",
            page.id
        ))
        .header(
            "X-Kutup-Booking-Proof",
            booking::booking_access_proof_text(&page.secret, &page.id).unwrap(),
        )
        .json(&json!({ "start": day + 36_000, "sealed": b64(b"sealed") }))
        .send()
        .unwrap();
    assert_eq!(code(r), gone);
    assert_eq!(
        public(&c, &base, &other_page, "", None).status(),
        StatusCode::OK
    );
    assert!(blocked().contains(&page.id));

    let lift = |of: &str, id: &str| {
        bearer(c.delete(block_url(of, id)), &admin)
            .send()
            .unwrap()
            .status()
    };
    assert_eq!(lift("booking-pages", &page.id), StatusCode::NO_CONTENT);
    assert_eq!(lift("calendar-links", &link), StatusCode::NO_CONTENT);
    assert_eq!(lift("calendar-links", &link), StatusCode::NOT_FOUND);
    assert_eq!(public(&c, &base, &page, "", None).status(), StatusCode::OK);
    assert!(open(&visit(&second)));
    assert_eq!(make_link(&work).1.status(), StatusCode::CREATED);
    purge_accounts(&c, &base, &[&owner.user]);
}
