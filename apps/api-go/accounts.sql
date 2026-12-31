-- The reserved owner has no sign-in identity until explicitly activated.
CREATE TABLE nodeira_pilot.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text UNIQUE,
  password_hash bytea,
  issuer text,
  subject text,
  UNIQUE (issuer, subject),
  CHECK ((issuer IS NULL) = (subject IS NULL))
);
INSERT INTO nodeira_pilot.accounts(id) VALUES ('00000000-0000-0000-0000-000000000001');
ALTER TABLE nodeira_pilot.feed
  ADD COLUMN account_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES nodeira_pilot.accounts,
  DROP CONSTRAINT feed_pkey, ADD PRIMARY KEY(account_id), ADD UNIQUE(server_id);
ALTER TABLE nodeira_pilot.versions
  ADD COLUMN account_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES nodeira_pilot.accounts,
  DROP CONSTRAINT versions_pkey, ADD PRIMARY KEY(account_id,seq);
DROP INDEX nodeira_pilot.versions_by_id;
CREATE INDEX versions_by_id ON nodeira_pilot.versions(account_id,id,seq DESC);
ALTER TABLE nodeira_pilot.assets
  ADD COLUMN account_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES nodeira_pilot.accounts,
  DROP CONSTRAINT assets_pkey, ADD PRIMARY KEY(account_id,id);
ALTER TABLE nodeira_pilot.devices
  ADD COLUMN account_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES nodeira_pilot.accounts,
  ADD COLUMN kind text NOT NULL DEFAULT 'legacy',
  ADD COLUMN valid_until timestamptz;
CREATE INDEX sessions_by_account ON nodeira_pilot.devices(account_id);
