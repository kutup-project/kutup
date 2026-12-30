# Calendar: booking pages

Status: **approved 2026-12-21** (the user chose (A): the owner's Kutup sends
the invitation). Building in three slices (§7). The Calendar parity row
"Booking pages" ([`calendar-parity.md`](calendar-parity.md) §Booking pages).

## 1. What Proton does

(`applications/calendar/src/app/containers/bookings/`,
`applications/calendar/src/app/bookings/`, `packages/calendar/bookings/`)

- The owner makes a **booking page** for one calendar: a title, a
  description, a location or a Meet link, a slot length (default 30 min),
  weekly ranges (recurring; the default is weekdays 9–17) or one-off ranges,
  a minimum notice, and calendars whose events block slots. At most 200
  slots per page.
- A random 32-byte **secret** rides in the link's fragment. From it come the
  page's id and an AES key (HKDF with a salt and the calendar id) that seals
  the title, description and location. The slots are stored in the clear,
  each signed by the owner. The owner keeps the secret encrypted to their
  own key; the calendar key's fingerprint is signed into the page.
- A **visitor** opens the link without an account, sees the free slots (the
  ranges minus the owner's busy times, which Proton's server can read),
  picks one, gives a name and an email. Their browser builds the event,
  encrypted to the calendar key, and posts it with the invitation mail's
  text; the server adds the event to the calendar and mails the `.ics`.

## 2. What Kutup changes, and why

Two Kutup rules decide the shape:

1. **Every event part is signed by its author** and refused otherwise
   (`calendar_event.rs`). A visitor has no Kutup key, so the visitor cannot
   make the event. As for joining an album from a link
   ([`photos-join-from-link.md`](photos-join-from-link.md)), **a booking is
   a request that the owner's Kutup turns into the event**.
2. **The server learns no more than it must.** Proton's server learns the
   visitor's email (it sends the invitation). Here the visitor's name and
   email are sealed to the owner, and the owner's Kutup sends the
   invitation through Mail, **when Calendar is next open** (the user's
   choice (A), 2026-12-21): private, at the cost of a delay.

## 3. Keys

New module `crates/kutup-crypto/src/calendar_booking.rs`, after
`calendar_link.rs`:

- **The secret**: 32 random bytes, in the link's fragment:
  `https://calendar.<domain>/book/<page id>#<secret, base64url>`. The page
  id is the server's (a UUID), as for calendar links.
- **Access proof**: HKDF(secret, `kutup/calendar/booking-access/v1`, page
  id). The public endpoints serve nothing without it; the server keeps its
  SHA-256. The page's id alone opens nothing and books nothing.
- **The page's content**: sealed with XChaCha20-Poly1305 under
  HKDF(secret, `kutup/calendar/booking-page/v1`, page id), the page id as
  associated data: `BookingPageContentV1` { `v`, `min`, `title`,
  `description`, `location`, `owner` { account ref, incarnation, X-Wing
  public key } }. **The owner's request key rides inside**, so the server,
  lacking the secret, cannot put its own key in its place. (Proton signs
  the calendar key's fingerprint instead; Kutup's link gives the binding
  for free.)
- **The owner's copy of the secret**: a `CalendarBookingSecretEnvelopeV1`
  from the owner to itself, bound to the page (the calendar link
  envelope's shape with its own magic `KUTPBK1` and HPKE label, so neither
  passes for the other), so Calendar can show the link again.
- **A request**: X-Wing HPKE (base mode, the one suite, `hpke_xwing.rs`) to
  the owner's account key from the page's content; info and associated
  data `kutup/calendar/booking-request/v1` ‖ page id ‖ slot start (Unix
  seconds). Plaintext `BookingRequestV1` { `v`, `min`, `name`, `email`,
  `note`?, `start`, `end`, `timeZone` (the visitor's, for the invitation's
  text) }. The owner refuses a request whose `start`/`end` are not the
  slot it was posted for.

Vectors in `crates/kutup-crypto/tests/vectors/calendar-booking-v1.json`,
checked in Rust and WASM.

## 4. Server

As built in slice 1 (`crates/kutup-server/src/calendar_booking.rs`,
migration `20261221000000_calendar_booking_pages`; API in
[`../api.md`](../api.md) "Booking pages").

**Rules** are `kutup_crypto::calendar_booking_slots::BookingRulesV1`,
readable to the server as event times are: the page's IANA zone,
`slotMinutes` (5 to 480, steps of 5), `noticeMinutes`, `horizonDays`,
`weekly: [{ day, from, to }]` (ISO weekday, minutes after midnight,
wall-clock in the zone) and `oneOff: [{ start, end }]` (Unix seconds). The
same Rust cuts slots for the server and, through WASM, the browser's
preview; DST follows jiff's compatible disambiguation, and a full-day busy
block takes the page's local day.

Two tables:

