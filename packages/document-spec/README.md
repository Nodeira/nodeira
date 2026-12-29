# Nodeira document contract v1

[Page schema](page.schema.json) · [Design decision](../../docs/adr/0001-block-documents.md) · [Rust implementation](../../apps/desktop-rs/crates/document/src/lib.rs)

Use the schema for the JSON shape and the semantic checks below for the complete contract. See the [checklist](fixtures/valid/checklist.json), [nested page](fixtures/valid/project.json) and [unknown widget](fixtures/valid/widget.json). The body is independent of vault placement, permissions and sync revisions.

## Compatibility rules

- Use lowercase hyphenated UUIDs. Generate IDs offline. Identify a block by page ID plus block ID. Keep block IDs unique across all descendants, even inside opaque blocks. Array order is reading order.
- Bound UTF-8 input to 4 MiB, 10,000 blocks total and 32 block levels, counting the roots as level one. Use plain integer literals for versions and heading levels. The Rust decoder also enforces its JSON parser's nesting limit.
- Keep at least one root block. An empty title uses the first nonblank visible text run or “Untitled” for display. A new page has an empty paragraph. A callout contains child blocks and no inline content. Other recognized v1 kinds are leaves. Empty text content is valid.
- Text runs support no marks, bold, italic, bold then italic, or code alone. Optional `link` is an absolute HTTP(S) URI with lowercase scheme. Require an ASCII URI with escaped special characters and a valid host. Literal code blocks contain only unmarked text without links.
- Reserve `pageRef` with `pageId`, and `blockRef` with `pageId` and `blockId`. References may point outside the loaded document. A paste assigns new IDs and redirects references within the copied subtree. Unresolved targets remain representable.
- Native page-level links use an optional `properties.pageLinks` object mapping target page UUIDs to `true`. Unlink by removing the key. Merge independent target keys individually, treating a missing map as empty. Resolve only within the source vault. Derive backlinks from this map and existing inline `pageRef` and `blockRef` runs. Leave unsupported values untouched.
- Preserve additional fields on the page, blocks and retained runs. Unknown marks, references and other unsupported inline types make their leaf read-only. Unrecognized kinds or block versions keep their common envelope and protect the subtree. Users can still move or remove a whole opaque block. Validate nested block envelopes throughout the tree.
- Future page versions open for byte-preserving export only. V1 is the first schema, so there are no previous migrations. Never treat legacy Yjs bytes as v1 JSON. Add fixtures for each future migration and verify repeat loading is idempotent.

## Verification

Run from the repository root with Python and uv, then Cargo.

```sh
uv run --no-project --with 'jsonschema[format-nongpl]==4.25.1' python packages/document-spec/check.py
cd apps/desktop-rs
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
```

| Fixture directory | Draft 2020-12 | Engine                                           |
| ----------------- | ------------- | ------------------------------------------------ |
| valid             | Accept        | Editable page, potentially with protected blocks |
| invalid           | Reject        | Reject                                           |
| semantic-invalid  | Accept        | Reject on tree invariants                        |
| future            | Reject as v1  | Export original bytes without editing            |

Every client should run these cases before writing pages. Keep unknown data intact when changing a sibling. JSON object order and whitespace are insignificant for supported versions.
