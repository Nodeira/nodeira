CREATE TABLE nodeira_pilot.reminders (
 account_id uuid NOT NULL REFERENCES nodeira_pilot.accounts,
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 vault uuid NOT NULL, page_id uuid, label text NOT NULL,
 due timestamptz NOT NULL, anchor timestamptz NOT NULL, zone text NOT NULL,
 frequency text NOT NULL, completed boolean NOT NULL DEFAULT false,
 version bigint NOT NULL DEFAULT 1, delivered_at timestamptz,
 attempts integer NOT NULL DEFAULT 0, retry_at timestamptz
);
CREATE INDEX reminder_schedule ON nodeira_pilot.reminders (due) WHERE NOT completed AND delivered_at IS NULL;
CREATE INDEX reminders_by_owner ON nodeira_pilot.reminders(account_id,vault);
CREATE TABLE nodeira_pilot.notifications (
 account_id uuid PRIMARY KEY REFERENCES nodeira_pilot.accounts,
 enabled boolean NOT NULL, topic text NOT NULL, secret bytea,
 priority int NOT NULL, show_title boolean NOT NULL, preview boolean NOT NULL,
 origin text NOT NULL
);
CREATE TABLE nodeira_pilot.delivery_log (
 account_id uuid NOT NULL, reminder_id uuid NOT NULL, at timestamptz NOT NULL DEFAULT now(),
 status int NOT NULL
);
CREATE INDEX deliveries_by_time ON nodeira_pilot.delivery_log(at);
CREATE TABLE nodeira_pilot.connectors (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES nodeira_pilot.accounts,
 vaults uuid[] NOT NULL, writable boolean NOT NULL, issuer text NOT NULL,
 created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL DEFAULT now()+interval '3 minutes',
 code_hash bytea UNIQUE, challenge text, access_hash bytea UNIQUE, access_until timestamptz,
 refresh_hash bytea UNIQUE, last_used timestamptz, revoked timestamptz
);
CREATE TABLE nodeira_pilot.connector_events (
 connector uuid NOT NULL REFERENCES nodeira_pilot.connectors ON DELETE CASCADE,
 at timestamptz NOT NULL DEFAULT now(), tool text NOT NULL
);
CREATE INDEX events_by_connector ON nodeira_pilot.connector_events(connector,at);
CREATE TABLE nodeira_pilot.spent_refresh (
 digest bytea PRIMARY KEY,
 connector uuid NOT NULL REFERENCES nodeira_pilot.connectors ON DELETE CASCADE
);
