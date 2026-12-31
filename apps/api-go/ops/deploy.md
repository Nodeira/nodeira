# Linux personal sync installation

[Account sign-in, offline notes and migration](accounts.md) for the Go service, web, Rust desktop and Android.


The private installation below uses owner device credentials. Only one installation should write to a given database. This stack creates a new volume. It does not import or replace another deployment. Keep the current service on its existing host while rehearsing with a separate host and fresh client profiles.

## Fresh host

Use Linux with Docker Engine and Compose v2, Bash, OpenSSL, Go 1.25 or later, and Python 3.10 or later. Run as a regular user with Docker access. Work from `apps/api-go`. Check Docker storage and backup capacity before starting. Ports 17451 and 17452 on loopback must be free. The API container uses Linux host networking to bind directly to loopback and optionally the host's Tailscale address.

```sh
bash ops/prepare.sh
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:17451/readyz
```

The preparation step compiles a static binary locally for this host and generates credentials once. The image contains only the binary. PostgreSQL creates a separate login for the sync schema on first initialization. Keep `.env`, `runtime/` and the database volume together across upgrades. Recreating an environment file does not change a password stored in an initialized database.

To start a local desktop with this stack's credentials use a dedicated profile and the new `runtime/nodeira-pilot/client.env` file. For example, after building the Rust binary, run the following from this directory.

```sh
NODEIRA_SYNC_TOKEN="$(cut -d= -f2 runtime/nodeira-pilot/client.env)" \
NODEIRA_PROFILE="$HOME/.local/share/nodeira-native" \
../desktop-rs/target/debug/nodeira-desktop
```

## Optional private remote access

With Tailscale connected, provision a private CA and server certificate once. Keep the generated configuration private. Limit tailnet access to participating devices.

```sh
NODEIRA_INDIVIDUAL_DEVICES=1 XDG_CONFIG_HOME="$PWD/runtime" bash private-https.sh
docker compose -f compose.yaml -f compose.remote.yaml up -d --wait
```

Create one credential per device. Run these commands in a private shell. Never put the output files in source control, chat or a shared download directory.

```sh
umask 077
devices() {
  docker compose -f compose.yaml -f compose.remote.yaml exec -T sync /nodeira-sync devices "$@"
}
devices issue Laptop > runtime/laptop.json
devices qr Phone > runtime/phone.png
devices list
```

Set `NODEIRA_DEVICE_FILE` on the desktop to the absolute path of the private laptop JSON. On Android choose **Pair this phone** and scan the QR from a trusted screen. For a phone without a camera use `devices invite Phone > runtime/phone.json` and import the file. Both invitation formats expire after ten minutes and can be redeemed once. Remove invitation files after use. The desktop file contains a permanent secret.

Run `devices list` to inspect UUIDs, status and last contact. Revoke a lost device immediately with `devices revoke UUID`. This stops future requests and leaves any downloaded data on that device. To rotate, issue a fresh credential, pair and confirm sync, then revoke the old UUID. If enrollment was interrupted, revoke that UUID and generate another invitation. Replacing the CA requires re-pairing every client. The shared pilot remote token is disabled by this Compose override.

Use both Compose files for subsequent operations on this stack. If the address changes, reprovision the remote files before restarting. Failure to load the certificate or bind either configured address prevents the service from starting.

## Browser trust and pairing

1. Issue a dedicated browser credential using `devices issue Browser > runtime/browser.json` in a private shell with `umask 077`. Transfer it privately to the browser machine. This file grants access to the whole feed.
2. From a trusted administrative session on the host run `/nodeira-sync tls-check` inside the sync container. It verifies the live listener against the configured address, mounted leaf and CA. Copy the 64-character `ca_sha256` from that session.
3. On the browser machine, from `apps/api-go` run `python3 ops/browser-ca.py runtime/browser.json "$CA_SHA256" runtime/browser-ca.pem` with `CA_SHA256` set to that fingerprint. The helper compares the certificate to the live root fingerprint before exporting only that certificate. It refuses to overwrite a file. Stop on a mismatch and verify the deployment and device file.
4. Import the verified PEM as a trusted website authority in the intended private browser environment. Check where that browser stores trusted roots. On Linux, browsers can share an OS user's trust database. Open the exact HTTPS address in the device file. Resolve any certificate warning before proceeding. Click **Choose device file**, select the private JSON, and confirm **Synced**. Check that a test edit reaches a second client.
5. During renewal keep the same browser profile and origin. Replace the retired authority with the newly verified PEM, restart the browser and select the replacement JSON. Confirm queued changes arrive once. An address or port change creates a separate browser origin. Before changing either, sync outstanding edits and export a portable vault from the old origin.

