CREATE OR REPLACE FUNCTION kutup_folder_shares(folder uuid, account uuid) RETURNS SETOF drive_collection_shares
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
CREATE OR REPLACE FUNCTION kutup_shared_folders(account uuid) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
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
DROP VIEW drive_open_file_shares;
DROP VIEW drive_open_collection_shares;
-- Without the column a waiting share would open: the invitations go.
DELETE FROM drive_file_shares WHERE accepted_at IS NULL;
DELETE FROM drive_collection_shares WHERE accepted_at IS NULL;
ALTER TABLE drive_file_shares DROP COLUMN accepted_at;
ALTER TABLE drive_collection_shares DROP COLUMN accepted_at;
