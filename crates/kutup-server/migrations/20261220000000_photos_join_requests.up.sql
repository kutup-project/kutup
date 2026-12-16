-- Join an album from its link (docs/plans/photos-join-from-link.md). The
-- owner turns joining on per link (off by default); a signed-in visitor who
-- holds the link files a request, and the owner's client completes it with
-- an ordinary signed share, then removes the request.
ALTER TABLE drive_public_shares ADD COLUMN allow_join boolean NOT NULL DEFAULT false;

CREATE TABLE photos_join_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    album_id uuid NOT NULL REFERENCES drive_collections (id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    link_id uuid NOT NULL REFERENCES drive_public_shares (id) ON DELETE CASCADE,
    requested_at timestamptz NOT NULL DEFAULT now(),
    -- One open request per person and album.
    UNIQUE (album_id, account_id)
);
CREATE INDEX photos_join_requests_account_requested ON photos_join_requests (account_id, requested_at);
