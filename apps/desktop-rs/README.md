# Native desktop workspace

[Account sign-in, offline notes and migration](../api-go/ops/accounts.md) for the Go service, web, Rust desktop and Android.


Run the native Craft pilot from the repository root with Rust stable and access to the pinned Storytold Git dependencies.

```sh
cargo run --locked --manifest-path apps/desktop-rs/Cargo.toml -p nodeira-desktop
```

For optional PostgreSQL replication, follow the [personal sync quickstart](../api-go/README.md). The synced launcher uses its own profile.

The native pilot saves automatically, works offline and needs no account. It uses the Craft widget runtime, system fonts and eframe with Glow. A new profile starts with an empty Personal vault. Set `NODEIRA_DEMO=1` only for a disposable profile to seed sample data. Existing Electron data and earlier in-memory windows are separate.

A paired desktop can use **Download backup** in the status bar to save the latest verified PostgreSQL archive with a separate [backup token](../api-go/ops/README.md#download-the-latest-verified-export). This includes all synced vaults and history, and excludes pending device edits. Save it to private storage.

The status bar shows **Update available** when a successful sync advertises a newer stable desktop version. Hover for the installed version. Click to dismiss this release until the app restarts. Finish syncing before manually installing the verified Debian package.

## Windows x64 test build

Download the **Nodeira-Windows-x64** artifact from the [Windows workflow](https://github.com/Nodeira/nodeira/actions/workflows/windows-native.yml?query=branch%3Awindows-check%2Fdesktop) while signed in to GitHub. Extract the ZIP into a new folder. Run `Nodeira.exe` for local notes or close the app and run `Pair Nodeira.cmd` to choose a dedicated device JSON. Check the server address before confirming. See [Windows setup](packaging/windows.md) for profile paths, offline use and PDF preview dependencies.

Issue a separate device on the [sync host](../api-go/ops/deploy.md) for this PC. For the default Caddy stack, run this in a private terminal on the Docker host and transfer the resulting file privately.

```sh
umask 077
docker exec nodeira-native-sync /nodeira-sync devices issue WindowsPC > windows-device.json
```

To build from this directory on Windows with Rust stable for x64 MSVC, Visual Studio C++ build tools, CMake and PowerShell, run the following. The portable test package is unsigned and contains no credentials.

```powershell
cargo build --release --locked -p nodeira-desktop
cargo test --release --locked --workspace
./packaging/windows.ps1
```

## Linux packaging

Run `bash packaging/linux.sh` from this directory to build the optimized Debian package and checksum under `target/deliverables`. The launcher uses `~/.local/share/nodeira-notes/local` for offline-only use. To open a separate synced profile, place the device file in `~/.config/nodeira-notes/nodeira-device.json` with mode 0600. The launcher then selects `~/.local/share/nodeira-notes/paired`. Moving the device file does not transfer local-only pages between profiles. These paths honor XDG overrides.

Assign `nodeira-notes --capture` to a global shortcut in your desktop environment, or use the desktop entry’s **Quick capture** action. On Linux a local socket forwards the request to the running profile. Ctrl+Shift+N uses the same action inside the editor. Both open a draft in memory. The first edit saves the note to Inbox. Press Escape before editing to return to the previous page or Markdown file without creating a note. If a slash menu is open, Escape dismisses that menu first. Ctrl+P switches pages and Ctrl+Shift+P opens commands. The search index uses SQLite FTS5 substring matching for queries of three or more characters and scans shorter queries.

## Try the workspace

- Press **Ctrl/Cmd+N** to create a page. A title is optional. Click the heading to rename it inline. Press Enter in the body to split a block or Backspace at the start to join. Drag or Shift+Arrow across blocks, copy, cut and paste plain text. Undo with Ctrl/Cmd+Z and redo with Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y.
- In a demo profile open **Development → Projects → Nodeira → Desktop release**. Toggle a task and watch the live summary. Adjacent editable blocks share one selection, including headings and code. Widgets separate editing regions. Select text and use **Ctrl/Cmd+B**, **I** or **E** with the same modifier for bold, italic or inline code. Code blocks keep their literal text. Choose **New canvas** in the explorer or command palette to create a standalone card board. Use the formatting toolbar for links, strike, highlight and colors. Open **More** for additional block styles, list indentation, editable tables, collapsible sections, PDFs and canvases. Select a canvas preview to open its source note. The system clipboard uses plain text.
- Switch vaults from the explorer menu. Click the icon beside it to choose a Craft icon or change the vault name inline. Right-click a folder to rename it in place. Expand a folder to set the destination for new items. Use **Ctrl/Cmd+K** to search within the current vault.
- Click the calendar in the rail or **Open today** under Journal. Each vault has one page per local date. Select another date to open or create that entry. Dates with entries are teal and today is underlined. Renaming the page leaves its date intact. Mood and Listening to are optional. Disable Journal to hide its controls and keep the pages and metadata.

## Explorer controls

Drag a page, pinned shortcut, managed file or folder onto a folder in **Files**. Drop on the **FILES** heading to move to the vault root. A teal outline identifies a valid destination. Right-click an item and choose **Move to** to see destinations by path, including collapsed folders. Moves stay in the current vault and keep IDs, links, pins and file contents. Moving a folder carries its whole branch.

Press **F6** to show Files and select the active page. This clears the search filter. Use Up and Down to navigate, Right to expand or enter a folder, Left to collapse or go to its parent, Home for the root and End for the last visible item. Enter opens a page or selects the folder for new items. F2 renames a folder inline.

To move the selected item, press **Ctrl+M**, navigate to a different folder or Home, then press Enter. Escape cancels a pending move. F6 returns to the editor. Desktop sync can combine an independent rename and move. If two devices move the same folder to different parents, review the vault conflict before choosing which tree to keep.

Run `bash test-tree.sh` after a debug build to check keyboard and pointer controls, cycle rejection and restart in a temporary demo profile on Xvfb.

## Block controls

Type `/` in an empty text block or use **Ctrl+/** on an existing selection. Filter by typing, then click a choice or use the arrow keys and Enter or Tab. Escape closes the menu. Try `/h1`, `/task` or `/bullet`. Type `//` for one literal slash. Pasted text and slashes typed inside code stay literal.

| Shortcut | Result |
| --- | --- |
| Ctrl+Alt+0 | Paragraph |
| Ctrl+Alt+1 through 6 | Heading at that level |
| Ctrl+Alt+7, 8 or 9 | Task, bullet or code block |
| Ctrl+Enter | New paragraph after the selected blocks, including after code |
| Alt+Up or Down | Jump to the previous or next editable block across widgets |
| Alt+Shift+Up or Down | Move selected blocks one position up or down |

Hover over a block and drag its six-dot handle to the teal line to move it. This works for top-level widgets too. Use `/summary` or `/insights` to insert an enabled widget above the current selection. Each can appear once per page. The cursor stays in the text. Styles and moves support undo. Converting marked or linked text to code, or multiline code to another style, is blocked to protect content.

The desktop build includes AccessKit for Linux screen readers. In the command palette (Ctrl+Shift+P), page switcher (Ctrl+P) and block menu (Ctrl+/), use Up and Down to hear the highlighted item and position. Enter applies it. Escape closes the menu. Escape in search clears the query and returns to the editor.

For Linux regression tests, run `bash test-blocks.sh` after a debug build. After packaging, run `python3 test-capture.py target/deliverables/nodeira-notes_0.9.2_amd64.deb` with the matching package filename. Both use isolated Xvfb profiles and xdotool. The capture drill also needs Openbox, xprop, xmessage and desktop-file-validate. It binds Ctrl+Shift+Q only in the test session.

## Page links

Open a vault note and click **Links** or press **Ctrl/Cmd+L**. Search the same vault by title or folder. Select **+ Link** to add a reference, or click a page title to open it in a tab. **Unlink** removes the outgoing reference. Use Undo or Redo from the source page after closing the dialog.

Notes and managed files display backlinks. Files can be targets. Links use page IDs, so moving or renaming a target keeps the connection. A missing target or one in Trash appears as unavailable until it returns. A trashed source stops showing in backlinks. These references are page properties, separate from inline web URLs and local Markdown files. The browser also follows existing inline page and block references to their containing page. Inline references are read-only.

## Local Markdown

Use **Ctrl/Cmd+Shift+O** or launch `nodeira-desktop --markdown /path/to/notes.md`. Open one .md or .markdown file outside the profile, up to 4 MiB. Source and preview stay local. **Ctrl/Cmd+S** replaces the original explicitly and preserves a UTF-8 BOM and uniform LF or CRLF endings. Other encodings, mixed endings and binary content open read-only.

**Ctrl/Cmd+W** returns to vaults. Choose **Resume Markdown** to continue a draft. Unsaved changes, the original text and its path are stored in plaintext in `markdown-draft.json` inside the profile. A recovered draft takes priority over command-line files. Save or discard the draft before opening another file.

If the original changes, compare both versions and save a new copy or reload the disk version. A new copy leaves the draft attached to its original path. Linux replacement requires filesystem support for atomic exchange. Use a new copy for linked files, files with special permissions or files whose extended metadata you need to preserve. Avoid concurrent writes during save.

**Import as page** converts the current buffer to independent blocks in the active vault. Review the fallback count before confirming. Supported headings, lists, tasks, text styles and code become editable blocks. Unsupported sections remain literal Markdown in code blocks. Only the new page participates in vault sync.

Run `bash test-markdown.sh` after a debug build on Linux with Xvfb, xdotool, Python 3 and default display scaling. The test uses synthetic files in a temporary profile under target.

## Import a folder

Select the destination vault and use **Ctrl/Cmd+Shift+P**. Choose **Import Markdown folder** or **Import Google Keep folder**. You can also launch with `--import-markdown /path/to/notes` or `--import-keep /path/to/Takeout/Keep`. Both open the same review. Check the destination, skipped files and media, clear any notes you want to leave out and choose **Import into vault**. Escape cancels. Paired vaults sync accepted notes and files. Source files stay untouched.

- Markdown recursively imports .md and .markdown as editable pages inside a new **Markdown import** folder. Relative folder names are preserved. Unsupported sections stay in literal code blocks. Linked files and embedded images are left external.
- For Keep, extract a trusted Takeout archive and choose the **Keep** folder containing the JSON files. The importer reads top-level JSON, converts plain text and checklist items, keeps pins and label names as tags, and places archived notes under **Archive**. Color and timestamps are stored as metadata. Matching media in the same directory becomes file pages alongside the note. Notes with missing, linked, nested or oversized attachments are skipped as a unit. Trash, HTML, reminders, sharing permissions and assignments are excluded.
- Hidden files and symbolic links are skipped. Each source note and converted page must fit 4 MiB. Each attachment must fit 64 MiB. For large collections split the input into folders of up to 10,000 notes with at most 128 MiB of converted page JSON. Keep source folders separate from the profile. Scanning runs in the background. Committing a large selection can keep the window busy.
- Repeat imports skip the same relative filename, source bytes and attachment bytes in the same vault, including earlier imports in Trash. Renames and changes create new copies in a new folder. Keep the original export until you verify the result. A fingerprint travels with the note. Absolute source paths stay local.

## Portable vaults

Open **Ctrl/Cmd+Shift+P → Export portable vault**. Pick a private directory outside the profile. The app creates a new `nodeira-<uuid>` directory for the active vault. This is a **plaintext snapshot** of the local state, including unsynced native pages, Trash, folder hierarchy, tabs, plugin settings and original attachments. Finish any pending downloads before export. An unavailable original fails the export. Large transfers can keep the window busy.

For [browser recovery](../api-go/README.md#portable-vault-recovery), select the whole exported directory in the local workspace. To restore a trusted browser export on desktop, extract the portable vault tar into a new empty directory first. Choose that directory in the offline profile. The separate PostgreSQL archive from the Backups page uses a different restore procedure.

Keep the directory together. Version 1 uses `manifest.json`, `manifest.sha256`, a vault header and UUID-named JSON records with optional binary assets. A header or manifest can be up to 32 MiB and an entry up to 8 MiB. Checksums detect damage. Restore only trusted snapshots. History, credentials, sync state, separately installed plugins and local Markdown recovery files are excluded. Keep independent encrypted backups of the server and profiles.

Use **Restore portable vault offline** in a separate offline profile. Restore adds the vault with its original IDs and rejects collisions. Restoring marks the whole destination profile offline, even if launched later with pairing credentials. Use a fresh directory for recovery and keep your paired profile separate. After an interrupted transfer, retry the same snapshot. Completed files are reused only if their checksums match. A forced shutdown can leave unreferenced temporary files.

The Linux launcher also supports unattended export and restore with the app closed. Set absolute paths for the source profile and existing private backup directory. The export command prints the saved path. This example uses a fresh recovery profile and disables automatic pairing in the launcher.

```sh
snapshot=$(NODEIRA_PROFILE="$source_profile" nodeira-notes --export-vault "$backup_dir") || exit 1
recovery=$(mktemp -d "$HOME/nodeira-recovery.XXXXXXXX") || exit 1
NODEIRA_OFFLINE=1 NODEIRA_PROFILE="$recovery" nodeira-notes --restore-vault "$snapshot" &&
NODEIRA_OFFLINE=1 NODEIRA_PROFILE="$recovery" nodeira-notes
```

The [Linux drill](test-markdown.sh) checks writer exclusion, byte-identical SQLite records on reopen, rejection of accidental pairing and [retry after a killed restore](test-portable.py).

## Recover after server loss

Use this only after [promoting a verified backup](../api-go/ops/README.md#replacing-a-lost-server) to a new server UUID. For a credential change on an unchanged feed, keep using the original profile. Close Nodeira and preserve a complete copy of the old paired profile, including SQLite sidecars and the files directory. Work from that copy. Keep the original offline.

Set `source_profile` to the copy, `device` to the newly issued device JSON, and `ARCHIVED_UUID` and `NEW_UUID` to the two identities from server recovery. Use a private, encrypted location for the plaintext output. The example creates a new directory under your home folder.

```sh
parent=$(mktemp -d "$HOME/nodeira-recovery.XXXXXXXX") || exit 1
recovered=$(NODEIRA_DEVICE_FILE="$device" nodeira-notes --recover-profile \
  "$source_profile" "$ARCHIVED_UUID" "$NEW_UUID" "$parent") || exit 1
NODEIRA_OFFLINE=1 NODEIRA_PROFILE="$recovered" nodeira-notes
```

For an [Android recovery copy](../mobile/notes/README.md#recover-phone-drafts-after-server-loss), set `source_profile` to the trusted `.nodeira` file and use the same commands. Keep it private. A missing uncached original must exist on the restored server. Recover the device holding that file first if needed. Damaged copies and missing originals stop recovery before publishing a profile. After an interruption, treat leftover `.phone-*` directories as private attachment data.

Recovery reads the current desktop SQLite workspace or phone snapshot and pulls the replacement feed from revision zero. It never sends the old pending batch or uploads local changes. It checks server IDs, downloads originals and refuses conflicting attachment bytes. Keep the source for older revisions, archived conflicts, local Markdown recovery files and local plugins. Those are outside the recovered workspace. Ignore incomplete `.recovering-*` staging directories after an interruption and rerun from the preserved copy.

Inspect `recovery-report.json` in the printed profile. `localOnly` lists records absent from the restored server, including post-backup notes. `review` lists records with two versions. Each `review/<id>.json` contains both versions as they were during recovery. Keep the server quiet during comparison. Close the offline window before proceeding.

**Starting the recovered profile with credentials publishes local-only records.** Conflicting records wait for **Keep local** or **Use server** in the status bar. Review the corresponding ID before choosing. A page that references a local folder waits for the folder to sync.

```sh
NODEIRA_DEVICE_FILE="$device" NODEIRA_PROFILE="$recovered" nodeira-notes
```

Continue using the recovered profile path with its new credential. Confirm the result on a separate clean device before retiring the old profile.

## Managed files

Use **Ctrl/Cmd+O**, the import button or a file drop. The app copies each file into the profile. Renaming a tab's page changes its display title. **Save as** exports a copy to the destination you choose.

| Type | Behavior |
| --- | --- |
| Markdown (.md, .markdown) | UTF-8 source and a basic local preview. Edits go to SQLite. Export writes the current source with LF or CRLF. Mixed endings are normalized. The serialized page must fit the 4 MiB document limit. |
| PDF | Page navigation and zoom. Install Poppler's `pdfinfo` and `pdftoppm` on PATH for previews, e.g. `poppler-utils` on Debian. |
| PNG, JPEG, BMP, WebP, GIF | Static preview and zoom. The original stays available at full resolution. |
| Other files | Save a copy of the original bytes. |

## Storage and plugins

The default profile is `nodeira-native` under the OS local data directory, usually `~/.local/share/nodeira-native` on Linux. Set `NODEIRA_PROFILE` to use a separate directory. Only one process can write each profile. Close the app and copy the **whole directory** for a backup.

- `workspace.sqlite3` commits individual pages, the workspace layout and incoming sync progress transactionally. On first open, version 2 imports the latest version 1 snapshot and preserves the original snapshots. Older binaries reject the upgraded profile. Close the app and copy the profile before upgrading. Use a separate profile for rollback tests.
- **History** in the page toolbar previews up to 50 local recovery points per page. Typing within a minute is grouped while edits still save immediately. Restore changes the title, body and properties, keeps the current folder and can be undone. The restored page syncs as an ordinary edit. The local history list stays on this device.
- `files/` holds imported originals by page ID. SQLite contains each file's metadata and any edited Markdown.
- `plugins/` holds local JSON manifests. On profile creation Nodeira copies the [Journal manifest](../../packages/plugin-spec/bundled/journal.json) here. Use **Install plugin…** in the inspector, or place a JSON file in this directory and select **Reload plugins**. Installed manifests and per-vault switches sync to paired Android and Rust clients. The [plugin guide](plugins/README.md) describes the interface and how to publish changes.

The pilot runs independently of Electron, pnpm, the web app and the API. Tested on Linux with Rust 1.101.0. The Rust tests run without a display.

Use `Document::open` for untrusted JSON. Only `Document::Editable(page)` can initialize the editor. See the [shared fixtures and test commands](../../packages/document-spec/README.md). Use `Page::default()` for a new offline page.

## Editing semantics

- Use `Editor::select` for navigation. Supply the final selection to `Editor::apply` with a sequence of commands. A failed edit or invalid selection leaves content, selection and history unchanged.
- Text ranges are half-open grapheme offsets within a single leaf. Use `TextPosition` to convert character or byte indices. An index inside a grapheme is rejected. A selection can span blocks. The UI maps newline-separated text changes to a single ordered `ReplaceSpan` command across editable siblings.
- Split supplies a fresh right-hand ID. Join consumes the following compatible sibling. Move indices refer to the destination after removal. A missing parent ID means the page root. Duplicate a subtree with `duplicate` before inserting it on the same page.
- Replacement inherits the first selected run's formatting. At an insertion point typing follows the preceding marks and only continues a link between matching linked runs. Toggling code replaces bold and italic. Toggling either of those replaces inline code.
- Undo and redo restore complete page and selection snapshots for up to 50 gestures. This favors simple rollback during prototyping. Benchmark memory and typing latency on large documents before shipping. Undo history is in memory only.

## Page history

Open **Page history** to preview this device’s last 50 recovery points. On paired profiles select **Synced versions** to see up to 50 saved versions from all devices in UTC. Select a version to download its document. Resolve conflicts and finish syncing the current note before restoring a shared version. Restore replaces the title, properties and blocks, preserves the current folder and records an undoable edit. The edit syncs like any other change. Restoring a page does not replace original attachment bytes.

## Trash

Right-click a page, attachment or folder in the tree and choose the Trash action. The Trash icon in the left rail lists items that can be restored. Moving a folder hides its subtree without rewriting child notes. Restore the folder first to see its contents. Individual items previously trashed stay in Trash. Deletion preserves the original bytes, folder placement and page identity. There is no automatic purge. Upgrade both clients before using Trash.
