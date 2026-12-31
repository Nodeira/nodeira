# Account sign-in and offline notes

[ADR 0011](../../../docs/adr/0011-account-authentication.md) describes the storage and identity model. Account sign-in requires a build containing migration 3 and the [public HTTPS Caddy stack](deploy.md#public-https-with-caddy). The private TLS listener still uses device credentials. The older Nodeira service has separate identities and storage.

## Before upgrading

1. Sync every device and preserve any remaining offline drafts. Download a fresh operator backup and record the owner feed UUID and cursor.
2. Stop the old writers. Upgrade the Go image. The Caddy deployment uses the Go service for on-demand operator downloads. The service applies migration 3 at startup. It assigns existing vaults, history, attachments and paired credentials to a reserved owner. Public sign-up is closed. Only the operator can activate that owner.
3. Keep the service behind HTTPS with one Go process. Pending five-minute approvals and login throttling live in that process. A restart cancels unredeemed codes. Sessions persist in PostgreSQL.
4. Activate the owner, sign in and check known notes, an attachment and history before retiring any old device. Test a round trip from a new client and verify the next backup. Roll back with the previous binary and its matching database snapshot. Preserve newer edits before rollback.

## Managed first startup

For Caddy installations without shell access, set `NODEIRA_BOOTSTRAP_USER` and inject `NODEIRA_BOOTSTRAP_PASSWORD` from an encrypted deployment secret for the first startup only. The service activates the reserved owner, verifies the stored password and refuses to replace an existing identity. After the service is healthy remove both mappings from the running service. Keep the generated password in a password manager. Subsequent starts use PostgreSQL.

## Provision accounts

On the Docker host use Bash and adjust the container name for a custom prefix. Replace `alex` with the desired username. Passwords must be a single line of 15 to 1024 bytes. Keep them out of command arguments and shell history.

```bash
read -rsp 'New password ' password
printf '\n'
printf '%s\n' "$password" | docker exec -i nodeira-native-sync /nodeira-sync accounts owner alex
unset password
```

Use `owner` once for the existing workspace. Substitute `create sam` for `owner alex` to make an independent account with a Personal vault. Use `reset alex` to change the password and revoke that account's sessions, invitations and device credentials. Reset leaves a linked SSO identity in place.

## Connect a client

- **Web** — Open the service origin and sign in. Select **Stay signed in on this device** on a trusted browser to reopen cached notes offline. Wait for **Offline ready**. The browser stores a session handle and the server sets a separate HttpOnly cookie. Sessions expire after 30 days. SSO uses a browser-session cookie.
- **Desktop and Android** — Choose **Sign in**, check the HTTPS server address, enter your username and password, and sign in directly. Only the session credential is saved by the app. Normal authenticated traffic extends native access for 90 days of inactivity. Revocation, password resets or expiry require another login. Older clients can still use browser approval.
- **Existing notes** — A desktop account opens its own local profile. Use `--local` for standalone notes. Import standalone notes deliberately. Android retains the original database for the previous feed. Sign back in to the same server and account to resume pending edits.
- **Switch account** — Open **Account** in the desktop status bar or Android vault menu. Enter credentials for the new account in the app. On the web use **Account → Switch account**.
- **Sign out** — Use **Account → Sign out on this PC** or **Sign out on this phone**. The browser remains signed in separately. On a shared machine also sign out of the browser. If offline, revoke the old session later from a connected browser. Sign-out keeps local data, including unsent edits. Legacy device files may still be valid and can be revoked separately.
- **Lost device** — Use **Account** in the browser and revoke the relevant session. Revocation stops server access. Cached data remains on disk. Protect each OS profile, especially the desktop session file `nodeira-notes/account.json` in the local application data directory. Android uses encrypted preferences for credentials.

After the first pull, clients save edits locally and exchange changed records with Go when online. Open attachments while online to cache them. Do not clear app or site storage with pending changes. Backups cover all accounts and exclude unsent changes. The separate operator download token is still required.

## Downloads

**Account → Export everything** saves a ZIP of the current user's synced data. A repeatable-read snapshot covers vaults, folders, pages, trash, plugin settings and data, retained revisions and original attachment bytes. JSON records use stable UUIDs. Match attachment filenames to their page ID. The ZIP excludes credentials, sessions, other accounts, local-only notes and unsynced changes. It is an export, not a database restore image.

For disaster recovery, use **Account → Download database backup** with the separate operator download token. The public Go server runs PostgreSQL 17 `pg_dump` on request and returns a TAR containing `sync.dump` and its SHA-256 checksum. It includes all accounts and credential verifiers. Protect this file. No scheduled backup container or temporary PostgreSQL instance runs in the Caddy deployment. Vigara's filesystem policy is independent. A live database directory copy is not a substitute for a consistent PostgreSQL dump.

## Optional OpenID Connect (deferred)

Register a confidential authorization-code client with the exact callback `https://YOUR-HOST/v3/auth/callback`. Set `NODEIRA_OIDC_ISSUER`, `NODEIRA_OIDC_CLIENT_ID` and `NODEIRA_OIDC_CLIENT_SECRET` together in the server deployment. Keep the secret out of client builds. Discovery must succeed over HTTPS at startup. Leave all three unset for password-only operation.

Verify the issuer and the user's client-specific subject with the provider before linking. This replaces a prior link and revokes current sessions and device credentials. The local password still works.

```bash
docker exec nodeira-native-sync /nodeira-sync accounts link alex https://issuer.example.org SUBJECT
```

Test **Sign in with SSO** in a fresh browser profile. Verify the expected vaults and a rejected unlinked identity. Email addresses never grant access.
