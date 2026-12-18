# Calendar: a colour per event, yours only (design)

Status: **approved 2026-12-18** (the user: "mine only, encrypted"). The
Calendar parity row "Colour per event" ([`calendar-parity.md`](calendar-parity.md)).

## References

- **Proton** (`applications/calendar/.../inputs/EventColorSelect.tsx`): an
  event's `Color`, one of the accent palette, shown instead of its calendar's.
  Proton keeps it beside the event's reminders, readable by its server
  (`packages/shared/lib/calendar/formatData.ts`).
- **Google Calendar**: the colour you give an event is yours; others keep
  theirs.

## Kutup

**Yours, and the server never sees it.** Each person's colours live in an
account record of a new scope, `calendarEventColours`, one record per
calendar, sealed under the master key and filed under `hashed_object` of the
calendar id, exactly as `calendarSettings` is
(`crates/kutup-crypto/src/calendar_settings.rs`): the server learns that some
record exists for some calendar and roughly its size, never which events or
which colours. The account head covers the scope, so a server can't roll a
colour back.

A separate scope rather than a field of `calendarSettings`: that record is
fixed at 511 bytes, and making it larger would make open tabs of older
clients refuse it.

### Format

`{ "v": 1, "colours": { "<event UID>": "#rrggbb", … } }`

- Keyed by the event's **UID**: a series and its changed occurrences share
  one colour, as setting a colour on a repeating event in Proton does.
- A colour is `#` and six lowercase hex digits; the app offers Calendar's
  palette (`CALENDAR_COLORS`). Unknown fields kept (format-evolution).
- At most 2,000 events per calendar (a write past it drops the oldest-named); the plaintext is padded to 256-byte
  buckets, at most 64 KiB. Entries of deleted events stay until the record
  is dropped with its calendar (not pruned per event in this change).
- Purpose `CalendarEventColours = 38`, scope number 10, a per-account limit
  of records like the other scopes (`photos.records.library`'s pattern):
  `calendar.records.event_colours`.

### Behaviour

- The event's **popover** has **Colour**: the calendar's (default) or one of
  the palette, applied at once. In the popover, not the editor: a colour is
  yours, so it needs no right to edit the event, and members who can only
  read a calendar set theirs too.
- The grid, month chips, popovers and search results use the event's own
  colour, else its calendar's.
- Read-only members and people the calendar is shared with set their own
  colours the same way: the record is theirs.
- Busy-only and public calendar views are unchanged.

### Tests

Rust (format: canonical form, checks, unknown fields), unit (choosing the
colour, the fallback, pruning), browser spec: give an event a colour, see it
on the grid after a reload, set it back to the calendar's.

## As built

- Rust: `calendar_event_colours.rs` (`CalendarEventColoursV1`), purpose
  `CalendarEventColours = 38`, scope `calendarEventColours` = 10 (hashed
  ids), through the JSON scope records (`sealScopeRecord`,
  `openScopeRecord`). The server lists it among the head's scopes and caps
  its records with `calendar.records.event_colours` (500 per account). A
  scope the account's head does not yet cover reads as uncovered, and the
  first write adds it: existing accounts need nothing.
- Web: `@kutup/calendar-core/eventColours` (load, set, forget; the record
  goes when the calendar is deleted or left), the popover's choice
  (`EventColourChoice`) and the grid's lookup (`colourOf`).
- Tests: Rust format tests, unit tests, browser spec 245 (Calendar suite).
