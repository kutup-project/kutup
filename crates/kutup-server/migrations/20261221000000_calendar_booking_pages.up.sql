-- Calendar booking pages (docs/plans/calendar-booking-pages.md §4).
-- A page: its content sealed under the link's secret, the owner's own copy
-- of the secret, the access proof's hash, and its rules readable (as event
-- times are), so the server can offer free slots.
CREATE TABLE calendar_booking_pages (
    id uuid PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    calendar_id uuid NOT NULL REFERENCES calendars (id) ON DELETE CASCADE,
    access_proof_hash bytea NOT NULL CHECK (octet_length(access_proof_hash) = 32),
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 65536),
    owner_secret text NOT NULL CHECK (length(owner_secret) BETWEEN 1 AND 8192),
    -- kutup_crypto::calendar_booking_slots::BookingRulesV1.
    rules jsonb NOT NULL,
    -- Calendars whose events take slots away; the page's own always does.
    conflict_calendar_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(conflict_calendar_ids) <= 20),
    paused boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX calendar_booking_pages_account ON calendar_booking_pages (account_id);
CREATE INDEX calendar_booking_pages_calendar ON calendar_booking_pages (calendar_id);

-- A visitor's request, sealed to the owner, holding its slot until the
-- owner's Kutup makes the event. One per slot of a page; the owner's
-- account is kept on the row so a slot held on one page is taken on all.
CREATE TABLE calendar_booking_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    page_id uuid NOT NULL REFERENCES calendar_booking_pages (id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    slot_start timestamptz NOT NULL,
    slot_end timestamptz NOT NULL,
    sealed bytea NOT NULL CHECK (octet_length(sealed) BETWEEN 1 AND 65536),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (slot_end > slot_start),
    UNIQUE (page_id, slot_start)
);
CREATE INDEX calendar_booking_requests_account_slot ON calendar_booking_requests (account_id, slot_start);
CREATE INDEX calendar_booking_requests_page_created ON calendar_booking_requests (page_id, created_at);
