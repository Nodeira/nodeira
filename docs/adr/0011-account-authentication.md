# 0011 · Accounts, sign-in and offline replicas

Accepted · supersedes the single-owner authentication assumptions in [0005](0005-postgres-sync.md), [0008](0008-android-notes.md) and [0010](0010-browser-workspace.md).

## Decision

The Go service owns authentication, authorization and synchronization. PostgreSQL holds accounts, identity links, revocable sessions and the authoritative vault, page, plugin settings, attachment and history records. Clients never connect to PostgreSQL. A vault belongs to one account in this version. Sharing and roles require a later decision.

Use built-in username/password authentication for this release. Keep optional OpenID Connect disabled pending a separate rollout. Operators provision accounts and reset credentials on the host. Public registration is closed. Derive password verifiers with Argon2id and a unique salt. Map an external identity by the exact issuer and subject approved by an operator. Never merge users by display name or email. The Go service performs authorization code exchange, PKCE and ID token verification. Provider secrets and tokens stay on the server.

Desktop and Android send the username and password directly to the Go service over HTTPS and retain a revocable session. Each native session expires after 90 days of inactivity. Passwords are never saved by the native apps. Browser approval and invitations remain available for compatible older clients. A signed-in browser can also generate a short-lived Android QR invitation, inspect sessions and revoke access. Each client receives an independent session. Web sessions bind a public handle to an HttpOnly cookie. The standalone database backup remains operator-only.

## Storage and migration

Every account has a distinct feed UUID and cursor. Authorize the request before choosing an account. Scope lookups and writes by that account, including history, uploads and reference validation. Reserve the existing feed, tokens and data for a disabled owner identity. An operator activates that identity explicitly. Creating another user never adopts existing data. Keep old personal device credentials working until individually revoked. A legacy Nodeira login is not imported automatically.

On first login pull the server state. Cache records and durable pending edits in SQLite, the Android replica store or IndexedDB. Store only client-specific state such as window layout and local file paths locally. Download attachments on demand. An acknowledged server revision is the shared source of truth. Keep unacknowledged edits offline, retry when connected and use the existing version/merge protocol on conflicts. Never upload an unrelated local workspace on sign-in. Check feed identity before sending drafts or attachments. Reauthentication must preserve the replica. Android and desktop keep separate replicas per origin and feed UUID. Sign in to the incoming account before switching. Resolve the incoming account before changing the active profile. Preserve pending edits on disk for the original account and resume them only when that account returns. Android retains the original database for the existing installation’s first feed.

Sign-out clears the active credential and closes the account workspace. Attempt server revocation when connected. An offline sign-out leaves the server session valid until expiry or manual revocation. A native app and the browser have independent sessions. Switching users in the browser signs out the previous browser account.

## Downloads

Account settings offer a ZIP of the signed-in account’s server data, including retained page history and attachments. Sync outstanding edits first. The operator download uses a separate credential and covers all accounts. The public Caddy deployment runs pg_dump from the Go service on request. It stores no scheduled exports and launches no restore database.

## Consequences

Revocation stops future server access and cannot erase offline copies. Protect the OS and browser profile. A database archive contains all accounts, password verifiers and notes. Restore it privately and revoke restored credentials before disaster recovery. Migration changes primary keys. Do not run an older unscoped binary against an upgraded database. Back up before upgrade and roll back using the matching database snapshot.

Passkeys, self-service password recovery, enterprise provisioning and cross-account vault sharing are future work. Local-only editing, device-file import and offline recovery remain available.

## References

- [Account setup and migration](../../apps/api-go/ops/accounts.md)
- [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html) and [OAuth security best practices](https://www.rfc-editor.org/rfc/rfc9700.html)
