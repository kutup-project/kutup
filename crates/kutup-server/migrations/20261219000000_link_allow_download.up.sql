-- Album links: downloads off (docs/plans/photos-link-downloads.md, Ente's
-- enableDownload). The page hides its download actions when false; nothing
-- refuses content on it (viewing needs the content). Existing links keep
-- offering downloads.
ALTER TABLE drive_public_shares ADD COLUMN allow_download boolean NOT NULL DEFAULT true;
