# ADR 0003 · Durable local capture and Markdown interoperability

**Status** · Proposed. The desktop pilot implements an initial local profile.

The pilot uses a single-writer SQLite database with WAL and full synchronous commits. Version 3 adds a rebuildable FTS5 search index. Version 2 stores a separate row per page and an ordered layout. Opening version 1 imports the latest valid workspace in one transaction and preserves the snapshot table. An unreadable latest snapshot aborts the upgrade. The history browser restores earlier versions as undoable edits. Managed imports live under stable page IDs in the same profile. Managed Markdown edits affect a copy until explicit export. Direct editing instead checkpoints one local draft outside SQLite and sync. Saving checks the original for external changes. An explicit import converts the current buffer into an independent native page. A [portable snapshot](../../apps/desktop-rs/README.md#portable-vaults) preserves IDs, attachment originals and plugin settings. Restore requires an offline profile and commits its offline status with the workspace. Readable Markdown export of rich pages remains open.

## Context and decision

Desktop capture must work on a train, during server maintenance and before an account exists. Use SQLite via rusqlite with FTS5 in a dedicated application data directory. PostgreSQL remains the server database. Separate a local-only profile from each server/account profile. Require an explicit copy or migration when moving personal drafts into a shared vault.

## Write and recovery path

1. Open one writer per profile, enable foreign keys, use WAL with full durability, and apply numbered migrations after a verified SQLite backup. Refuse writes from older binaries to a newer store. Keep a recovery export available.
2. Store `pages(id, vault_id, folder_id, document_json, local_seq, server_revision, deleted_at)`, local snapshots keyed by page and sequence, and a rebuildable FTS5 index for title, text and tags. Local pages may have no remote vault. Keep a separate draft record for interrupted captures. Preview and index only supported text, excluding widget responses and hidden configuration.
3. Assign monotonic local save numbers. Coalesce typing for a short interval, initially 250 ms. Flush on explicit save, focus loss and shutdown. Commit page, snapshot, search changes, draft cleanup and any pending sync record in one transaction. Ignore obsolete acknowledgements. Distinguish unsaved, saved locally, pending sync, synced and conflict states.
4. Surface disk-full, lock and migration failures. Keep unsaved text in the editor and offer a separate export. Never close a failed explicit capture as saved. On startup offer draft recovery. Restore a prior snapshot as a new revision. Keep the most recent 50 local checkpoints per page initially, exempting unresolved conflicts and sync bases.
5. When [sync](0005-postgres-sync.md) arrives, add the outbox and cursor tables by migration. Stage an upload only for linked pages. Use an OS credential store for session material. Make profile removal explicit about unsent edits.

## Three distinct file operations

| Action | Behavior |
| --- | --- |
| Open Markdown file | Edit the original as plain source with optional preview. Preserve encoding and line endings where supported. Leave unsupported encodings read-only. Track the last read fingerprint and check it again before replacing a file. |
| Import as Nodeira page | Create new IDs and convert supported headings, paragraphs, lists, tasks, links, emphasis and fenced code. Preserve unsupported source in a literal block and show an import report. Keep the source untouched. |
| Export page | Offer lossless versioned JSON plus referenced attachment files and a manifest, or readable Markdown with explicit fallbacks for unsupported formatting, columns, widgets and references. Verify a JSON backup by restoring into a clean profile. |

For ordinary files, use a sibling temporary file and platform-appropriate atomic replacement. If another editor changed the file, offer reload, compare or save a copy. Never auto-upload opened directories. Keep paths outside the page identity model. Avoid continuous bidirectional conversion, which would lose unsupported content and complicate ownership.

## Alternatives, consequences and tests

A directory alone is convenient for external editors but makes structured edits and search updates difficult to commit atomically. SQLite adds backup and migration responsibilities. Test rollback on simulated disk failure, interrupted upgrade, kill after save, stale worker completion, index rebuild, account switch, duplicate import and external file replacement. Include empty Markdown, CRLF, Unicode and unknown blocks. Search should find an untitled note by its body after a cold restart.
