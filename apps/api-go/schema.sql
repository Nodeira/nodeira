CREATE SCHEMA IF NOT EXISTS nodeira_pilot;
CREATE TABLE IF NOT EXISTS nodeira_pilot.revisions (
  rev bigint PRIMARY KEY CHECK (rev > 0),
  payload bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A single owner with one commit-ordered feed. The old snapshots remain read-only.
CREATE TABLE IF NOT EXISTS nodeira_pilot.feed (
    singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
    server_id uuid NOT NULL DEFAULT gen_random_uuid(),
    cursor bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS nodeira_pilot.versions (
    seq bigint PRIMARY KEY,
    id uuid NOT NULL,
    vault uuid NOT NULL,
    payload bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS versions_by_id ON nodeira_pilot.versions(id,seq DESC);
CREATE TABLE IF NOT EXISTS nodeira_pilot.assets (
    id uuid PRIMARY KEY,
    content bytea NOT NULL
);
