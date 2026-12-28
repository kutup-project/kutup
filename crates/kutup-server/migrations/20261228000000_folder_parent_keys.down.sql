DROP FUNCTION kutup_link_folders(uuid);
ALTER TABLE drive_public_shares DROP COLUMN include_subfolders;
DROP TRIGGER drive_collections_stale_parent_key ON drive_collections;
DROP FUNCTION kutup_drop_stale_parent_key();
DROP FUNCTION kutup_mark_rekey(uuid, boolean);
ALTER TABLE drive_collections DROP COLUMN rekey_due, DROP COLUMN parent_key_envelope, DROP COLUMN parent_key_epoch;
