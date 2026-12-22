DROP TRIGGER mail_alias_tombstone ON mail_addresses;
DROP FUNCTION mail_alias_tombstone();
DROP TABLE mail_alias_tombstones;
DROP TABLE mail_alias_contacts;
DROP TABLE mail_alias_stops;
DROP TABLE mail_aliases;
DELETE FROM mail_addresses WHERE state = 'alias';
ALTER TABLE mail_addresses DROP CONSTRAINT mail_addresses_alias_check;
ALTER TABLE mail_addresses DROP CONSTRAINT mail_addresses_state_check;
ALTER TABLE mail_addresses ADD CONSTRAINT mail_addresses_state_check
    CHECK (state IN ('active', 'receiving', 'closed', 'freed'));
