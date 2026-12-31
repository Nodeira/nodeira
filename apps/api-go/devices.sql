CREATE TABLE nodeira_pilot.devices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    label text NOT NULL,
    digest bytea UNIQUE NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz,
    last_seen_at timestamptz,
    revoked_at timestamptz
);