For the isolated Linux rehearsal, install Chromium through Playwright, NSS `certutil` (Ubuntu package `libnss3-tools`) and the dependencies in the native CI workflow. With `NODE_PATH` pointing to the Playwright modules and `NODEIRA_TEST_DATABASE_URL` pointing to disposable PostgreSQL with database creation privileges, run `NODEIRA_TEST_BROWSER_TLS=1 go test -race -count=1 -v -run '^TestBrowserPrivateHTTPS$' .`. The test uses a temporary trust database and a loopback tunnel to the remote handler. The intentionally rejected certificates produce handshake errors. Verify the actual tailnet from another machine before cutover.

## Maintenance

Follow the [recovery procedure](README.md) to schedule and verify backups. The app uses numbered schema upgrades on startup and rejects newer database versions. Keep the previous binary, environment and a verified database backup before upgrading. Set `NODEIRA_VERSION` to a unique tag for each build, rerun preparation and use `docker compose up -d --build --wait`. Rehearse on a separate host before a live switch.

Use `docker compose logs sync` and monitor `/healthz` for process liveness and `/readyz` for feed access on loopback. Both return 204 on success. Watch disk usage, backup age and restart counts. Stop with `docker compose stop`. Do not remove volumes during upgrades. For a schema rollback follow the recovery procedure and set `NODEIRA_DATABASE_NAME` in `.env` to the restored database before bringing the matching binary up.

## Public HTTPS with Caddy

Run `python3 ops/caddy-stack.py > /tmp/nodeira-caddy.json` from `apps/api-go`. Use its output as the single Compose file in a **new** Vigara project named `nodeira-native`. The generator reads the same PostgreSQL configuration as the private stack without interpolating credentials. JSON is valid YAML. Do not deploy the private file alongside this one. The generator uses literal bind paths and includes database initialization SQL inline because the Vigara agent rejects Compose configs. For an isolated rehearsal, use `--data-root /absolute/disposable/directory`.

Use [account sign-in](accounts.md) on current clients. Only for legacy pairing, run the following on the Docker host in a private shell. Each invocation creates a new credential. Transfer the files privately and remove the phone image after scanning.

```sh
umask 077
pairing=$(mktemp -d)
docker exec nodeira-native-sync /nodeira-sync devices issue Browser > "$pairing/browser.json"
docker exec nodeira-native-sync /nodeira-sync devices issue Laptop > "$pairing/nodeira-device.json"
docker exec nodeira-native-sync /nodeira-sync devices qr Phone > "$pairing/phone.png"
printf 'Pairing files in %s\n' "$pairing"
```

