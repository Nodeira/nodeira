# 0012 · Reminders and ChatGPT access

Accepted for the first web and server implementation. Extends [account authentication](0011-account-authentication.md).

## Context

A reminder should reach a phone while every Nodeira client is closed. A ChatGPT conversation should be able to capture an idea or set a reminder with a limited grant to a Nodeira account.

## Decision

The running Go process schedules reminders in PostgreSQL. A reminder belongs to a vault and may reference a page. It has its own revision, wall-clock time zone, recurrence anchor and delivery state. Account export includes reminders. The web client uses an online API for this data. Notes continue to support offline edits.

Use ntfy first. The administrator fixes one destination origin. Each account chooses its private topic, publishing credential, priority and disclosure settings. Delivery is opt-in. Native Android alerts can later use the same schedule with explicit device preferences to avoid double alerts.

Expose Streamable HTTP at `/mcp` on the public account listener. Pin ChatGPT's published client identifier and callback. Also support the pre-registered public Codex client `nodeira-codex` with the loopback callback `http://127.0.0.1:<port>/callback`. Bind each code to the exact redirect URI and client, and each refresh to its client. The consent view identifies the requested client. Grant approval enables access per connection. Revocation disables it. The authorization server advertises issuer identification and requires an authorization code, S256 PKCE and a resource bound to the configured origin. Consent requires a signed-in browser and explicit vault selection. The default grant is read-only. A user can allow edits for the selected vaults. New vaults require a new grant. No MCP tool deletes pages, changes credentials or grants access.

Keep connector tokens separate from device sessions. Store token digests and rotate refresh tokens. Replaying a spent refresh token revokes the connection. Sign-out affects the browser. Revocation in Connected apps, account password reset or identity relinking ends connector access. Tool writes use the same feed lock, validation, revisions and history as ordinary sync.

## Alternatives

A periodic phone worker depends on timely phone sync. A separate queue or scheduler adds an operational dependency. A shared device token gives the connector access beyond the chosen vaults. None is needed for this release.

## Consequences

Delivery is at least once while enabled and reachable. A crash after ntfy accepts a message and before PostgreSQL commits may produce a duplicate. Restoring a database can resurrect pending deliveries or old grants. Review both before restarting outbound delivery on a restored service. Migration 4 is forward-only for the current binary. Older binaries reject newer migration versions.

## Verification

See [operator setup and tests](../../apps/api-go/ops/integrations.md). Exercise the OAuth callback, vault restrictions, stale edits, token rotation, revocation, notification privacy, retry and time-zone boundaries. Live ChatGPT and ntfy acceptance require a separately authorized deployment.
