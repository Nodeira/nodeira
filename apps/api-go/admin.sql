ALTER TABLE nodeira_pilot.accounts ADD COLUMN administrator boolean NOT NULL DEFAULT false;
UPDATE nodeira_pilot.accounts SET administrator=true WHERE id='00000000-0000-0000-0000-000000000001';

CREATE TABLE nodeira_pilot.server_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 ntfy_origin text,
 mcp boolean NOT NULL DEFAULT true,
 native_login boolean NOT NULL DEFAULT true
);
INSERT INTO nodeira_pilot.server_settings DEFAULT VALUES;
