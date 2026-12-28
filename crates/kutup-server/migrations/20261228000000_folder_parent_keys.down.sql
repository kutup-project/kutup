DROP FUNCTION kutup_link_folders(uuid);
CREATE OR REPLACE FUNCTION public.kutup_target_blocked(kind text, target uuid) RETURNS text
    LANGUAGE sql STABLE
    AS $$
    SELECT b.blocked_reason FROM drive_public_shares b
     WHERE b.blocked_at IS NOT NULL
       AND (b.target_id = target
            OR (kind = 'file' AND b.share_type = 'collection'
                AND b.target_id = (SELECT f.collection_id FROM drive_files f WHERE f.id = target)))
     ORDER BY (b.blocked_reason = 'legalOrder') DESC, b.blocked_at
     LIMIT 1
$$;
ALTER TABLE drive_public_shares DROP COLUMN include_subfolders;
DROP TRIGGER drive_collections_stale_parent_key ON drive_collections;
DROP FUNCTION kutup_drop_stale_parent_key();
DROP FUNCTION kutup_mark_rekey(uuid, boolean);
ALTER TABLE drive_collections DROP COLUMN rekey_due, DROP COLUMN parent_key_envelope, DROP COLUMN parent_key_epoch;
