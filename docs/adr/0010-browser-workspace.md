# 0010 · Browser workspace on the personal sync service

## Decision

The relaunch includes a browser client with desktop feature parity. It shares the [block model](0001-block-documents.md), [Go feed](0005-postgres-sync.md), [workspace](0007-desktop-workspace.md) and [plugin manifest](0009-declarative-page-plugins.md). The owner still handles the transfer of legacy data. The existing NestJS web client continues to serve the old deployment.

## Context and alternatives

The existing browser app depends on legacy storage and collaborative editing. Retrofitting that stack would require a second model for writes and conflicts. Streaming a Linux desktop session would leave offline editing and file selection dependent on the host. The new browser UI runs in the user's browser and serves its files from the same Go binary as sync.

## Consequences

Use HTTPS and [account sessions](0011-account-authentication.md). Scope IndexedDB replicas and browser coordination to the feed UUID. A device grant must never permit a whole-database download. Archive downloads use a distinct owner credential.

### Multiple tabs

Use short IndexedDB transactions to read the latest stored row, compare it to the editor’s starting version and merge independent changes. Preserve overlapping drafts for explicit review and checkpoint the discarded version. Apply server changes and the feed cursor atomically. Never advance the cursor from an editor save.

Notify peers of changed IDs with BroadcastChannel. Re-read shared storage on focus and takeover. Acquire a Web Lock per feed for one sync cycle. Other tabs continue editing and keep a fallback timer. The next leader checks the feed for unacknowledged writes before resending. Local recovery follows the same edit rules without network access. Limit the standalone Markdown lock to its one recovery slot while the dialog is open.

Keep navigation in session storage, seeding new tabs from the last layout. A new tab can request the current session handle from an open workspace. The matching HttpOnly cookie remains necessary for server access. Rotate the browser session generation on login, sign-out or switch to invalidate open account workspaces.

### Offline access

Install a versioned service worker for an explicit list of public UI assets. Require matching build IDs before activating an update. Allow existing tabs to finish with their original build. Keep the sync feed, assets, history and backup routes outside the shell cache. Associate each accepted device fingerprint with its server UUID. Offline access requires the same credential and saved records. Confirm the server and cursor before uploading from an offline launch. A rejection removes the fingerprint association. Local data remains accessible to the OS profile owner.

Keep portable recovery in a separate local IndexedDB database without credentials, sync requests or a pairing path. The browser wraps the desktop version 1 files in an uncompressed tar archive. Check manifest digests, document structure, IDs and references before committing pages and original attachments in a single transaction. Local recovery data remains accessible to anyone using that browser profile. A device credential can export data it already has access to. Server database archives still require owner authorization.

Desktop-only operating system actions need a browser equivalent. Examples include file pickers for local imports, a launch URL for capture, and a save dialog for exported work. Preserve IDs, plugin fields, unknown records, attachment originals, conflict choices and data after offline restart. Keep the native clients and browser interoperable through release upgrades.

## Verification and delivery

Each open row remains a release gate. Exercise the same data across Rust, Chromium and Android with an isolated PostgreSQL server. Include narrow screens, keyboard navigation, focus and accessibility. Rehearse a browser update with pending edits.

- [x] Open a workspace, create a vault and note, split and join plain blocks, pin, trash and restore. Retain a browser draft across reload and resolve a concurrent edit against the server.
- [x] Download a verified server backup through a dedicated web form with separate authorization.
- [x] Customize vault names and icons, navigate tabs and views, search, rename inline, move nested folders and pages by keyboard or drag, trash and restore a branch.
- [x] Run commands, capture into the shared Inbox, inspect page counts, add and remove links and follow backlinks from desktop.
- [x] [Chromium keyboard checks](../../apps/api-go/ops/test-keyboard.cjs) exercise the editor, F6 cursor recovery, explorer navigation, rename and move, destination selection, search, links, plugin inspector controls, command picker, calendar and settings at wide and narrow widths.
- [x] Escape returns to the original caret after quick capture, file import, both folder import dialogs, portable backup and page or vault history. Verified accessible dialog names and retention of a backward selection through the page switcher.
- [x] The [Linux rehearsal](../../apps/api-go/ops/test-native-browser.sh) reads AT-SPI focus in both Chromium and the Rust client. With Orca installed, set `NODEIRA_TEST_ORCA=1` alongside `NODEIRA_TEST_WEB=1` in the registry rehearsal to check speech events on a private bus. Verified the Markdown editor, note editing, navigation and command announcements in the combined session.
- [ ] Finish manual keyboard and focus review with the daily desktop environment and screen reader, including system and browser shortcut conflicts.
- [x] [Standalone Markdown checks](../../apps/api-go/ops/test-direct.cjs) cover explicit save, offline draft recovery, copy downloads, external changes and reviewed conversion. Compare original bytes before and during staged replacement and verify the result. The browser cannot guarantee atomic replacement conditional on unchanged bytes.
- [x] [Native Linux rehearsal](../../apps/api-go/ops/test-native-browser.cjs) opens and cancels the GTK picker, edits a real temporary Markdown file, declines and then grants Chromium write permission, and compares an external filesystem change before a reload. Linux AT-SPI reports focus on the editor and permission controls.
- [x] Desktop key events in Chromium on Linux exercise F6, Ctrl+K, Ctrl+P, Ctrl+Shift+P, Ctrl+Alt+N and Ctrl+Shift+O. The application receives these shortcuts under Openbox. Keep command buttons available for environments that reserve keys.
- [x] [Chromium editor checks](../../apps/api-go/ops/test-editor.cjs) cover cross-block selection, plain text copy, cut and paste, marks, undo, redo, slash commands, drag, keyboard reordering, tasks, inline widgets and preserving a future block and unknown run metadata.
- [x] Browser clipboard transfers include a plain representation for desktop interoperability and a restricted HTML representation for inline marks and web links. Browser paste requires matching text, excludes unsupported markup and leaves code literal.
- [x] Preview and restore shared revisions, checkpoint the current page before restoring and restore from local history while disconnected.
- [x] Recover a newer draft after a lost acknowledgement and preserve queued edits across the IndexedDB upgrade from version 1 to 2.
- [x] Start offline, capture into the Inbox, reopen offline and reconnect. Reject an unknown device, an observed revoked grant and a mismatched feed.
- [x] Merge independent block, property and tree changes across offline restart. Compare versions side by side, checkpoint a local note before accepting the server copy and retain newly added folders.
- [x] [Recovery checks](../../apps/api-go/ops/test-recovery.cjs) verify offline recovery of discarded vault settings and file edits, preservation of original bytes and replay of pending plugin settings by key as on desktop.
- [x] Import files offline, preview images and PDFs, download originals, edit and export Markdown with CRLF and convert basic Markdown into a separate page.
- [x] Review nested Markdown and extracted Google Keep imports, retain linked media, skip unsafe paths and recognize unchanged sources across Rust and Chromium.
- [x] Download the active vault in the desktop portable format, restore the archive or an exported directory into a local workspace, and reject conflicting IDs and damaged data.
- [x] Render the shared declarative plugins including Journal and Habit Tracker, calendars, settings, charts, tables, custom fields, installation and enablement.
- [x] [Chromium upgrade rehearsal](../../apps/api-go/ops/test-upgrade.cjs) exercises rejected and waiting updates on a single origin, offline launch after activation and replay of an unsynced note. It varies the build ID and shell contents using a local proxy.
- [ ] Repeat on production HTTPS with versioned release artifacts and verify cross-client, offline, performance and accessibility behavior before switch-over.
