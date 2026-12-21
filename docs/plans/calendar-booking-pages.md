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
- **The owner's copy of the secret**: a `CalendarLinkSecretEnvelopeV1` from
  the owner to itself, bound to `booking:<page id>`
  (`seal_owner_link_secret`'s envelope, its id domain kept apart from
  calendar links'), so Calendar can show the link again.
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

Two tables (migration `…_calendar_booking_pages`):

- `calendar_booking_pages`: id, account, calendar (cascade), access proof
  hash, sealed content, the owner's secret envelope, **readable**: slot
  length (minutes), ranges (JSON: weekly `{day, from, to}` in the page's
  time zone, or one-off `{start, end}` in UTC), time zone, minimum notice
  (minutes), how far ahead (days), conflict calendars (the page's own
  always counts), paused, created, updated.
- `calendar_booking_requests`: id, page (cascade), slot start and end,
  sealed request, created. **Unique (page, slot start)**: a slot is held
  once.

Owner API (signed in, the calendar's owner only):
`POST/GET /calendar/booking-pages`, `GET/PUT/DELETE
/calendar/booking-pages/{id}`, `GET /calendar/booking-pages/{id}/requests`,
`DELETE /calendar/booking-pages/{id}/requests/{request}` (done or declined).

Public API (no account, the access proof in `X-Kutup-Booking-Proof`):

- `GET /calendar/booking/{id}`: sealed content, slot length, time zone,
  whether paused.
- `GET /calendar/booking/{id}/slots?from&to`: **free slots** only: the
  ranges cut into slots, minus the minimum notice, minus **busy times** of
  the conflict calendars (`calendar_busy::blocks`, recurrences expanded,
  as busy links answer them), minus slots held by requests on **any** of
  the owner's pages. Nothing else of an event leaves.
- `POST /calendar/booking/{id}/requests` { start, sealed }: the slot must
  be one the page offers and still free, checked under a per-account
  advisory lock with the insert (two visitors racing get one 201 and one
  `409 slotTaken`).

Limits, all site settings (editable per account where they are per
account): `calendar.booking.pages` (pages per account, 20),
`calendar.booking.requests_per_day` (requests a page takes a day, 50),
`calendar.booking.requests_per_address` (per caller address an hour, 10),
`calendar.booking.horizon_days` (the furthest a page may offer, 90),
`calendar.booking.slots_per_page` (200, as Proton). New error codes go in
`docs/api.md`'s table.

## 5. The owner's Kutup completes a booking

While Calendar is open (at start, every minute, on focus), for each page
with requests:

1. Open the request (account key), check it names the slot it was posted
   for.
2. Make an ordinary event on the page's calendar, signed by the owner: the
   page's title, description and location, the slot's times, the visitor
   as an attendee (status needs-action), the owner as organizer.
3. Send the visitor the invitation through Mail's existing outside
   invitations (`invitationMail.ts`, the `.ics` `REQUEST`), from the
   owner's default address.
4. Delete the request. The event now holds the time (the page's calendar
   is always a conflict calendar).

A request whose event was made but whose mail failed keeps the event and
shows the failure on it, as any invitation send does. Until the request is
done the visitor's page says "Requested; you'll get an invitation by email
once it's confirmed."

## 6. What the server learns

Which calendar a page books into, its ranges, slot length and time zone,
when slots are offered and taken, how many requests come. Never the page's
title, description or location, nor who booked (name and email are sealed
to the owner). Proton's server learns the visitor's email and the event.

## 7. Slices

1. **Crypto, schema, server**: `calendar_booking.rs` + vectors + WASM, the
   migration, both APIs, slot computation, limits, live tests.
2. **The owner's pages**: Calendar's sidebar list (make, edit, copy link,
   pause, delete), the editor (title, description, location, length,
   weekly ranges drawn on a week grid as Proton's, one-off ranges, notice,
   horizon, conflict calendars).
3. **The visitor's page and completion**: `/book/<id>`, its slot picker
   (in the visitor's time zone), the request form, the completer (§5), held
   slots shown on the owner's grid as pending; browser specs.
