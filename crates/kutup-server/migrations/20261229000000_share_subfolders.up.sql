-- A share with a person covers the folders below the shared one
-- (docs/plans/drive-shared-subfolders.md, slice 2). Shares made before this
-- keep covering the one folder until its owner includes the rest.
ALTER TABLE drive_collection_shares ADD COLUMN include_subfolders boolean NOT NULL DEFAULT false;

-- The shares that open `folder` to `account`: its own, and those of the
-- folders above it that include subfolders, live all the way up. The one
-- place that decides it. UNION, not UNION ALL: a loop would end, not hang.
CREATE FUNCTION kutup_folder_shares(folder uuid, account uuid) RETURNS SETOF drive_collection_shares
    LANGUAGE sql STABLE AS $$
    WITH RECURSIVE up AS (
        SELECT c.id, c.parent_collection_id, true AS itself
          FROM drive_collections c WHERE c.id = folder AND c.deleted_at IS NULL
        UNION
        SELECT c.id, c.parent_collection_id, false
          FROM drive_collections c JOIN up ON c.id = up.parent_collection_id
         WHERE c.deleted_at IS NULL
    )
    SELECT cs.* FROM up JOIN drive_collection_shares cs ON cs.collection_id = up.id
     WHERE cs.recipient_account_id = account AND (up.itself OR cs.include_subfolders)
$$;

-- The same, downwards: every folder shared with `account`.
CREATE FUNCTION kutup_shared_folders(account uuid) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
    WITH RECURSIVE tree AS (
        SELECT c.id, cs.include_subfolders AS below
          FROM drive_collection_shares cs JOIN drive_collections c ON c.id = cs.collection_id
         WHERE cs.recipient_account_id = account AND c.deleted_at IS NULL
        UNION
        SELECT c.id, true FROM drive_collections c JOIN tree t ON c.parent_collection_id = t.id
         WHERE t.below AND c.deleted_at IS NULL
    )
    SELECT DISTINCT id FROM tree
$$;

-- What a share covers, trashed folders too: what someone put there counts
-- against its upload quota until it is gone.
CREATE FUNCTION kutup_share_tree(share uuid) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
    WITH RECURSIVE tree AS (
        SELECT cs.collection_id AS id, cs.include_subfolders AS below
          FROM drive_collection_shares cs WHERE cs.id = share
        UNION
        SELECT c.id, true FROM drive_collections c JOIN tree t ON c.parent_collection_id = t.id
         WHERE t.below
    )
    SELECT DISTINCT id FROM tree
$$;
