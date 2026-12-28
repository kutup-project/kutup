DROP FUNCTION kutup_share_tree(uuid);
DROP FUNCTION kutup_shared_folders(uuid);
DROP FUNCTION kutup_folder_shares(uuid, uuid);
ALTER TABLE drive_collection_shares DROP COLUMN include_subfolders;
