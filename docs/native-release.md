# Native release candidate

This build targets one owner with a private Linux server, a Linux desktop, an Android phone and a [browser workspace](adr/0010-browser-workspace.md). The legacy web, Electron and original Android apps use separate storage and a different sync protocol. Keep both installations available during verification. The owner handles the transfer of existing data.

## Client coverage

| Workflow | Rust desktop | Android Notes |
| --- | --- | --- |
| Capture | Quick capture launcher, keyboard shortcut and Inbox | Home-screen widget and plain-text share sheet |
| Organize | Vault icons, [folder tree and moves](../apps/desktop-rs/README.md#explorer-controls), inline rename, pins and search | Vault switcher, nested folders, inline rename, moves, swipe actions and search |
| Page links | [Links and backlinks](../apps/desktop-rs/README.md#page-links) within one vault, including file targets | [Page links](../apps/mobile/notes/README.md#page-links), backlinks and Back navigation |
| Edit | Continuous blocks, [slash menu, styles and moves](../apps/desktop-rs/README.md#block-controls), plain-text clipboard, selection and undo | Block styles, split and join, undo and redo, offline autosave |
| App lock | OS session | Optional Android biometric or device credential prompt, including quick capture |
| Recover | Local checkpoints and shared history, Trash, conflict review | Shared history, Trash, conflict review and offline SQLite queue |
| Files | [Local Markdown and native import](../apps/desktop-rs/README.md#local-markdown), [Markdown and Keep folder imports](../apps/desktop-rs/README.md#import-a-folder), [offline vault recovery](../apps/desktop-rs/README.md#portable-vaults), managed copies, PDFs, images and attachments | Import, photo capture, Markdown preview, external PDF and image viewers, export and recovery |
| Journal and habits | Plugin management, calendar, fields, settings and charts | Synced definitions, calendar, fields, settings and charts |
| Sync | Local token or individual HTTPS device file | Private HTTPS with one-time QR or invitation file |

The new browser workspace must cover all desktop workflows before release. Track implementation and verification in [ADR 0010](adr/0010-browser-workspace.md#verification-and-delivery). The [Vigara archive](../apps/api-go/ops/README.md#vigara-backups-and-downloads) is available through the browser, desktop and command line.

## Prepare a private candidate

Before publication, verify [Android signing key recovery](../apps/mobile/notes/README.md#signing-key-recovery) from the encrypted off-host copy using an independently trusted APK.

From a clean Linux amd64 checkout with the existing [signing material](../apps/mobile/notes/README.md#production-signing-and-coexistence), run the following. Use a preserved, previously trusted production APK outside Gradle’s current output directory. The builder needs Docker, the Android SDK, Java, Rust, Go and Debian packaging tools. To require cached dependencies, set `NODEIRA_BUILD_OFFLINE=1`.

```sh
bash scripts/native-candidate.sh /private/archive/previous-production.apk
```

The [builder](../scripts/native-candidate.sh) checks package versions against OpenAPI, verifies the production certificate against the previous APK, requires a higher Android code and checks pilot separation. It produces a local versioned container image and a private directory under `apps/desktop-rs/target/deliverables` with the signed APK, Debian package, compressed Docker image, build details and checksums. Run `sha256sum -c SHA256SUMS` inside that directory after transferring it over a trusted channel. The pilot, signing keys, credentials and database data are excluded.

To run the [disposable Compose rehearsal](../apps/api-go/ops/test-vigara.sh) with the exact local image, set `NODEIRA_TEST_IMAGE` to the `image_id` in `BUILD` and run `bash apps/api-go/ops/test-vigara.sh`. Set `NODEIRA_TEST_WEB=1` with the [browser prerequisites](../apps/api-go/README.md#workspace-shortcuts) to include the full web suite. The rehearsal creates and removes its own image tag.

Verify the candidate on the actual devices and rehearse a restore. Only [announce client updates](../apps/api-go/ops/deploy.md#announce-native-updates) once users can obtain those builds.

## Publish the Caddy service

A push to `native-check/public-caddy` runs both native CI jobs, including the [isolated Caddy rehearsal](../apps/api-go/ops/test-caddy.sh). After both succeed, the publish job loads the tested image, pushes a revision-specific tag to `ghcr.io/nodeira/nodeira-sync`, verifies a pull by digest and writes the immutable reference in the run summary. Check anonymous pull access before deploying. If the new package is private, an organization package administrator must set its visibility to public. This workflow leaves the legacy release tags and stack alone. Use the [public HTTPS instructions](../apps/api-go/ops/deploy.md#public-https-with-caddy).

## Verify the registry image

Use a trusted candidate directory and a local Linux amd64 Docker Engine supporting `docker image save --platform`. From the repository root, run the [registry rehearsal](../apps/api-go/ops/test-registry.sh) while the candidate image is still in the local Docker image store.

```sh
candidate=/private/releases/nodeira-VERSION-REVISION
bash apps/api-go/ops/test-registry.sh "$candidate"
```

This uses a temporary registry on a random loopback port with memory-backed storage. It checks the release archive, pushes a disposable tag, pulls by digest, rejects a different image carrying the same release labels and runs the Compose recovery drill. The temporary registry address expires when the test ends. CI uses `--from-dist` with a freshly compiled service and disposable archive. A push to a `native-check/` branch triggers the native workflow independently of the main release and PR preview workflows. Review all source, history and deployment details before sharing a branch in a public repository.

For the public Caddy deployment, the [native workflow](../.github/workflows/document.yml) publishes the tested service to `ghcr.io/nodeira/nodeira-sync` only on pushes to `native-check/public-caddy` in the upstream repository. Keep the signed clients and signing keys private. After the three test jobs and the publish job pass, copy the full `NODEIRA_IMAGE` digest from the publish summary into `reference`. Set `run` to the matching Actions run ID. Download that run's `verified-sync` artifact within seven days and retain a copy with the release records. Its revision must match the public branch commit, which can differ from the private client build.

```sh
set -eu
candidate=$(mktemp -d)
gh run download "$run" -R Nodeira/nodeira -n verified-sync -D "$candidate"
revision=$(gh run view "$run" -R Nodeira/nodeira --json headSha --jq .headSha)
(cd "$candidate" && sha256sum -c SHA256SUMS && grep -Fx "revision=$revision" BUILD)
DOCKER_CONFIG=$(mktemp -d) python3 scripts/verify-native-image.py "$candidate" "$reference"
NODEIRA_TEST_IMAGE="$reference" bash apps/api-go/ops/test-caddy.sh
```

The [verifier](../scripts/verify-native-image.py) pulls the Linux amd64 image and compares its configuration, including the ordered filesystem layer digests, with the saved release archive. The image index may also contain build attestations. Record the verified registry reference separately from the local image ID. Use the verified `NODEIRA_IMAGE` value in Vigara only after the rehearsal passes.

## Verified upgrade path

Disposable emulators verified signed in-place upgrades from build 9 (0.9.0) through builds 10, 11 and 12 (0.9.1) to builds 13 and 14 (0.9.2) in separate rehearsals. The build 13 to 14 update ran on Android 10 and verified app lock after cold start, PIN unlock and authenticated disable. The last upgrade retained the desktop checklist, page links and device credentials. It received a simulated newer build notice over private HTTPS and kept it dismissed during navigation. The phone uploaded a new note, retained a hidden habit across restart and exported an offline draft alongside desktop records. The pilot stayed unpaired. Repeat the [signed rehearsal](../apps/mobile/notes/README.md#signed-update-rehearsal) for the final artifacts. Physical phone verification remains open.

## First launch

1. Confirm a fresh stack name, dedicated Caddy hostname, isolated database, registry digest, backup directory, encrypted credentials and independent recovery copies. Use the [deployment](../apps/api-go/ops/deploy.md) and [recovery](../apps/api-go/ops/README.md) guides. Check the mounted destination and verify a restore before adding personal notes.
2. Install the [desktop package](../apps/desktop-rs/README.md) on a compatible host. The launcher reads `~/.config/nodeira-notes/nodeira-device.json`. Restrict the file to the owner. Choose a fresh paired profile, then verify that the Personal vault syncs. The packaged local and paired profiles are separate.
3. Install [Android Notes](../apps/mobile/notes/README.md) alongside the pilot. The production package ends in `.production`. Keep its signing key and password backed up separately. Pair with a fresh phone invitation. Verify a desktop edit appears on the phone, then capture on the phone while offline, restart and reconnect. Confirm the desktop receives the full body in the expected vault.
4. Exercise a conflict, restore an earlier version, recover an attachment from Trash and verify a second backup. Check the [release gates](production-readiness.md) before replacing any daily workflow or pointing downloads at this build.

## Upgrades and troubleshooting

- **Before upgrading** record the current image digest, preserve both client profiles, establish that all pending edits reached the server and verify an encrypted database backup. Upgrade the API first, then both clients before using Trash. An older client can omit deletion metadata. The server rejects attempts to drop a Trash marker, discard existing setting keys or change a custom field type. Update both clients before managing plugin settings.
- **Pairing fails** if an invitation expired or was used already. Verify the host address, time and certificate validity. Check Tailscale only for a private deployment. Revoke the unused device ID, then issue a new invitation. Never share a laptop credential with a phone.
- **Server identity mismatch** means the profile belongs to another feed or the cursor has moved backwards. Preserve the original profile offline. Verify the chosen server and recover drafts before pairing a fresh profile.
- **Missing attachments** require the original local file bytes. Check the 64 MiB transfer limit and free space. A database backup cannot include an upload that never reached the server.
- **Review plugin settings** appears if offline edits together exceed a limit, create duplicate names or remove the last mood. Review the full list in the plugin settings. Hidden rows and their earlier values remain available.
- **Rejected upload** leaves the draft local. Check document formatting, block count, the 4 MiB page limit and client versions. Retry after correcting the edit. Avoid clearing app storage or uninstalling a client with pending work.
- **Rollback** must account for schema upgrades. Rehearse against a separate recovered database with the matching prior image. Rotate the feed identity and device credentials if reverting committed data. Retain the failed installation for reconciliation.
