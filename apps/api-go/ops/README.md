# Sync recovery

Run these commands from this directory on a Linux Docker host with Python 3.10 or newer. Set `NODEIRA_DB_CONTAINER` explicitly so the tool cannot silently select a pilot database. The defaults for `NODEIRA_DB_USER` and `NODEIRA_DB_NAME` are `postgres` and `nodeira`. The tool uses the Unix socket **inside** the database container. Use an administrative maintenance role that can dump the schema and create databases. Reserve enough database disk for a second copy plus WAL and index builds. A different backup disk alone will not provide this workspace.

For the Linux Compose stack set `NODEIRA_DB_CONTAINER=nodeira-native-db-1` (confirm using `docker compose ps`) and `NODEIRA_RESTORE_OWNER=nodeira_app` in the maintenance environment and the timer environment file. Supply the actual database name through `NODEIRA_DB_NAME` if you switched to a restored database. This preserves the service role’s access to recovered tables.

For the managed deployment, use [Vigara backups and downloads](#vigara-backups-and-downloads).

## Standalone host backups outside Vigara

Use a dedicated private directory on an encrypted backup volume per server. Each run dumps the complete `nodeira_pilot` schema, including original assets, previous revisions, the server identity and the feed. It checks the SHA-256 digest, restores into a temporary database, checks the cursor and references, then publishes the directory and rotates old snapshots. Retention defaults to 14 successful backups. Locks serialize runs in the same directory.

```sh
export NODEIRA_DB_CONTAINER=nodeira-native-db-1 NODEIRA_RESTORE_OWNER=nodeira_app
install -d -m 700 /path/to/private/nodeira-backups
python3 backup.py backup /path/to/private/nodeira-backups --keep 14
```

For unattended backups, install the user units and set an absolute path in the environment file. Keep the user manager running during the scheduled window. Verify that the first run succeeds and monitor subsequent failures with your host monitoring.

```sh
install -Dm700 backup.py ~/.local/lib/nodeira/backup.py
install -d ~/.config/systemd/user
install -m644 nodeira-backup.service nodeira-backup.timer ~/.config/systemd/user/
printf 'NODEIRA_DB_CONTAINER=nodeira-native-db-1\nNODEIRA_RESTORE_OWNER=nodeira_app\nNODEIRA_BACKUP_ROOT=/path/to/private/nodeira-backups\nNODEIRA_KEEP=14\n' > ~/.config/nodeira-backup.env
systemctl --user daemon-reload
systemctl --user start nodeira-backup.service
systemctl --user enable --now nodeira-backup.timer
journalctl --user -u nodeira-backup.service
```

Replicate verified directories off-host. Protect the archives as readable private notes. Separately preserve server configuration, certificates, credentials and device drafts. A server dump cannot recover work still pending on a device.

## Recovery drill and cutover

Use trusted archives only. The checksum detects corruption and does not authenticate a dump. The argument below is the specific timestamped directory printed by a successful backup.

```sh
python3 backup.py verify "$ARCHIVE"
python3 backup.py restore "$ARCHIVE" --new-database nodeira_recovered
```

Restore refuses to overwrite a database. Inspect the new database in isolation, check representative notes and attachments, and compare the reported cursor to the incident timeline. A hard interruption may leave a temporary database named `verify_<random>`. Check for active operations before cleaning it up.

### Replacing a lost server

Stop writers. Preserve all surviving server data, device profiles and unsynced work. Keep the original profiles offline. Inspect the verified archive’s server UUID and cursor against the incident timeline. A plain restore retains the original feed identity and can undo device revocations. Keep that database isolated. A lower cursor under the old identity can cause edits to be skipped once new revisions reuse old numbers.

For a replacement feed, use a trusted, verified archive with the current device schema. Set `ARCHIVED_UUID` and `ARCHIVED_CURSOR` to the values from verification. Use an **unused** database name, distinct from both the original and the inspection database. In the maintenance environment with the destination PostgreSQL container and restore owner configured, run the following.

```sh
NEW_UUID=$(python3 backup.py restore "$ARCHIVE" --new-database nodeira_replacement \
  --promote-from "$ARCHIVED_UUID" --at-cursor "$ARCHIVED_CURSOR") || exit 1
printf '%s\n' "$NEW_UUID"
```

This restores to a new database, verifies the archive and checks both expected values. A single PostgreSQL statement assigns a fresh server ID and revokes every active device and outstanding invitation. The command prints the new UUID on stdout. If either expected value differs, the restore fails and removes only the database created by this invocation. A hard interruption can leave a partially prepared database. Keep it isolated and retry with a new name.

1. Point **both sync and backups** to `nodeira_replacement` using `NODEIRA_DATABASE_NAME`. Supply fresh service secrets, including the loopback sync token. Restore or provision TLS for the private address. Verify readiness, the new UUID and zero unrevoked credentials. Keep the old endpoint offline.
2. Issue fresh device credentials. Run [desktop profile recovery](../../desktop-rs/README.md#recover-after-server-loss) against a copy of the most current paired desktop profile. Compare differences before launching that profile with sync. Recover other profiles separately. [Export and reconcile Android-only drafts](../../mobile/notes/README.md#recover-phone-drafts-after-server-loss) before replacing any app data. A phone paired to the old UUID refuses ordinary re-pairing to a different feed.
3. Check a clean replica, open attachments and compare recent edits. Verify a new encrypted backup and test restore from the replacement. Keep all sources until verification is complete. If reverting to another server after writes have resumed, reconcile those writes before switching.

Run `bash ops/test-disaster.sh` from `apps/api-go` with Docker, Python, Go and cached Rust dependencies. This uses two disposable PostgreSQL clusters, synthetic desktop profiles and loopback-only listeners. The first cluster is destroyed before the second starts. It verifies archive guards, device revocation, conflicting versions, a pending batch superseded by a newer local edit, and attachment recovery on a clean third profile. Set `NODEIRA_TEST_ANDROID=1` with the Android SDK and cached Gradle dependencies to export the lost feed using Kotlin, verify damaged copies fail and stage Android drafts with the desktop recovery binary.

## Vigara backups and downloads

On `derajnet-docker`, use the [Caddy deployment](deploy.md#public-https-with-caddy) or the [private listener stack](../compose.vigara.yaml) with the backup service included. Supply a fresh 32-byte hex `NODEIRA_DOWNLOAD_TOKEN` in Vigara's encrypted environment. Keep it separate from sync, database and individual device credentials. No additional repository or host timer is needed.

Vigara controls backup scheduling, encryption, retention and off-host recovery for `/mnt/data/`. Confirm **the correct device** in the Vigara backup policy. Check the last successful report, then restore an actual file from that host before depending on it. Policy on another host with the same path does not establish coverage.

### Public Caddy deployment

Only PostgreSQL and the Go service run. The live database stays under `/mnt/data/nodeira-native/db`. With `NODEIRA_ON_DEMAND_BACKUP=1`, an authorized download runs pg_dump against the live database and packages the Nodeira schema and its checksum. Temporary files use the service’s scratch volume. No restore database starts. Old files under `exports` stop refreshing. Keep fresh downloads in protected storage and verify that any host-level snapshots are PostgreSQL-consistent before relying on them for recovery.

Use **Account → Export everything** for an individual account ZIP on web, desktop or Android. Sync all devices first. This download excludes credentials and local-only data.

### Private Compose deployment

The private stack publishes `/mnt/data/nodeira-native/exports/nodeira.tar`. With a different `NODEIRA_DATABASE_NAME`, the filename changes to match the database. Reserve this directory exclusively for the stack. The one-shot directory initializer sets permissions on `exports` for the dump writer and read-only sync mount. Leave `NODEIRA_EXPORT_DIRECTORY` unset for production. Keep private configuration and the TLS identity separately recoverable. Only the verified exports are suitable for database recovery from filesystem backups.

The first export starts when sync becomes healthy and refreshes every six hours. Each run restores a PostgreSQL custom-format dump to a temporary database over a private socket, checks references and the feed, and compares the packed dump before atomically replacing the previous tar file. Failures retry after 15 minutes. The backup health check requires a nonempty archive and a successful restore marker, both younger than eight hours. Verify Vigara's separate off-host backup status. Only restore completed `.tar` files. Ignore hidden staging files. A download can be older than the latest sync.

For an immediate refresh run `/bin/sh /backup.sh` in the backup container and wait for successful completion before downloading. Scheduled and manual runs take an exclusive lock on the export directory before reading PostgreSQL. If another run is active, the refresh waits and then takes a new snapshot. Downloads continue to use the previous verified archive until publication. Both paths update the verification marker. Keep the export directory on a local filesystem supporting `flock` and atomic rename.

### Download a database backup

The archive contains all vaults, files, revision history and device records on the server. **It is unencrypted.** Use private storage. Downloads require the separate backup token.

- On the web open **Account → Download database backup** or visit `/backups` on the trusted private HTTPS server. Enter the backup token and choose **Download backup**.
- On a paired Rust desktop choose **Download backup** in the status bar. Enter the same token and choose an unused filename. Leave the app running until the download completes.
- From this directory use the command below. The tool uses the server URL and private CA in your trusted desktop device JSON, prompts for the backup token and checks the archive before publishing the download. It refuses to overwrite an existing file.

```sh
python3 download.py "$DEVICE_FILE" ./nodeira-backup.tar
```

The API also supports `GET /v3/backup` with the backup bearer credential. Do not put credentials in URLs. For a historical snapshot, retrieve the completed tar file from Vigara instead. Stop writers before planning a recovery.

### Verify and restore

Use a fresh private directory on the recovery machine and a trusted archive. Set the destination container and owner as described above. The unpacker streams only the two expected members and verifies the checksum.

```sh
umask 077
python3 unpack.py ./nodeira-backup.tar ./verified
python3 backup.py verify ./verified
```

Follow [replacement recovery](#replacing-a-lost-server) with `ARCHIVE=./verified` before reconnecting clients after a rollback. Keep the original files until verification is complete.

## Optional revision retention

The feed keeps versions until an operator explicitly prunes them. After a verified backup, run `psql -X -d "$NODEIRA_DB_NAME" -f prune.sql` with a maintenance login. This previews the target server UUID and candidate count without removing records. Confirm the UUID against the intended database before running `psql -X -d "$NODEIRA_DB_NAME" -v apply_to="$EXPECTED_SERVER_UUID" -f prune.sql`. In the Compose stack use `docker compose exec -T db psql -X -U postgres -d nodeira < ops/prune.sql` for preview and pass the same psql variable to apply.

Each run retains at least 50 revisions per record, all changes within 30 days, the latest version of every record and all attachment bytes. It removes at most 10,000 older versions. The feed cursor stays unchanged. A later run can process further candidates. History outside retention can only be recovered from backups. No automatic pruning is enabled.
