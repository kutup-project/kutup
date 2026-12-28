-- Sharing a folder shares its subfolders (docs/plans/drive-shared-subfolders.md).

-- A folder's key sealed under its parent folder's key (Drive envelope purpose
-- 17) and the parent's key epoch that opens it. Absent until the owner's
-- client writes it; always absent at the top level.
ALTER TABLE drive_collections
    ADD COLUMN parent_key_envelope bytea,
    ADD COLUMN parent_key_epoch integer,
    ADD CONSTRAINT drive_collections_parent_key CHECK (
        (parent_key_envelope IS NULL) = (parent_key_epoch IS NULL)
        AND (parent_key_epoch IS NULL OR parent_key_epoch > 0)),
    -- Someone who held this folder's key through a folder above lost access:
    -- until its owner's client gives it a new key, it takes no new content.
    ADD COLUMN rekey_due boolean NOT NULL DEFAULT false;
CREATE INDEX drive_collections_rekey_due ON drive_collections (owner_account_id) WHERE rekey_due;

-- The copy is bound to the folder's parent and key epoch: a change of either
-- that doesn't bring a new copy drops the old one. A new key is also what
-- `rekey_due` waits for.
CREATE FUNCTION kutup_drop_stale_parent_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.parent_collection_id IS DISTINCT FROM OLD.parent_collection_id OR NEW.key_epoch <> OLD.key_epoch)
       AND (NEW.parent_collection_id IS NULL OR NEW.parent_key_envelope IS NOT DISTINCT FROM OLD.parent_key_envelope) THEN
        NEW.parent_key_envelope := NULL;
        NEW.parent_key_epoch := NULL;
    END IF;
    IF NEW.key_epoch <> OLD.key_epoch THEN
        NEW.rekey_due := false;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER drive_collections_stale_parent_key
    BEFORE UPDATE OF parent_collection_id, key_epoch ON drive_collections
    FOR EACH ROW EXECUTE FUNCTION kutup_drop_stale_parent_key();

-- Marks the folders below `root`, trashed ones too (they may come back), and
-- `root` itself when asked.
CREATE FUNCTION kutup_mark_rekey(root uuid, with_root boolean) RETURNS void LANGUAGE sql AS $$
    WITH RECURSIVE tree AS (
        SELECT root AS id
        UNION
        SELECT c.id FROM drive_collections c JOIN tree t ON c.parent_collection_id = t.id
    )
    UPDATE drive_collections SET rekey_due = true
     WHERE id IN (SELECT id FROM tree) AND (with_root OR id <> root)
$$;

-- Whether a link opens the folders below its folder. Links made before this
-- keep covering the one folder until their owner turns it on.
ALTER TABLE drive_public_shares
    ADD COLUMN include_subfolders boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT drive_public_shares_include_subfolders
        CHECK (share_type = 'collection' OR NOT include_subfolders);

-- The folders a link that includes subfolders opens: `root` and those below
-- it, each live and none under a folder an operator blocked links to. The one
-- place that decides it. UNION, not UNION ALL: a loop would end, not hang.
CREATE FUNCTION kutup_link_folders(root uuid) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
    WITH RECURSIVE tree AS (
        SELECT id FROM drive_collections WHERE id = root AND deleted_at IS NULL
        UNION
        SELECT c.id FROM drive_collections c JOIN tree t ON c.parent_collection_id = t.id
         WHERE c.deleted_at IS NULL AND kutup_target_blocked('collection', c.id) IS NULL
    )
    SELECT id FROM tree
$$;
