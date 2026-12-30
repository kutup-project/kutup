-- The browsers that say when someone shares something
-- (docs/plans/drive-invitations.md, slice 2): as
-- calendar_push_subscriptions, one per signed-in session.
CREATE TABLE drive_push_subscriptions (
    session_id uuid PRIMARY KEY REFERENCES auth_sessions (id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    endpoint text NOT NULL CHECK (char_length(endpoint) <= 2048),
    p256dh bytea NOT NULL CHECK (octet_length(p256dh) = 65),
    auth bytea NOT NULL CHECK (octet_length(auth) = 16),
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    UNIQUE (account_id, endpoint)
);
