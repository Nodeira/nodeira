# Nodeira architecture decisions and implementation plan

The first release to try in daily use is a **local Rust desktop app**. Press a shortcut, type an untitled thought, dismiss the window, then find it by a word in the body after restarting offline. Turn that same note into a formatted project page without changing its identity. Prove this loop before migrating any existing notes.

These ADRs describe decisions and planned work. The current Electron, NestJS, web and Android apps continue to ship during development. Use this folder for new architecture decisions. Earlier OpenSpec records remain historical references. Give each new ADR the next number, record context, decision, alternatives, consequences and verification, and link any decision it supersedes. Mark a proposal accepted once its tradeoffs are agreed. Track delivery separately below.

| Record | Direction | Status |
| --- | --- | --- |
| [0001 · Document model](0001-block-documents.md) | Versioned, extensible block tree with Markdown interchange | V1 implemented for the desktop pilot |
| [0002 · Native desktop](0002-rust-desktop.md) | Rust, Craft and egui with a continuous editing prototype | Craft desktop and continuous plain-text editing implemented |
| [0003 · Local storage](0003-local-storage.md) | SQLite, offline capture, search and ordinary Markdown files | SQLite, search, capture and direct Markdown editing implemented |
| [0004 · Formatting and widgets](0004-dynamic-blocks.md) | Nested layout and a live task summary | Proposed |
| [0005 · API and sync](0005-postgres-sync.md) | PostgreSQL, Go service, conditional writes and history | Per-page Go and PostgreSQL pilot with private HTTPS, multi-user API proposed |
| [0006 · Migration](0006-transition.md) | Pilot separately, preserve legacy data and switch clients gradually | Manual owner transfer for this rollout |
| [0007 · Desktop workspace](0007-desktop-workspace.md) | Vault explorer, document tabs, plugin inspector and inline blocks | Accepted |
| [0008 · Android notes](0008-android-notes.md) | Compose editor, offline drafts and desktop-compatible page sync | Pilot implemented |
| [0009 · Shared page plugins](0009-declarative-page-plugins.md) | Manifest contract, native rendering and vault distribution | Accepted |
| [0010 · Browser workspace](0010-browser-workspace.md) | Desktop feature parity on the Go service | In progress |
| [0011 · Account authentication](0011-account-authentication.md) | Go-owned accounts, OIDC, sessions and offline replicas | Accepted |
| [0012 · Reminders and ChatGPT](0012-reminders-and-chatgpt.md) | PostgreSQL scheduling, ntfy delivery and vault-scoped OAuth | Accepted |
| [0013 · Tasks and checklist promotion](0013-tasks.md) | Opt-in tasks, page sync and ntfy delivery | Accepted |

See the [personal production checklist](../production-readiness.md) for current release evidence and the manual legacy transfer decision.

## Delivery order

Each numbered row is intended as a reviewable change. Check it off when the evidence in the last column exists. Paths below are proposed additions relative to the repository root. Keep the existing release jobs independent until the pilot passes.

| Done | Change | Deliverable and acceptance evidence |
| --- | --- | --- |
| [x] | 01 · Contract | Added [document-spec](../../packages/document-spec/README.md) with draft 2020-12 JSON Schema, examples, rejection fixtures and compatibility notes from ADR 0001. Validate the same corpus in CI. |
| [x] | 02 · Rust model | Added a [Cargo workspace](../../apps/desktop-rs/README.md) and a UI-independent `document` crate. Implement validation, commands, undo and fixture tests. Demonstrate unknown data survives edits. |
| [x] | 03 · Craft shell | The [native desktop](../../apps/desktop-rs/README.md) loads the shared checklist, edits a paragraph and runs on pinned Git dependencies. Verified on Linux. |
| [x] | 03a · Workspace pilot | Implemented [ADR 0007](0007-desktop-workspace.md) with per-vault tabs, an explorer, built-in widgets, file viewers and [declarative page plugins](../../apps/desktop-rs/plugins/README.md). |
| [ ] | 04 · Editing prototype | Tested cross-block plain-text selection, split, join, paste and undo on Linux. IME, rich clipboard and large-page checks remain in ADR 0002. |
| [ ] | 05 · Local persistence | SQLite now commits individual pages and layout atomically. Desktop previews and restores local checkpoints. Profile upgrade, rollback and restart tests pass locally. SQLite FTS5 indexes page bodies. Operational backup verification remains. |
| [ ] | 06 · Daily capture | Inbox, desktop capture, phone share and widget entry points, pins and body search are implemented. Run the offline capture exercise below. This is the first daily-use build. |
| [x] | 07 · Markdown | Managed copies, direct file editing and native page conversion. [Linux drill](../../apps/desktop-rs/test-markdown.sh) covers external changes, crash recovery and editing the imported page. |
| [ ] | 08 · Rich pages | Desktop has inline formatting shortcuts, a slash menu and top-level keyboard and pointer moves with undo. Verify narrow layouts and add nested callouts and columns. |
| [ ] | 09 · Live block | The desktop slash menu can insert the local task summary from ADR 0004. Verify reactive updates and a stable document revision during refresh. |
| [x] | 10 · PostgreSQL API | The Go v3 service has isolated storage, a version ledger, revisions, private HTTPS and a two-replica integration test. Per-device enrollment and revocation are implemented. The [OpenAPI contract](../../apps/api-go/openapi.yaml) includes bootstrap and vault examples. |
| [x] | 11 · Two-device sync | Two Rust replicas exercised outbox replay, multi-batch download, recovery, stale edits and conflicts against PostgreSQL. The Android transport restored a desktop revision. |
| Deferred | 12 · Conversion rehearsal | Owner-managed transfer for this release. Automated legacy conversion is outside scope. |
| [ ] | 13 · Client pilots | Deliver compatible web and Android readers, then capture and editing. Verify CLI behavior and old-client isolation. Enable opt-in migration only for covered workflows. |
| [ ] | 14 · Release decision | Package native builds separately, compare feature coverage, test upgrade and rollback, then decide when to retire individual legacy components. |

### Current rollout

Use the [native client matrix and upgrade guide](../native-release.md) with the [release checklist](../production-readiness.md). The personal rollout covers Linux, Android and the browser. Existing public downloads stay separate.

### Pilot exercises

- **Capture.** With networking disabled and another app focused, capture ten untitled notes. Cancel an empty draft. Reopen Nodeira and retrieve every saved note by body text. Record shortcut-to-first-keystroke latency, missed keystrokes and any focus failures on the daily machine.
- **Write.** Bring in a copy of a real project Markdown file, edit a list, add a callout and live summary to the imported page, then export both JSON and Markdown. Review every reported difference and verify the source file stayed intact.
- **Recover.** Stop the process immediately after a saved indication, restore from backup into another profile and compare canonical JSON. After sync exists, repeat with concurrent edits and a deletion on the other device.
- **Decide.** Use the local pilot for a week alongside existing tools. Record when Keep or a raw editor was faster and why. Prioritize those gaps before adding new widget types or retiring Electron.
