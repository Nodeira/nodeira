# Per-page sync and browser workspace

The Go service stores accounts, vaults, notes and attachments in PostgreSQL 17. Web, Rust desktop and Android clients keep offline replicas. See [account sign-in and migration](ops/accounts.md) for local passwords, optional OpenID Connect and session management over Caddy HTTPS. The legacy web, Electron and original Android clients still use the existing API.

See [reminders, ntfy and ChatGPT setup](ops/integrations.md), the [OpenAPI contract](openapi.yaml), [Linux Compose deployment](ops/deploy.md) and [backup and recovery drill](ops/README.md).

For private tailnet installations use [individual device credentials](ops/deploy.md#optional-private-remote-access). The instructions below for shared remote access apply to the legacy pilot only.

## Browser workspace

For the [design preview](../../packages/design-spec/README.md), use Node 22 and run `cd ui && npm ci && npm run dev` from this directory. The preview starts at [127.0.0.1 on port 5178](http://127.0.0.1:5178/) with editable sample vaults. Changes stay in that browser profile.

Run `bash ops/build-web.sh` before a direct Go build or test and after changing the React source or design tokens. This type-checks the shell and creates the embedded bundle. The local startup script, deployment preparation and CI run this step automatically.

Open the sync origin in a trusted browser profile. Use private HTTPS on the tailnet and [verify the browser trusts the server CA](ops/deploy.md#browser-trust-and-pairing) before handling any credentials. Issue a separate device JSON using `devices issue Browser`. Select it in **Choose device file**. The browser uses its own origin for all requests. A browser file must match the origin. On the public account server, use **Settings → Administration** and confirm your password to [download a database backup](ops/README.md#download-a-database-backup).

Open the workspace in multiple tabs on the same origin. Each tab keeps its own selection and layout. Notes and vault changes propagate through the shared IndexedDB replica, including while offline. Compatible edits merge. For overlapping edits, compare **First draft** and **Other draft**. The version set aside remains in local history. Signing out or switching accounts closes the previous account in other tabs. Locking a legacy device session reloads that tab and clears its in-memory token. It leaves local notes on disk. Only use a private OS profile. The current browser client is in development. See the [desktop parity checklist](../../docs/adr/0010-browser-workspace.md#verification-and-delivery) before using it with real data.

### Account and tabs

Click the avatar at the bottom of the jump rail to open **Account settings**. Upload or drop a PNG, JPEG or WebP up to 10 MB. Nodeira saves a center-cropped 256 × 256 thumbnail with your account and includes it in the account export. Local workspaces keep the image in this browser. Use **Remove** to restore the initial or default icon. **Sign out** is next to **Switch account**. Local workspaces use **Lock**.

Drag page tabs to reorder them. The browser remembers the order for each vault. Middle-click a tab to close it. Right-click an open page tab to close that tab, all tabs to its right or left, or every tab in the current vault. Closing a tab keeps the page and its edits.

### Arrange the Files tree

Clear search and open **Files**. Drag a note or attachment above or below another file. Drag a folder to the top or bottom edge of another folder to reorder it. A teal line marks the insertion point. Drop on the center of a folder to put an item inside it. Drop on the Files heading to move it to the vault root.

Folders stay above files. Each group has its own order at every level. For keyboard access, focus the row, press Shift+F10 and choose **Move up** or **Move down**. **Move to…** selects another parent.

The browser saves folder order in the vault folder array. The first manual file reorder assigns positions to siblings using the page property `treePosition`. Later moves usually update just the moved page. Newly added unpositioned files follow positioned ones.

The Go service stores both fields in PostgreSQL through normal sync. Web, Rust and Android use the same sibling order. Sort files by ascending signed safe integer position with page UUID as the tie breaker. Treat missing or invalid positions as unpositioned and use UUID order within that group. Traverse subfolders in their saved array order before listing a folder’s own pages. Android applies this order to its separate Notes and Files lists. Search and pinned views can use their own sort. The isolated Vite preview only saves to the current browser profile.

Right-click an item or use its **…** menu to pin it, move it or send it to Trash. Delete acts on the focused tree item. Restore it from Trash. The trailing pin unpins the item. Standalone canvases use a board icon. Rename one with F2 in the tree. **Convert to canvas** is available for a note containing only one board and blank paragraphs.

Use the funnel beside Files to filter by type. It applies to the current vault and combines with search. Choose **All types** to restore the full tree and enable reordering. Filtered folders expand independently of your saved layout.

### Quick Notes and vaults

Choose an icon when creating a vault or change it later in vault settings. Open **Quick Notes** and **Reminders** from the top of the jump rail. Use **Ctrl+Alt+N** to capture a note and **/** in this view to search titles and bodies. Switch between cards and a table. Pinned notes appear first in both views. Click a card or row to edit its optional title and body in place. Use Task list for checkboxes. Press Enter to continue a list and Enter on an empty item to end it. Edits autosave. Done or Escape collapses the editor. Use Open full note for advanced blocks.

The web client uses ordinary notes in the vault’s top-level Inbox folder for Quick Notes. Desktop and Android can still capture there. Files shows the folder when it contains other items such as attachments or subfolders. Move a quick note to a regular folder to file it away.

### Tasks

Open **Tasks** to create a standalone task or use the flag beside a checkbox in a note or Quick Note to promote just that line. Checking it in either place updates the same item. Select **Return to checklist** to keep its text and checked state while removing its schedule. Search open or completed tasks, filter by vault, or group by due date, priority, vault or source note.

For consecutive checkboxes, **Promote all (N)** appears after the first flag when at least two nonempty items can be promoted. It keeps checked items completed, skips existing tasks and opens one dialog for the shared due date, priority, repeat schedule and reminder. A paragraph separates lists. Undo reverses the group in one step.

A due date alone sends no alert. Set a reminder time and enable ntfy under **Account → Notifications**. The web client saves offline edits locally until sync. The design preview never sends alerts. Completing a recurring task advances its due date and reminder. The Reminders view also lets you snooze a task alert for 15 minutes.

### Direct links

Copy the address bar URL or right-click a note in the folder tree and choose **Copy link address**. Middle-click or Ctrl+click (Cmd+click on macOS) opens it in another browser tab. Use Back and Forward to return to earlier notes.

Synced notes use `/#/note/<page-id>`. Renaming or moving a note preserves its address. Sign in to the account that owns it. A link grants no additional access. Sync before opening the link on another device. Local recovery links use `/#/local/<page-id>` and require the same local data in the browser profile.

### Editing notes

Use the toolbar above the note for headings, lists, indentation, quotes, callouts, code and inserts. Select text for the floating toolbar with links, color, highlighting and **Clear formatting**. Select a table cell to add or remove rows and columns. **Embed PDF** accepts an existing PDF or an upload. **New canvas** beside **New note** creates a standalone page in the selected folder. The folder menu and command palette also offer **New canvas**. In a note, **Insert canvas** creates an inline board or embeds an existing canvas from this vault. Open a preview to edit its source.

The React Flow toolbar adds text cards, note references, images, web links and groups. Drag the background to pan, scroll to zoom and use the lower-left controls to fit the board. Use **Enter fullscreen** on an inline or standalone board and Esc to exit. Drop or paste an image onto a focused canvas to save it in the vault’s top-level **Attachments** folder. The image dialog lets you preview an upload before saving or reuse an existing vault image. Right-click an older image to **Move to Attachments** without changing its ID. Select a card to resize it, double-click to edit it, or drag between connection handles. Moving a group also moves fully enclosed cards. Select a connection and press Delete to remove it.

Drag or hold Shift while moving the cursor to select across adjacent text blocks. Enter splits a paragraph. Backspace at its start joins it to the previous block. Enter inside code keeps a line break. Press Ctrl+Enter for a new paragraph below the selection. Widgets and unsupported blocks separate editable regions.

Copy and cut provide plain text and HTML. Browser paste preserves supported bold, italic, strike, highlight, text colors, inline code and HTTP(S) links when the HTML matches the clipboard text. Complex markup falls back to the text. Paste into a code block or use **Ctrl+Shift+V** in Chromium for plain text. Images and other files can be added through **Files**. Block IDs, plugin properties and task completion stay with the source page.

The 4 MiB page limit includes the title, properties and serialized blocks. If a draft from an older browser version exceeds the limit, other notes still sync. Shorten the indicated draft until the status returns to **Synced**. A blocked undo or redo can be retried once there is space.

| Shortcut | Action |
| --- | --- |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo body edits in the current editor |
| Ctrl+B / Ctrl+I / Ctrl+E | Toggle bold, italic or inline code on selected text |
| Ctrl+Alt+0 / 1–6 | Paragraph or heading level |
| Ctrl+Alt+7 / 8 / 9 | Task, bullet or code block |
| Alt+↑ / ↓ | Jump to the previous or next editable block |
| Alt+Shift+↑ / ↓ | Move the selected blocks up or down |
| Ctrl+/ | Open block commands for the selection |

Type `/` in an empty paragraph and filter the menu with `h2`, `task`, `summary` or `insights`. Use the arrow keys and Enter to apply a command. Escape cancels it. Type `//` for a literal slash. Drag the handle beside a block to move it. Task summary and Page insights update from local edits. Use **History** to return to an earlier saved revision after leaving the editor.

### Journal, habits and page plugins

Open **Journal → Today** for today's entry. Select any calendar date to reopen an entry or fill in a missing day. **Journal stats** groups the month's entries by mood or a custom field. Select a bar to highlight matching dates. Use **Settings** to change mood labels and add text, choice or checkbox fields.

Choose **Plugins → Install Habit Tracker** for the current vault. Open **Habits** and pick a day. The chart and weekly table update from saved entries, including offline changes. Selecting a table date opens that day's page. Rename, remove or restore habits in **Settings**. Removing an item hides it and keeps earlier values attached to the same key.

Use **Plugins → Install from JSON** for a [shared page manifest](../../packages/plugin-spec/README.md), such as [Reading log](../../packages/plugin-spec/examples/reading.json). The browser accepts declarative v1 and v2 manifests up to 64 KiB. Installed definitions, enabled state and settings travel with the vault. A disabled or unsupported plugin leaves the page text editable and preserves its metadata.

### Offline access

Open the workspace online first, check for **Offline ready** on the login screen, sign in and wait for **Synced**. Keep the device file available locally. Reopen the same origin in the same browser profile and choose that file to work without a network. Wait for **Offline · saved locally** or **Offline · retrying** after typing before closing the tab. Changes upload automatically after the feed is verified. **Server identity changed** requires checking the deployment and recovery state. Preserve the browser profile and its queued drafts.

The service worker caches the public UI files only. The browser stores a fingerprint of an accepted credential with the feed ID so it can reopen the right local data. An observed device rejection removes this association. Revocation cannot reach an offline device and does not erase local copies. Clearing site data or browser eviction can remove unsent work. A complete, verified UI update becomes available to new tabs immediately. Existing editors keep running until you refresh them. If a browser keeps displaying the old single-tab warning, visit `/update` on the same server. Once edits have saved, refresh the tab with the old editor. Waiting tabs continue automatically. Keep site data intact to preserve drafts.

### Portable vault recovery

Use **Vault copy → Download vault** or **Commands → Portable vault backup and recovery**. This downloads an unencrypted `.tar` for the active vault. Keep it private. The snapshot includes current edits, Trash, folders, plugin settings and originals. It excludes credentials, history and sync state. Resolve competing versions first. An offline export needs every original cached. The [owner backup](ops/README.md#download-the-latest-verified-export) is a separate database archive.

To recover, **Lock** the workspace, expand **Offline vault recovery** and choose **Open local workspace**. In **Vault copy**, choose the downloaded archive or the complete [Rust snapshot folder](../desktop-rs/README.md). Check the vault name and counts before selecting **Restore locally**. To restore a browser copy on desktop, extract the trusted archive into a new empty folder first. The files inside use the desktop version 1 format.

Use only trusted copies. Checksums detect corruption. ID collisions fail without overwriting a prior restore. The browser stores recovered vaults together in an isolated local database, with no pairing or automatic upload. Reopen the local workspace to continue editing. Export changes before clearing browser storage. Anyone with access to this browser profile can open the local workspace. The 64 MiB browser file limit also applies to each restored attachment.

### Files

Choose **Add files** from a folder menu or **↑ Files** in the explorer. The browser keeps managed copies up to 64 MiB each. Open a synced attachment online and wait for **Available offline** before disconnecting. Images have a zoom control. PDF previews use the browser PDF viewer when available. Download other files to open them in a separate app.

UTF-8 Markdown uses the 4 MiB document limit including the serialized blocks. Edit the source or preview simple formatting. **Download Markdown** uses the edited text and the original line-ending convention. **Download original** always returns the imported bytes. **Convert to note** creates a separate block page beside the file. Conversion recognizes headings, checklists, bullets, fenced code, simple emphasis, inline code and HTTP links. Review complex syntax against the original.

### Standalone Markdown

Choose **Open local Markdown** before signing in, or **Local Markdown** in the workspace sidebar. The command menu also offers this action. Ctrl/Cmd+Shift+O works when the browser permits it. Open a single `.md` or `.markdown` file up to 4 MiB. Preview uses the page converter. **Import as page** shows the destination and fallback count before creating a separate vault note. Only the confirmed note goes into the vault. Future edits to the file stay separate.

On browsers with the file picker API, **Open original** links the file. **Check original** compares the bytes on disk. Nodeira also checks on window focus, before writing, after staging and after closing the writer. A detected change opens a comparison. Download your copy before reloading from disk. Avoid concurrent saves in another editor because the final check and replacement cannot be atomic. **Save original** or Ctrl/Cmd+S requires write access. When working on a copy, use **Download copy** or Ctrl/Cmd+S. Browsers without the picker can only open copies.

The editor preserves UTF-8 BOM and LF or CRLF. Invalid UTF-8, mixed endings, lone CR and NUL open read-only with original bytes available for download. Only one tab can open the standalone Markdown dialog per workspace. IndexedDB holds one unencrypted draft per sync feed and one for the local workspace, including original bytes, edits and any linked handle. Anyone with access to that browser profile may be able to read it. Save, download or discard the draft before clearing site data. A download leaves the draft available.

### Reviewed folder imports

In **↑ Files**, select **Markdown** or **Google Keep** under **Import a folder as notes**. The same actions appear in **Commands**. Choose a Markdown directory or the Keep directory of an extracted Takeout export. The browser reads the selected files locally. Uncheck any unwanted notes and inspect **Skipped sources** before choosing **Import selected**.

Markdown preserves subfolders. Keep reads top-level JSON files and sibling attachments. It retains pins, labels, checklists, archive status and timestamps. Use **Links** on an imported Keep note to find its attachments. Trashed notes, malformed JSON, missing media and unsafe attachment paths are skipped. Source notes are limited to 4 MiB each, attachments to 64 MiB each and batches to 10,000 notes and 128 MiB of converted pages. Browser storage limits also apply.

The selected pages, folders and originals commit together locally and sync incrementally. The browser and Rust desktop recognize previously imported sources by the same fingerprint within the vault. Changing source bytes, names, relative paths or attachment contents makes a new import. Keep your source files until you have checked the result on another device.

### Concurrent edits

The browser remembers the last shared version with each unsent edit. Independent changes to separate blocks, links, plugin fields or folders can merge on reconnect. A competing edit to a single block, a conflicting move or a change involving Trash may need review. Open the flagged page or select **Review vault changes**. Compare both versions and expand **Full record** for properties and plugin data.

**Keep local** publishes the browser version. **Use server** accepts the incoming version. Both actions first save the version you set aside in this browser. If that write fails, both versions remain in review. Vault decisions retain newly created folders from both devices. As on desktop, pending plugin settings apply by key over incoming settings. A pending rename to the same mood or habit takes precedence when the browser resubmits it.

To recover an earlier vault name, icon, folder layout or plugin setting, select the vault icon and **Vault history**, or use **Commands → Vault history**. Restoring keeps new folder IDs, plugin definitions and setting keys. Pages stay in their folders. On an attachment, choose **File history** to recover file metadata, location, Trash state and Markdown edits. Original bytes remain unchanged. Older Markdown checkpoints that contain only the document retain the current location and file metadata.

Choose a checkpoint, review the preview and select **Restore this version**. The current version is checkpointed first. Vault and file history each keep up to 20 local versions per item in this browser profile. You can restore offline and sync on reconnect. Clearing browser storage deletes these checkpoints.

### Workspace shortcuts

Select the icon beside the vault name to customize it. F6 switches between the editor and the current page in Files. Use Up and Down to navigate, Left and Right to collapse or expand, Home to reach the vault root and End to reach the last visible item. Enter opens a note or selects a folder for new notes, files and folders. Select the **Files** heading to use the root. F2 renames a folder inline. Shift+F10 opens item actions. Ctrl+M opens the destination picker. Choose a folder and press Enter to move, or Escape to cancel.

Open **Links** or press Ctrl+Alt+L for the inspector. Search by page title or folder path and press Enter to link the first match. Escape returns to the editor. Use **Insert in page** to add Task summary or Page insights. Ctrl+Z reverses insertion or removal. The **Enabled** switches affect only this vault in this browser profile. The portable archive includes those preferences. Page plugin settings still sync across devices.

In a Journal or Habit Tracker calendar, Tab enters the day grid. Left and Right move by day. Up and Down move by week. The calendar changes months as you cross a boundary. Press Enter to open or create the highlighted day.

Press / outside text fields to search notes. Ctrl+K opens commands, grouped by task and plugin. Ctrl+Shift+P also opens commands. Ctrl+P finds a page by title or content. The **Commands** button works when the browser reserves a shortcut. Ctrl+Alt+N or a bookmark to `/?capture` opens quick capture. Ctrl+Enter saves a multiline note to the active vault's Inbox. Cancel leaves the vault unchanged.

Open **History** on a note to preview up to 50 shared revisions. **Save checkpoint** stores a copy in this browser profile. **Local** lists the last 20 checkpoints per page and works while a signed-in tab is offline. Each restore saves a local checkpoint first, then syncs the restored title, blocks and properties as an edit in the current folder. Clearing browser storage deletes local checkpoints and any unsynced changes.

For the browser integration test, install the desktop build prerequisites and Cargo dependencies, run `bash gradlew :notes:testDebugUnitTest` in `apps/mobile` to cache the Android test dependencies, make Playwright, its Chromium installation and `axe-core@4.10.3` available to Node, then run `NODEIRA_TEST_WEB=1 bash ops/test-vigara.sh` after building the static service. The test uses disposable storage and loopback credentials.

The [native browser test](ops/test-native-browser.sh) also needs Xvfb, xauth, Openbox, xdotool, D-Bus, gdbus, AT-SPI and the Atspi bindings for the system Python. The [Linux workflow](../../.github/workflows/document.yml) lists the Ubuntu packages. Run the script through the rehearsal, or set `NODEIRA_LOCAL_PORT` to the isolated test service port and run `bash ops/test-native-browser.sh` here. It starts a private X display and accessibility bus, creates a temporary Chromium profile and edits a synthetic file. It reads Linux accessibility focus without launching a screen reader. The clipboard check opens a second isolated profile in the Rust desktop app, pastes from Chromium, verifies SQLite after undo and redo, and pastes back into the browser. Build the desktop client first with `cargo build --locked -p nodeira-desktop` in `apps/desktop-rs` or point `NODEIRA_TEST_BINARY` at an extracted Linux release executable.

## Connect another desktop to the shared-token pilot

1. Connect both devices to the same tailnet. Allow TCP 8443 to the host in the tailnet policy and host firewall. Keep the host awake and the service running.
2. Securely copy **only** `~/.config/nodeira-pilot/nodeira-device.json` from the host to a private directory on the second device. This file grants read and write access to every synced vault. Keep it out of source control, chat, shared folders and logs. On Unix, set permissions to 600.
3. On the second device, use a checkout containing the v3 desktop changes. With Rust stable and the native build dependencies installed, run from the repository root.

```sh
cargo build --locked --manifest-path apps/desktop-rs/Cargo.toml
apps/api-go/local.sh remote "$HOME/.config/nodeira-pilot/nodeira-device.json"
```

The launcher uses a separate `nodeira-remote` SQLite profile. Wait for **Synced** before editing a new profile. Look for your vaults, edit a note and check the other device. Hover over the sync status to see the connected origin or a transport error. Click to retry.

For a native executable without the Bash launcher, set `NODEIRA_DEVICE_FILE` to the absolute path of the copied JSON file before launching. Use `NODEIRA_PROFILE` to choose a separate data directory. One process can write a profile at a time. Always use a fresh profile for a different server. Connecting an existing profile can publish local data.

## Run the host on Linux

Install Go 1.25+, Docker, OpenSSL, Python 3, Tailscale and a systemd user session. Use Bash from the repository root. Start Tailscale before provisioning. The HTTPS setup is a one-time step.

```sh
cargo build --locked --manifest-path apps/desktop-rs/Cargo.toml
apps/api-go/local.sh start
apps/api-go/private-https.sh
systemctl --user stop nodeira-sync
apps/api-go/local.sh start
apps/api-go/local.sh desktop
```

Skip HTTPS provisioning for a loopback-only host. After reboot or logout, run `apps/api-go/local.sh start` when the tailnet address is available. The launcher creates a transient user service. To upgrade an active service, stop the unit before running start. Check `journalctl --user -u nodeira-sync` for listener errors. To stop the service and container, run `apps/api-go/local.sh stop`. The volume `nodeira-sync-data` persists. An ordinary Cargo launch without sync configuration uses the independent local-only profile.

The host desktop uses `nodeira-synced` under the OS local data directory. Local API traffic uses 127.0.0.1 port 17451. PostgreSQL stays on 127.0.0.1 port 17452. Remote HTTPS binds to the selected Tailscale IPv4 address on port 8443 with TLS 1.3. The device file contains the origin, a distinct remote bearer token and the private CA's public certificate. The client checks the certificate and IP and disables redirects. The private CA signing key is discarded after issuance. The leaf certificate lasts 730 days. A host address change requires reprovisioning.

Credentials live under `$XDG_CONFIG_HOME/nodeira-pilot`, normally `~/.config/nodeira-pilot`. Never distribute the host key, database or server environment files. Remote clients share a single credential. To revoke access, stop the service, move `remote.env`, `nodeira-device.json`, `sync.pem`, `sync.key` and `ca.pem` to a private backup outside that directory, regenerate with `private-https.sh`, start the service and redistribute the new device file. Retain the local and database environment files.

## What syncs

- The first connection downloads the latest revision of each vault and page. New profiles replace unchanged sample data. The server migrates the last v2 snapshot once in a transaction and retains old snapshots. Upgrade all synced clients together. Old clients cannot use v3.
- A page includes its document, folder placement and file metadata. A title, pin, Journal field or body change transfers only that page. Names, icons and folders share a separate record per vault. The vault also carries its declarative plugin catalog, enablement and settings. Tabs, local search and the inspector stay local.
- A [plugin setting](../../packages/plugin-spec/README.md#review-after-concurrent-edits) keeps its key when hidden. Older clients that omit existing overrides receive a rejected upload. Use updated clients to resolve duplicate or excess rows without discarding settings or historical values.
- Folder IDs stay in the vault when trashed. The service checks changed page destinations against the final vault metadata inside the transaction. If a competing revision leaves a required folder missing, the whole batch rolls back. Both clients wait for a new destination folder to sync before publishing moves.
- Original files are immutable by UUID. They travel separately on import and when missing on another device. The limit is 64 MiB **per file**. Missing or oversized local files remain unsynced. Editing Markdown sends the page containing its source.
- SQLite retains the local workspace, base revisions and pending batch across restart. **Conflict** concerns the named item only. **Keep local** publishes it against the observed revision. **Use server** archives the local snapshot in SQLite's `sync_archive` and replaces the item. Other pages continue syncing. Independent edits to different top-level blocks or individual Journal fields can merge against the common base. Overlapping same-block edits require review.
- Trash and restore propagate by record. Restoring requires an explicit false marker. Devices have individual access in the new deployment. Both clients browse the last 50 server versions. Older revisions can be pruned manually using the recovery runbook. Desktop keeps up to 50 local recovery points per page. PostgreSQL stores immutable item versions. Back up the database, credentials and local data directories.

## Protocol and verification

`POST /v3/sync` takes a server identity, an `after` cursor and up to 128 changes. Each has an ID, expected revision and JSON data. Begin with an empty server string, cursor zero and no changes. Writers lock one feed counter, compare individual revisions and append matching records atomically. A stale write returns the latest value through the same ordered feed. Replaying an already committed batch cannot create a second version. The client follows the `more` flag and commits incoming records and the cursor together. Authenticated `PUT` and `GET /v3/assets/{uuid}` transfer raw file bytes. See [ADR 0005](../../docs/adr/0005-postgres-sync.md).

Run the following from `apps/api-go` with a disposable PostgreSQL instance and a built desktop. Set `NODEIRA_TEST_DATABASE_URL` to a test login with database creation privileges. The integration harness creates a disposable database, runs two Rust replicas and drops only that database. The test uses an ephemeral loopback listener. Verify private HTTPS separately with the second desktop.

```sh
go vet ./...
: "${NODEIRA_TEST_DATABASE_URL:?Set an isolated PostgreSQL test URL}"
go test -race -count=1 -v ./...
```
