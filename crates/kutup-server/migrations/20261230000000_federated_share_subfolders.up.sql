-- A share with someone on another server covers the folders below the shared
-- one (docs/plans/drive-shared-subfolders.md, slice 4). Shares made before
-- this keep covering the one folder until its owner includes the rest.
ALTER TABLE drive_federated_outgoing_shares ADD COLUMN include_subfolders boolean NOT NULL DEFAULT false;

-- The live folders such a share opens: its own, and those below when it
-- includes them. The one place that decides it. UNION, not UNION ALL: a loop
-- would end, not hang.
CREATE FUNCTION kutup_federated_share_folders(share uuid) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
    WITH RECURSIVE tree AS (
        SELECT c.id, s.include_subfolders AS below
          FROM drive_federated_outgoing_shares s JOIN drive_collections c ON c.id = s.collection_id
         WHERE s.id = share AND c.deleted_at IS NULL
        UNION
        SELECT c.id, true FROM drive_collections c JOIN tree t ON c.parent_collection_id = t.id
         WHERE t.below AND c.deleted_at IS NULL
    )
    SELECT DISTINCT id FROM tree
$$;
