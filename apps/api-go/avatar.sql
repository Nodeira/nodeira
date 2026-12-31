ALTER TABLE nodeira_pilot.accounts ADD COLUMN avatar bytea CHECK(octet_length(avatar)<=131072);