- `calendar_booking_pages`: id (the client's UUID, its keys bound to it),
  account, calendar (cascade), access proof hash, sealed content, the
  owner's secret envelope, rules (JSON), conflict calendars, paused,
  created, updated.
- `calendar_booking_requests`: id, page (cascade), the owner's account,
  slot start and end, sealed request, created. **Unique (page, slot
  start)**; the owner's account on the row lets a slot held on one page
  take it on all the owner's pages.

**Conflict calendars are the owner's own calendars only** (and the page's
own always counts): busy times from a calendar someone else shared would
tell strangers about that person's time.

Owner API (signed in): `POST/GET /calendar/booking-pages`, `PUT/DELETE
/calendar/booking-pages/{id}`, `GET /calendar/booking-requests` (every
page's, for the completer), `DELETE /calendar/booking-requests/{id}`.

Public API (no account; the access proof in `X-Kutup-Booking-Proof`, a
missing or wrong one the same `404` as no page; public sharing's site and
account switches apply, as for calendar links):

- `GET /calendar/booking/{id}`: sealed content, slot length, zone,
  horizon, whether paused.
- `GET /calendar/booking/{id}/slots?from&to` (up to 42 days): offered,
  minus busy times (`calendar_busy::blocks`, recurrences expanded), minus
  slots held on any of the owner's pages. Nothing else of an event leaves.
- `POST /calendar/booking/{id}/requests` { start, sealed }: the slot must be
  offered and free, checked and inserted under a per-owner advisory lock
  (two visitors racing get one `201` and one `409 slotTaken`).

Limits, all site settings, per account: `calendar.booking.pages` (20),
`calendar.booking.requests_per_day` (per page, 50),
`calendar.booking.horizon_days` (90), `calendar.booking.ranges` (200),
`calendar.booking.open_requests` (200 waiting for the owner's Kutup); rate
limits `calendar.rate.booking_fetches` (30 a minute per address) and
`calendar.rate.booking_requests` (10 an hour per address). Error codes:
`bookingRules`, `bookingHorizon`, `bookingRanges`, `notOwnCalendar`,
`bookingPagesLimit`, `slotNotOffered`, `slotTaken`, `bookingPaused`,
`bookingDayLimit`, `openBookingsLimit`.

Tests: `crates/kutup-crypto` unit tests and `calendar-booking-v1.json`
vectors (Rust and WASM); `crates/kutup-server/tests/calendar_booking_live.rs`
in the live gate.

## 5. The owner's Kutup completes a booking

As built (`calendar-core/bookings.ts` `completeBookings`, run by
`features/booking/useBookingCompleter.ts` in Calendar's shell): while
Calendar is open, at start, every minute and when the tab comes back, one
pass at a time (asked for during one, another follows it; one that failed or
left a request tries again after 10 seconds, three times):

1. `GET /calendar/booking-requests`; each request opened with the account
   key, and refused unless it names the slot it was posted for (start and
   end).
2. An ordinary event on the page's calendar, signed by the owner, through
   the same path as an event with participants (`saveInvitedEvent`): the
   page's title and location, its description plus the visitor's note, the
   slot's times, the visitor as attendee, the owner's address as organizer.
   The `.ics` `REQUEST` goes to the visitor through Mail, as to any
   participant (Kutup addresses inside Kutup, others by Mail's outside
   sending).
3. The request deleted; the event now holds the time.

The event's id is the request's id and its UID `booking-<request id>@<domain>`,
so a pass that made the event but could not delete the request finds the
UID taken (`uidTaken`) next time and only deletes it: a booking never
becomes two events. A request that does not open, or whose page or
calendar is gone, is dropped. A visitor who gave one of the owner's own
addresses gets the event without an invitation. If the invitation fails to
send, the event is kept and Calendar says so ("open the event to invite
them again"); the request is not kept for it.

The visitor's page says "Requested; you'll get an invitation at <email>
once it's confirmed" until then.

## 6. What the server learns

Which calendar a page books into, its ranges, slot length and time zone,
when slots are offered and taken, how many requests come. Never the page's
title, description or location, nor who booked (name and email are sealed
to the owner). Proton's server learns the visitor's email and the event.

## 7. Slices

All three built on `feat/calendar-booking-pages` (2026-12-21). The weekly
hours are edited as spans per weekday (several a day) rather than drawn on
a week grid as Proton's; the rules are the same, so a grid editor can come
later without a format change.


1. **Crypto, schema, server**: `calendar_booking.rs` + vectors + WASM, the
   migration, both APIs, slot computation, limits, live tests.
2. **The owner's pages**: Calendar's sidebar list (make, edit, copy link,
   pause, delete), the editor (title, description, location, length,
   weekly ranges drawn on a week grid as Proton's, one-off ranges, notice,
   horizon, conflict calendars).
3. **The visitor's page and completion**: `/book/<id>`, its slot picker
   (in the visitor's time zone), the request form, the completer (§5), held
   slots shown on the owner's grid as pending; browser specs.
