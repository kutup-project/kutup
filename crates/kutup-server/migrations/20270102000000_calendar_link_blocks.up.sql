-- An operator's block on one calendar link or booking page
-- (docs/plans/server-personal-data.md, A11). Its own table, not columns on
-- the two: a link's owner may delete it and make another, and the block on
-- the calendar must hold. A calendar's link takes every link of the calendar
-- with it, as a folder's does in Drive.
CREATE TABLE calendar_link_blocks (
    kind text NOT NULL CHECK (kind IN ('calendar', 'bookingPage')),
    -- calendar_links.id or calendar_booking_pages.id; the row may be gone.
    link_id uuid NOT NULL,
    link_created_at timestamp with time zone NOT NULL,
    owner_account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    calendar_id uuid REFERENCES calendars (id) ON DELETE CASCADE,
    reason text NOT NULL CHECK (reason IN ('legalOrder', 'abuse', 'other')),
    reference text CHECK (char_length(reference) BETWEEN 1 AND 200),
    blocked_by_account_id uuid REFERENCES accounts (id) ON DELETE SET NULL,
    blocked_at timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, link_id),
    -- A booking page is blocked by itself: it may move to another calendar.
    CHECK ((kind = 'calendar') = (calendar_id IS NOT NULL))
);
CREATE INDEX calendar_link_blocks_calendar ON calendar_link_blocks (calendar_id);
CREATE INDEX calendar_link_blocks_owner ON calendar_link_blocks (owner_account_id);
