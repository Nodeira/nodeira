# Nodeira Notes for Android

[Account sign-in, offline notes and migration](../../api-go/ops/accounts.md) for the Go service, web, Rust desktop and Android.


The `:notes` app is a native Compose client for the Rust desktop's [private per-page sync service](../../api-go/README.md). Production uses `com.deranjer.nodeira.notes.production` and installs alongside the pilot (`com.deranjer.nodeira.notes`). It requires Android 10 or newer.

## Accounts

Choose **Sign in** and enter the HTTPS server address, username and password. The session renews automatically during use and expires after 90 days of inactivity. Use **Account → Export everything** to save an account ZIP after syncing. Open the vault menu and select **Account** to switch or sign out. Each account has a separate offline database and attachment cache. Signing out preserves unsent edits until the same account reconnects. Revoke a session from the web app if you signed out offline.

To test a signed upgrade on a fresh emulator, set `ANDROID_SERIAL`, `NODEIRA_TEST_DATABASE_URL` for disposable PostgreSQL and `NODEIRA_TEST_SWITCH` to the absolute path of the previous signed APK. After building release, run `go test -count=1 -v -run '^TestPhoneSwitch$' .` in `apps/api-go`. The test uses isolated HTTPS invitations for two accounts.

## Pair a phone

1. Run the Go service behind [Caddy](../../api-go/ops/deploy.md#public-https-with-caddy) or with private HTTPS enabled. Create a vault or confirm that the Rust desktop shows **Synced**. Keep the server host awake.
2. Confirm the public HTTPS hostname is reachable on the phone. For the private listener, connect to the same Tailscale network and allow access to the configured port.
3. Install the signed production APK alongside the pilot. Use the [device commands](../../api-go/ops/deploy.md) to create a private ten-minute invitation.
4. Tap **Pair this phone** and scan the QR code or import the invitation JSON. The app verifies the HTTPS certificate using Android trust for public HTTPS or the supplied CA for private HTTPS and saves the individual credential in Keystore-backed encrypted preferences. Delete any temporary copy. Use the vault menu to pair again with the same server.
5. Check that an edit made on each device reaches the other. Verify all pilot drafts separately before removing the pilot. The production app cannot read the pilot’s local data.

## Recover phone drafts after server loss

Keep the old app installed. Finish editing and wait for imports to complete. Open the vault menu and choose **Export recovery copy → Choose location**. This works offline. Use trusted encrypted storage. The plaintext `.nodeira` file contains current records across every vault, including Trash, plugin settings, drafts and cached originals. It excludes credentials, revision history, alternate conflict versions and queued requests. The completion dialog reports the original server ID and any uncached files.

Transfer the copy privately to Linux. Follow [desktop recovery](../../desktop-rs/README.md#recover-after-server-loss) with the file as `source_profile`. Only import your own trusted copy. The checksum detects damage and cannot authenticate the author. If recovering several devices, finish one review and sync before starting the next. Verify phone-only notes and attachments on another paired client before replacing any phone data. The original phone profile stays bound to the lost server. Pair a fresh installation with a new invitation once the recovered content is verified.

## Page links

Open **Note actions → Page links**. Search this vault by title or folder, then tap **Link** or **Unlink**. Tap a title to follow it and use Back to return. The link icon on a file shows notes that refer to it. Backlinks are calculated offline and follow renames. Trashed references stay unavailable until restored. Changes participate in editor undo and sync with the source note.

## App lock

After pairing, set a PIN, pattern or password in Android Settings. Open the vault menu and choose **Enable app lock**. Confirm through Android. The menu also offers **Lock now** and **Disable app lock**. Disabling requires authentication too.

The setting stays on this device. The library, widget and share target each require authentication after launch or pause. Android 11 and newer request strong biometrics or the device credential. Android 10 opens Android Settings to confirm the device credential and checks the result when the app returns. If the screen lock is removed, set a device credential again before unlocking. The app requests screenshot protection when enabled. This protects access to the interface. Local files retain their existing storage format, background sync continues, and copies exported to other apps are outside the lock.

For a local test, run `test-storage.py` on a fresh disposable English emulator. Configure a synthetic PIN on that emulator and run `test-lock.py` with `ANDROID_SERIAL` and `NODEIRA_EMULATOR_PIN` set. Never use a real device credential for this test.

## Everyday use

- Tap the vault name to switch vaults. Search covers titles, body text, journal moods and music within that vault. Swipe the filter row to find folders. Selecting a folder shows its direct notes and places new notes there.
- Tap **New note** and type a title or body. Empty untouched drafts are discarded. Enter splits paragraphs, bullets and checklist items. In a code block it inserts a literal newline. Use the bottom controls to insert a paragraph, add a task or remove an empty block. Pin important notes using the note actions menu.
- Focus a block and tap **Block style** to change it to a paragraph, heading, bullet, task or code. Code conversion is unavailable when it would discard links or marks. Choose **Join previous block** or use hardware Backspace at the start of a compatible block. The preceding block keeps its style.
- Undo and redo cover the current editing session, including splits, joins and style changes. The stack holds up to 32 steps, grouping consecutive keystrokes. Closing or locking the editor clears the stack. Incoming changes to the document invalidate prior steps. For older versions use synced history.
- Changes save locally and upload by page. **Done** triggers a sync. The app also polls while open and schedules network-connected background work approximately every 15 minutes, subject to Android scheduling. Tap the cloud status to retry. Keep the app installed until your offline drafts are synced.
- A conflict affects only that note. Tap **Compare** to view the server version. **Use both** restores it while retaining the phone draft as a separate note. **Keep phone** submits your edits against the received revision.

On a fresh, disposable English emulator, build `:notes:assembleDebug`, set `ANDROID_SERIAL` to the emulator and run `python3 -B apps/mobile/notes/test-editor.py` from the repository root. The test creates an isolated offline vault, types a two-block note, joins it, checks undo and redo, applies a heading, and verifies SQLite after a force-stop.

## Shared page plugins

Install a [v1 or v2 JSON definition](../../../packages/plugin-spec/README.md) in the updated desktop inspector. The phone receives enabled plugins in the vault feed. The Android library shows additional plugin actions below the Notes heading. Swipe the actions horizontally to see more. A note action creates a page with the template. A daily action opens today, with the adjacent calendar button for other dates. Search includes text and choice values from enabled plugins.

Enablement is managed on desktop. A disabled or unsupported plugin leaves an editable page body with a notice. Its fields stay in the page. The app caches the catalog for offline use and includes Journal for vaults created before catalog sync.

If a **Review settings** action appears after sync, tap it to see every row, including hidden items. Concurrent offline changes can repeat a name, exceed the limit or remove the last mood. Rename duplicates, remove extra items or restore a mood, then save. Until then, forms and charts show only the first eligible rows. Saved entries stay intact.

## Habit Tracker

Use **Add Habit Tracker** in the updated desktop plugin inspector if the active vault does not already have it. After sync, tap **Habit Tracker** on Android to open today or use its calendar icon for a different date. Each checkbox updates the page, seven-day completion bars and history. Scroll down to the full table. A check means complete, a cross means unchecked and a dash means no page for that date. Add notes below the table. All values use the regular offline page sync.

Tap the gear beside Habit Tracker in the library or in an open entry. Add or rename habits, tap the minus button to remove one, or tap **Restore** to recover its history. Tap **Save** to apply to this vault on all updated devices. Settings use the same local cache and offline upload queue as your notes. The form, bars and history columns update together.

## Daily Journal

Select a vault and tap **Today’s journal**. Android opens the entry for the phone’s local date, even if it was renamed or moved. If necessary it creates a Journal folder at the vault root and a dated page. Tap a mood to select it, tap again to clear it, and enter a track or artist in **Listening to**. Write below the panel using the regular note editor.

Tap the gear in a Journal entry or its calendar to open **Journal settings**. Use **Moods** to customize up to 32 options. In **Fields**, add up to 10 extra fields, with text, checkbox or single-choice controls. Separate choice options with commas. Tap **Save** to apply both tabs to this vault. Rename a mood or field to keep its history. Removing a field hides it until you restore it. Past entries still display a removed mood. Changes sync when connected.

Tap the **calendar icon** next to **Today’s journal** to browse the selected vault. Weeks start on Monday. Use the arrows to change months. A dot marks each day with an entry. Tap a marked day or a preview below the calendar to view or edit that page. To fill a missed day, tap an empty date, check the date shown below the grid and tap **Add entry**. Browsing alone never creates pages. **Done** returns to the same day and month. **Open today** goes straight to today’s editor.

Android renders the [bundled Journal manifest](../../../packages/plugin-spec/bundled/journal.json) through the shared page plugin contract. It writes the same `nodeira-journal` plugin ID, ISO date, lowercase mood and `listeningTo` in the page properties as Rust. A new folder syncs first. Subsequent edits upload just the changed page. Phone copies created with **Use both** keep their journal details as ordinary notes so the shortcut still opens the server entry.

Sync older desktop entries before opening the same date offline on a second device. Updated Rust and Android clients use matching UUID v5 IDs for new days in each vault. Concurrent offline edits to the same entry use the usual page conflict review.

## Scope

Use **New canvas** beside **New note** to create a standalone canvas in the current folder. Select text in a note to format it or add a link. Tap **Block commands** in the bottom toolbar or type `/` in an empty paragraph for headings, lists, quotes, callouts, code, tables, collapsible sections, PDF and canvas embeds. Scroll the toolbar horizontally for more actions. Open an embedded canvas at its source to edit the shared board. Unsupported blocks are read-only. The pilot omits executable plugins and legacy reminders and canvases.

SQLite stores changed records and pending sync progress atomically in the private no-backup directory. On first launch after a pilot upgrade, the client imports the existing JSON replica and leaves the original file intact. The app still keeps the loaded workspace in memory. Uninstalling or clearing storage removes pending drafts. Android backup is disabled.

## Build and verify

From `apps/mobile` with Android SDK 36 and JDK 17 or 21 installed, run:

```sh
bash gradlew :notes:testDebugUnitTest :notes:assemblePilot
```

The APK is under `notes/build/outputs/apk/pilot/`. The pilot uses the local debug signing key for sideloading and disables debugging. Keep that signing key for future in-place updates. Use `:notes:assembleDebug` for development.

Test pairing with a disposable v3 workspace. Create a note on Android, verify its title in Rust, edit the body in Rust and add a checklist from the phone. Disconnect the phone, toggle a task, wait for the local save, force-stop, then reconnect and check that Rust receives the update. Verify offline changes to the same page raise a conflict while other pages keep syncing.

### Production signing and coexistence

After sync the production library shows a notice when the server [announces a newer build](../../api-go/ops/deploy.md#announce-native-updates). **Later** hides that build until the app process restarts. Finish syncing, then install the privately supplied APK signed by the same key. Pilot and debug installations ignore production notices.

The production build has ID `com.deranjer.nodeira.notes.production` and appears as **Nodeira Notes**. **Nodeira Pilot** retains `com.deranjer.nodeira.notes`. Production has separate app storage and credentials. Keep the pilot installed, wait for its pending uploads to finish, pair the new app, compare notes and attachments, then verify a round trip and offline restart before retiring the pilot.

Use `bash notes/signing.sh build` from `apps/mobile` on the signing machine. Only on a new project that has never been released, run `bash notes/signing.sh init` once. The script generates a dedicated signing identity under `~/.config/nodeira-signing` and refuses to replace it. Keep encrypted backups of the keystore and password apart from the source and APK. Future builds must use the original key. A plain Gradle release build without signing credentials is unsigned.

To check a candidate, run `bash notes/signing.sh build :notes:assemblePilot` and then `bash notes/verify-apks.sh` from `apps/mobile` with `ANDROID_HOME` set. Pass the previous production APK path as the optional first argument to the verifier to check certificate continuity and flag a reused version code. Increment the version before distributing an update. The script defaults to SDK build tools 36.0.0. Set `ANDROID_BUILD_TOOLS` to override the tools directory.

### Signing key recovery

Run these commands from `apps/mobile` on a trusted Linux machine with Python 3.10+, GnuPG 2.2+, OpenSSL 3, the JDK, Android SDK build tools and a private session. Use an independently trusted, previously signed production APK. The default key directory is `~/.config/nodeira-signing`. Set `NODEIRA_SIGNING_DIR` to select another directory.

```sh
apk=/private/releases/previous-production.apk
archive=/private/offsite/nodeira-signing.zip.gpg
python3 notes/signing_recovery.py rehearse "$apk"
python3 notes/signing_recovery.py backup "$apk" "$archive"
python3 notes/signing_recovery.py verify "$apk" "$archive"
```

The rehearsal uses a random one-time passphrase and leaves no backup. The backup command prompts twice for a separate passphrase. Generate a strong unique one with a password manager and keep a recovery copy separate from the archive. The encrypted ZIP contains only `notes.p12` and `password`. Choose a new file on private storage outside the checkout and the key directory. Keep it separate from the Vigara database exports and all release downloads.

Read back the off-host copy and run `verify` on it. The tool decrypts into a private temporary directory under `/dev/shm`, checks the APK signature and package ID, compares the certificate, and signs and verifies a temporary certificate request. No key is installed during verification.

On a replacement signing machine, restore into an unused directory, then keep that directory selected when building the next update.

```sh
export NODEIRA_SIGNING_DIR="$HOME/.config/nodeira-signing-recovered"
python3 notes/signing_recovery.py restore "$apk" "$archive"
bash notes/signing.sh build :notes:assemblePilot
bash notes/verify-apks.sh "$apk"
```

If verification fails, retain the original key and archive. Check the passphrase, APK provenance and alternate backup copies before proceeding. Generating a replacement key would prevent existing production installations from accepting updates.

### Storage drill

Build `:notes:assembleDebug`. With a fresh disposable emulator already running, execute `ANDROID_SERIAL=emulator-5554 python3 notes/test-storage.py` from `apps/mobile` using the actual serial. The drill imports a synthetic multi-megabyte offline draft, checks SQLite integrity and pending data, and starts again with the legacy fixture moved aside. Use a new emulator session for each run.

## Synced history

Open a synced note and choose **Synced history** in the note actions menu to browse the latest 50 server versions in UTC. Choose a timestamp to preview the note. The phone shows a shortened preview and restores the entire document, including its properties, in the same folder. Resolve conflicts and finish syncing before restoring. If the note changes while history is open, reopen history after syncing. Restoring creates an edit and keeps the previous version in history.

## Folders and quick actions

Open **Folders** in the library to browse paths, select a folder, create a subfolder in the selected location or edit a name inline. Choose **All folders** to return to the vault root before creating a top-level folder. The move icon on a folder moves its whole branch. The destination list excludes that branch and Trash.

Swipe a note right to pin or unpin it. Swipe a note or file left, or tap its move icon, to choose a destination in the current vault. Folder moves preserve page IDs, history and file bytes. Offline changes wait for new folders to sync first.

When two devices rename the same folder or make incompatible moves, open **Review folders**. Compare the phone and server paths, then choose one. Moves that would create a cycle are disabled. Review survives a restart. Independent folder changes merge automatically.

## Trash

Use the note actions menu to move a note to Trash. To trash a folder, select its filter and open the vault menu. Open **Trash** from that menu to restore folders, notes or files. Restoring a parent reveals its contents. A trashed daily entry keeps its calendar identity. Restore it to use that date again. A conflicting offline edit requires review before it can override a deletion.

## Quick capture

Add the Nodeira quick-note widget from the Android home screen, or share plain text from another app to Nodeira. Choose the destination vault and tap **Save note**. The app stages the text for review before saving. It commits the note and Inbox folder together in SQLite, then schedules sync. An existing Inbox uses the same folder ID as desktop. If Inbox is in Trash, captures go to the vault root. Capture requires an initial pairing and at least one synced vault. Unsaved text in the quick-note screen is temporary.

## Files and photos

Use the paperclip next to **New note** to import a document or take a photo in the selected folder. The app copies the bytes into private storage before queuing a page for sync. The original filename is only a display label. **Files** shows attachments in the active vault. Search covers filenames and Markdown source.

- Tap **Open with…** on an image or PDF to download a private copy and pass read access for that file to an installed viewer. The viewer can retain a copy. Successful downloads stay available offline.
- Use **Save a copy** for any file. For Markdown the phone exports the current synced source using the original line-ending convention. The inline phone preview shows the first 32,000 characters.
- Original bytes are capped at 64 MiB. UTF-8 Markdown must also fit a 4 MiB page. A failed import leaves the source alone. Interrupted downloads discard the partial file. Transfer retries start from the beginning.
- New files queue by page ID and upload before their metadata is published. Ordinary edits can sync while another file is waiting. Keep the app installed until pending indicators clear. Photos require a camera app and permission.

### End-to-end emulator drill

Build `:notes:assembleDebug` and the Rust desktop, then use a fresh disposable emulator with the English Android file picker and an isolated PostgreSQL test database. From `apps/api-go` run the following with `ANDROID_SERIAL` and `NODEIRA_TEST_DATABASE_URL` set in the shell.

```sh
NODEIRA_TEST_EMULATOR=1 go test -count=1 -race -v -run TestReplicas ./...
```

The drill starts a private test server, pairs through an invitation JSON, interrupts the second download batch, checks the SQLite checkpoint and restarts the app. It then disconnects the tunnel, creates a folder, imports Markdown into it, reconnects and checks the original bytes in PostgreSQL. The test requires an empty emulator because it installs a debug app and writes two synthetic files into Downloads.


## Signed update rehearsal

Build and verify the minified pilot and production variants before this test. Use a fresh English-language disposable emulator and PostgreSQL test database. From `apps/api-go`, set `ANDROID_SERIAL` to that emulator, `NODEIRA_TEST_DATABASE_URL` to the disposable administrator connection and `NODEIRA_TEST_UPDATE` to the absolute path of the previous signed production APK. Run `go test -race -count=1 -v -run '^TestReplicas$' ./...`. Run the interruption drill separately with a different fresh emulator. To check app lock on the signed build, configure a synthetic PIN on the disposable emulator and set `NODEIRA_EMULATOR_PIN` to the same test value. The drill then checks authenticated enablement, cold-start privacy, unlock and authenticated disable after offline export. Never use a personal credential.

The [upgrade drill](test-update.py) installs the pilot alongside the previous production package, pairs production to the test server and checks the desktop checklist. It updates the production package in place, follows a link to a file and checks its backlink. In the Work vault it resolves a 13-habit merge, restarts and checks that the removed habit can be restored. Go verifies the saved settings and a new note in PostgreSQL. The pilot should still ask for its own pairing. Discard the emulator after the run.
