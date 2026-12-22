-- Mail aliases (docs/plans/mail-aliases.md §7). An alias is an address row in
-- a state of its own, so a query for an account's `active` or `receiving`
-- addresses never meets one: only what takes aliases in on purpose does.
ALTER TABLE mail_addresses DROP CONSTRAINT mail_addresses_state_check;
ALTER TABLE mail_addresses ADD CONSTRAINT mail_addresses_state_check
    CHECK (state IN ('active', 'receiving', 'closed', 'freed', 'alias'));
ALTER TABLE mail_addresses ADD CONSTRAINT mail_addresses_alias_check
    CHECK (state <> 'alias' OR (account_id IS NOT NULL AND domain_id IS NULL
                                AND receive_until IS NULL AND disabled_at IS NULL));

CREATE TABLE mail_aliases (
    address_id uuid PRIMARY KEY REFERENCES mail_addresses (id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    -- Signs the alias's key lists; never the account's authority key.
    signer_public_key bytea NOT NULL CHECK (octet_length(signer_public_key) = 32),
    enabled boolean NOT NULL DEFAULT true,
    -- In the owner's trash: refuses mail, can be restored.
    trashed_at timestamptz,
    -- Deleted for good: the row stays, so the address is never given again
    -- and a report can still be traced while the account exists.
    deleted_at timestamptz,
    -- Stopped by an administrator; its owner can't turn it on again.
    stopped_at timestamptz,
    received bigint NOT NULL DEFAULT 0 CHECK (received >= 0),
    sent bigint NOT NULL DEFAULT 0 CHECK (sent >= 0),
    blocked bigint NOT NULL DEFAULT 0 CHECK (blocked >= 0),
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (deleted_at IS NULL OR trashed_at IS NOT NULL)
);
CREATE INDEX mail_aliases_account ON mail_aliases (account_id, created_at DESC);

-- Accounts an administrator stopped the aliases of: they make no new ones.
CREATE TABLE mail_alias_stops (
    account_id uuid PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
    stopped_at timestamptz NOT NULL DEFAULT now()
);

-- Who wrote to an alias, or was written to from it.
CREATE TABLE mail_alias_contacts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    alias_id uuid NOT NULL REFERENCES mail_aliases (address_id) ON DELETE CASCADE,
    address text NOT NULL CHECK (address = lower(address) AND length(address) BETWEEN 3 AND 320),
    blocked_at timestamptz,
    received bigint NOT NULL DEFAULT 0 CHECK (received >= 0),
    sent bigint NOT NULL DEFAULT 0 CHECK (sent >= 0),
    blocked bigint NOT NULL DEFAULT 0 CHECK (blocked >= 0),
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (alias_id, address)
);

-- Aliases whose account is gone: only a hash of the address, so it is never
-- given to anyone else. Written by a trigger, so no way of deleting an
-- account (or an address) can forget it.
CREATE TABLE mail_alias_tombstones (
    address_hash bytea PRIMARY KEY CHECK (octet_length(address_hash) = 32),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION mail_alias_tombstone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO mail_alias_tombstones (address_hash)
    VALUES (sha256(convert_to(OLD.folded, 'UTF8')))
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END
$$;
CREATE TRIGGER mail_alias_tombstone AFTER DELETE ON mail_addresses
    FOR EACH ROW WHEN (OLD.state = 'alias') EXECUTE FUNCTION mail_alias_tombstone();
