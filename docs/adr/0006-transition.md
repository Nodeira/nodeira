# ADR 0006 · Coexistence, migration and rollback

**Status** · Proposed.

## Context and decision

Current notes store Yjs bytes in [PostgreSQL](../../apps/api/prisma/schema.prisma). The [Markdown converter](../../apps/api/src/notes/markdown-converter.service.ts) covers a subset of rich content. The [document bridge](../../apps/api/src/sync/document-bridge.service.ts) edits live documents. A database-only rewrite can be overwritten by a connected client. Keep exactly one writable representation per logical page. New pilot pages live separately until the migration is rehearsed.

## Transition sequence

1. **Local pilot.** Use a separate desktop profile. Import copies of selected Markdown files. Leave the old Electron cache, local browser state, Android drafts and production database untouched.
2. **Remote pilot.** Create a test vault with [v2 pages](0005-postgres-sync.md). Keep them out of legacy note listings, Yjs rooms, Markdown writes and background jobs. Keep legacy notes fully functional. Use explicit read-only previews in the new desktop client with an action to open the legacy editor.
3. **Conversion tool.** Use the existing TypeScript Yjs and editor schema libraries on a restored copy to decode the actual document tree. Inventory extensions and fixture examples before writing transforms. Avoid a Markdown intermediate. Emit versioned JSON, stable ID mappings, source revision fingerprints, warnings and a per-page result. Repeating a run against the same input must produce identical mappings without duplicate pages.
4. **Client readiness.** Build a React reader with the shared fixtures, then editable supported blocks. On Android start with Compose Inbox previews, body search, native text and checklist capture, share target and offline queue. Provide rich-page fallbacks that preserve unknown data. Add CLI JSON export and an explicit Markdown projection. Reject lossy whole-page writes. Exercise each supported edit across clients before enabling it.
5. **Opt-in cutover.** First rehearse with disposable data. Sync participating devices and resolve outstanding drafts. Pause legacy writes for the selected scope, disconnect editors after flushing, drain pending saves and take a consistent database and uploads backup. Protect every legacy mutation path, including background writes and reconnects. Recheck fingerprints, convert, verify and switch routing only after the entire batch passes. Keep unsupported or real-time shared pages on the original editor.
6. **Retirement.** Publish separate native pilot packages. Compare shortcuts, tray, notification delivery, updates, keybindings, offline recovery and accessibility against Electron on each supported OS. Keep the old client available for unconverted pages. Decide retirement per feature after a tested recovery window and explicit review of remaining gaps.

## Mapping and verification

| Source | Treatment and evidence |
| --- | --- |
| Note ID, vault, folder, position, role, quick flag, pin, tags, icon, kind and kind metadata | Preserve identity and placement, including unknown metadata. Compare counts and access by vault. Quick remains an Inbox presentation hint. |
| Text, marks, headings, lists and code | Compare normalized visible text and structure, plus visual spot checks for representative pages. |
| Images, files, internal links, backlinks and reminders | Map IDs in two passes, verify accessible file bytes and link targets, rebuild derived backlinks and prevent duplicate reminder delivery. |
| Tables, custom nodes, plugins and unsupported formatting | Retain original bytes and report unsupported nodes. Require a tested mapping before switching an affected page. |
| Trash and canvases | Keep deletion state. Leave canvases on their current storage path and verify links to migrated notes resolve. |

## Failure and rollback

- Before switching, abort on missing attachments, mismatched counts, stale source fingerprints, access changes or unaccounted content. Discard only staging output. Reopen the legacy path after checking the source.
- After switching, freeze affected v2 writes and export all new revisions and pending device work. If unchanged, restore routing to the verified old snapshot. If changed, keep v2 data readable and reconcile into a tested restore or forward fix before reopening either writer. New widget state may have no legacy equivalent.
- Test a stale offline legacy client reconnecting after cutover. Reject the old write with a recovery path for the device's unsent edits. Never let an old flush replace the migrated body.

A one-shot replacement or indefinite dual writing would simplify the initial UI but risk divergent histories. The staged approach costs temporary client overlap. Record results from a restore to a clean database, a failed batch, a post-cutover edit and rollback before migrating live data.
