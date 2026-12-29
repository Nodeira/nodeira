# ADR 0001 · Versioned block documents

**Status** · The [v1 contract](../../packages/document-spec/README.md) and [Rust engine](../../apps/desktop-rs/README.md) are implemented for the pilot. Limits remain provisional pending benchmarks.

## Context and decision

A quick thought should be able to grow into a formatted page with live content. An ordinary Markdown file should still be usable in an external editor. Use a versioned JSON tree for Nodeira pages, with explicit [Markdown boundaries](0003-local-storage.md). Keep the schema independent of egui, ProseMirror, SQL and any sync engine.

The following is a proposed complete document body. Identity, title and page properties travel with the body. Vault placement, folder, permissions, deletion, server revision and sync cursor belong to the storage envelope. An empty title is valid. Derive display text from the first nonempty text run without rewriting the title.

```json
{
  "schemaVersion": 1,
  "id": "01940000-0000-7000-8000-000000000001",
  "title": "",
  "properties": { "tags": ["home"], "pinned": false },
  "blocks": [
    {
      "id": "01940000-0000-7000-8000-000000000002",
      "kind": "core.check",
      "version": 1,
      "props": { "checked": false },
      "content": [{ "type": "text", "text": "Buy milk", "marks": ["bold"] }],
      "children": []
    }
  ]
}
```

## Contract

- Generate UUIDs on the creating client, including offline. Use a page ID plus block ID for references. Require unique block IDs within the page. Preserve IDs on reordering. Assign fresh IDs on duplicate or paste and remap internal references within the copy.
- Array order defines reading order. Text leaves have no children. A container owns its children. Require at least one block in an editable page, inserting an empty paragraph when the final block is deleted. Reject moves into descendants and invalid container combinations.
- Start with paragraph, heading (levels 1–6), bullet, check and code leaves. A text run holds Unicode text and optional marks. Support bold, italic, inline code and a link with a URL. Define legal mark combinations and deterministic ordering in the schema examples. Validate code as literal text. Reserve page and block references as distinct inline objects.
- Add callout, columns, column and task summary using [ADR 0004](0004-dynamic-blocks.md). Namespace extension kinds. Validate the common envelope first, then the recognized kind and version. Bound input before recursive processing. Start with 4 MiB serialized JSON, 10,000 total blocks and 32 block levels, then benchmark before freezing limits. Store attachments separately.
- Preserve unknown JSON fields semantically at every level, including marks and properties. Render an unsupported block version as an opaque placeholder with a fallback label. Prevent editing its subtree. Make a text leaf with an unsupported inline representation read-only. Allow editing unrelated siblings. For newer page schema versions allow reading the original and exporting it, with no writeback.
- Implement pure, sequential migrations on a copy. Validate the result, retain the original until commit, and test running the migration dispatcher twice. No migration on read should silently persist changes.

## Editing contract

Implement a pure Rust command layer over the document. Group a gesture into a transaction with selection before and after. Return either a valid updated page and inverse edits or the unchanged page and an error. Start with insert, replace range, split, join, move, set property, toggle mark and delete. Splitting retains the left ID. Joining retains the first ID. Undo restores original IDs, references and selection. A page revision is a persistence concept, separate from undo history.

Use block ID and a grapheme boundary for editor anchors with explicit adapters to egui character indices and Rust byte ranges. Keep selection out of persisted JSON. Do not send cursor offsets across clients in the first sync protocol.

## Alternatives and consequences

Custom Markdown directives require a parser shared across clients and complicate layout editing. Persisting a UI library's private tree couples all clients to its evolution. Per-block SQL storage and CRDTs remain options if measured contention, document size or live coediting warrants them. Whole-page snapshots simplify recovery but make concurrent edits to separate blocks a page-level conflict initially.

## Verification

Create valid and invalid fixtures with expected outcomes for Rust, the API, web and Android. Cover empty titles, duplicate IDs, deep trees, unknown marks, future versions, emoji, combining characters, RTL text and broken links. Compare JSON values after parse, unrelated edits, undo and serialization. Property-test command sequences against the structural invariants. Reject invalid input before touching the last good snapshot.