- Set `NODEIRA_PUBLIC_HOST` to a dedicated lowercase DNS name without a scheme, path or port. The host must resolve to the existing Caddy entry point. Use the external Docker network `web` with Caddy Docker Proxy. Only sync joins that network. No host ports are published. The generated stack uses named containers. It mounts the live database at `/mnt/data/nodeira-native/db`. The Go service creates a fresh database dump for each authorized download. Store a copy separately before upgrades. Caddy forwards HTTPS requests to HTTP port 3001 over this trusted Docker network. Keep untrusted workloads off it.
- Pin `NODEIRA_IMAGE` to a verified GHCR digest. Keep `POSTGRES_PASSWORD` and `NODEIRA_APP_PASSWORD` separate in Vigara’s encrypted environment. Generate each as 32 random bytes encoded in hex. Follow [first startup](accounts.md#managed-first-startup) for the temporary `NODEIRA_SETUP_TOKEN`.
- The Caddy profile always uses individual sessions. Its default loopback listener only serves health probes. Existing explicit local tokens and port overrides continue to work. Administrator downloads require password confirmation. Remove obsolete download credentials and mode flags when updating the stack.
- Configure the trusted ntfy origin and encryption key once per server. Each account controls delivery, topic, credentials and message detail in **Account → Notifications**. See [integration setup](integrations.md). Leave desktop and Android release announcements unset until the packages are available.
- Check the rendered labels, internal database network, temporary download volume and lack of host ports in the preview. Rehearse with `NODEIRA_TEST_IMAGE=... bash ops/test-caddy.sh` using the locally available image. It runs an isolated Caddy instance using an internal test certificate. In production verify ordinary public certificate trust and DNS from outside the LAN before pairing.
- Run `/nodeira-sync devices issue Browser` or `/nodeira-sync devices issue Laptop` inside the sync container using a private terminal. Save each result separately. For Android use `/nodeira-sync devices qr Phone` and redirect the PNG to a private file. Do not put credentials in logs or chat. Caddy profiles omit the private CA. Open the exact public URL and choose the browser device JSON. Use Android build 16 or later. Confirm a test edit reaches another device.
- Use `python3 ops/monitor.py nodeira-native --public-host notes.example.org` with the real name, including in the timer service. Check public HTTPS and renewal at Caddy. The private certificate rotation procedure below applies only to the Tailscale variant. Verify an off-host restore before moving personal notes.

## Vigara deployment

Use the contents of [compose.vigara.yaml](../compose.vigara.yaml) as the single Compose file in a new `nodeira-native` project. It includes database initialization, private identity provisioning, sync and verified backup downloads. Preserve the environment placeholders and doubled dollar signs in the source. Rendering Compose with live credentials would embed secrets in the saved stack. Use a Compose version supporting inline config content. Keep the existing stack and its volumes separate. Rehearse first with `bash ops/prepare.sh && bash ops/test-vigara.sh` on a development host. The test uses loopback and disposable volumes. A deployment still requires testing the real tailnet listener.

- Use the [versioned candidate and registry verification procedure](../../../docs/native-release.md#verify-the-registry-image) on Linux amd64. Publish the tested service image to the approved private repository, verify the pull against the candidate archive and supply `NODEIRA_IMAGE` as the complete verified digest reference.
- Use Vigara’s secret generator with kind `hex`, length `32` and overwrite disabled in the encrypted environment for `POSTGRES_PASSWORD`, `NODEIRA_APP_PASSWORD` and `NODEIRA_SYNC_TOKEN`. Keep them across redeploys. Set `NODEIRA_LISTEN_TLS` to the host’s tailnet IPv4 address plus port. Check availability of TCP 27451 and 27452 on loopback and the selected tailnet port.
- Review the preview for unexpected removals, mounts or port bindings before deployment. The one-shot identity service creates a private key and certificates in the certificates volume. Repeat runs verify the address and chain. A damaged identity or changed IP stops startup. Preserve this volume and the encrypted environment separately. The leaf expires after two years. Schedule replacement and re-pairing at least 30 days in advance.
- Confirm that identity and export-directory exited successfully and that db, sync and backup are healthy. Check `curl -fsS http://127.0.0.1:27451/readyz` on the host. Use the device commands above with `docker compose -p nodeira-native -f compose.vigara.yaml` in the deployment environment. Alternatively run `/nodeira-sync devices` in the sync container with a private terminal. Avoid printing pairing data in deployment logs.
- Follow the [certificate rotation procedure](#rotate-the-private-tls-identity) before the leaf expires.
- Verify the [backup procedure](README.md), encrypted off-host replication, failure alerts, restart and rollback before storing personal data. Vigara's backup list alone does not establish coverage of the new project.

## Announce native updates

After making the verified packages available privately, set either or both optional variables in the sync service environment and recreate sync. Leave each variable empty until its package is available. For a rollback, clear it or set the version that is actually available. Neither value changes the minimum supported client.

| Setting | Value | Client behavior |
| --- | --- | --- |
| `NODEIRA_DESKTOP_RELEASE` | Stable three-part version such as `0.9.2` | Desktop compares numeric components with its installed version. |
| `NODEIRA_ANDROID_RELEASE` | Production version code such as `13` | Only the production Android app shows a newer build. |

Successful authenticated feed responses carry the optional `Nodeira-Desktop-Version` and `Nodeira-Android-Code` headers. Malformed configuration is ignored with a warning. The notices contain version numbers only. No client downloads or launches an installer. Older clients that predate these notices need a separate announcement. The web workspace shows its own prompt when a complete UI update is waiting.

## Rotate the private TLS identity

The provisioning job discards the CA signing key. Renewal creates a new private CA, so plan a short maintenance window to pair every client again. Preserve offline drafts and the current profiles.

1. Verify the latest backup and record the current feed UUID. Run `/nodeira-sync devices list` in the sync container. Revoke each old device and outstanding invitation with `/nodeira-sync devices revoke ID`. Recheck the list. Changing certificate volumes alone leaves database tokens valid.
2. Stop sync. Keep the original certificates volume declared for rollback. Add a new named volume, for example `certificates_v2`. In the Compose preview check that identity mounts it at `/state` and sync mounts the same volume at `/state:ro`. Keep database and backup mounts, passwords, address and project name unchanged.
3. Recreate identity and sync. Check that provisioning exited successfully. Run `/nodeira-sync tls-check` in sync and confirm a new expiry. Verify the original feed UUID and normal readiness. Issue fresh credentials through a private terminal. Re-pair existing profiles, repeat [browser trust verification](#browser-trust-and-pairing) and confirm changes in both directions.
4. If a routine rotation fails, revoke newly issued credentials and point both services back at the retained certificates volume. Recreate both services, repeat the probes and issue fresh credentials. Never restore an expired or compromised key. Keep the current database through rollback so revocations and edits survive.

## Monitor the native stack

Run `python3 ops/monitor.py nodeira-native` on the Docker host under an account already authorized to manage Docker. Use the actual Compose project label. It queries Docker on the host so containers need no Docker socket. It emits a single JSON report and exits nonzero on a failed probe or alert.

- Check for exactly one running, healthy container per long-lived service. Three or more restarts of the current container trigger an alert. Restart counts reset on recreation.
- Probe sync readiness and count structured error entries in up to 10,000 log lines from the past ten minutes. Client-side errors and rejected requests may have no server log entry.
- Check the live TLS listener using the mounted private CA, the configured tailnet IP and the exact mounted leaf. The monitor alerts when the verified chain has 45 days or less remaining, or the handshake fails. The standalone `/nodeira-sync tls-check` prints expiry and remaining seconds on success. Loopback readiness stays independent of renewal notices. Use `--local-only` solely during isolated rehearsals without a TLS listener. Verify connectivity separately from another device.
- Record cluster size and flag filesystems with less than 1 GiB available or at least 90% usage. Budget additional space for restore staging as data grows.
- Check that both the active PostgreSQL archive and its restore verification marker are younger than eight hours. Missing or empty archives also trigger an alert. Verify that Vigara backs up `/mnt/data/nodeira-native/exports` on this host and rehearse a [download and restore](README.md#vigara-backups-and-downloads).

For a persistent user manager on Linux, install the optional timer after the first successful backup. Adjust the project argument in the installed service if Vigara assigned another label.

```sh
install -Dm700 ops/monitor.py ~/.local/lib/nodeira/monitor.py
install -d ~/.config/systemd/user
install -m644 ops/nodeira-monitor.service ops/nodeira-monitor.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user start nodeira-monitor.service
systemctl --user enable --now nodeira-monitor.timer
journalctl --user -u nodeira-monitor.service -n 10
```

Route service failures through the host alert manager and watch for missing reports from an independent machine. The timer itself only writes the journal. Verify notification delivery before cutover. The disposable rehearsal simulates stale verification and service downtime. It points sync and backups at the restored database, checks the server identity and revoked device, then rolls back before clients resume writes. After accepting new writes, preserve both databases and reconcile changes before switching back.
