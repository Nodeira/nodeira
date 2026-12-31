# ADR 0004 · Formatting, layouts and live widgets

**Status** · Proposed.

## Context and decision

Prove that a captured thought can become a dynamic page without a document conversion. Build three extensions to the [same block model](0001-block-documents.md) after ordinary editing works. Start with trusted built-in renderers. Keep user content, widget settings and disposable display data separate.

| Kind | Stored input | Behavior |
| --- | --- | --- |
| `core.callout` | Tone token, optional icon, child blocks | Render themed content with accessible contrast. Preserve nested formatting when unwrapped. |
| `core.columns` | Two to four `core.column` children with positive relative widths | Resize via commands. Stack in reading order on narrow screens without changing saved widths. Prevent cyclic moves. |
| `core.task-summary` | Scope limited to current page initially, completion filter and display limit | Read checklist leaves by ID, show counts and jump to the source. Never include other widget output in the query. |

Provide slash insertion, keyboard move actions, drag handles, undo and plain-text fallbacks. Validate allowed children in the command layer. Use theme tokens and named styles before considering arbitrary styling.

## First live page

Create a two-column project page with a callout and checklist on the left and the summary on the right. Feed the summary a read-only projection of committed editor state plus current edits. Recompute on relevant changes. A toggle dispatches the same command as clicking the source checkbox. Undo changes both displays. The summary alone never creates an undo entry, save, revision or network request.

## Extension boundary

Register renderers by kind and supported version. Preserve unsupported blocks on older clients and present a labeled fallback. Store configuration in props and durable user edits in document data. Keep transient loading, errors and provider responses outside the document. A future remote integration should reference an authorized connection by ID, scope cached results by account and vault, and show a stale timestamp when offline. Keep credentials out of documents, exports and logs.

After a second client needs the same integration, evaluate a small declarative view vocabulary for text, rows, badges and named actions. Validate size, depth and action capabilities. Defer arbitrary scripts, plugin execution and embedded web content to a separate decision. This limits early customization but avoids building three runtimes before the editing model works.

## Verification

Test width changes and keyboard reordering at desktop and phone widths. Compare serialized JSON before and after repeated widget refreshes. Delete a referenced task, undo and verify the correct ID returns. Open the page with the summary renderer disabled, edit a sibling, save and reopen with the renderer enabled. Confirm configuration survived and Markdown export explains the fallback.
