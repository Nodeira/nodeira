# ADR 0007 · Vault explorer, document tabs and plugin inspector

**Status** · Accepted. This records the selected desktop layout and extension boundaries. Delivery is incremental.

## Decision

Use **Explorer and inspector** as the desktop shell, with **inline plugin blocks** in the document. The user chose one active vault per window, a familiar folder hierarchy and plugins that can contribute views across the application. Start in dark mode with muted neutral surfaces, a teal selection and Craft controls. Keep the writing surface open.

| Region | Purpose |
| --- | --- |
| Top bar | Nodeira identity, explorer toggle, search scoped to this vault, inspector toggle |
| Activity rail | Switch navigation tools and access registered plugin activities. Keep the vault picker in the explorer. |
| Left explorer | Vault switcher, pinned pages, nested folders and files, creation actions. Resizable and collapsible. |
| Center | Tabs, folder breadcrumbs, document actions and a readable writing column. Support file viewers and plugin views as additional tab types. |
| Right inspector | Collapsible contextual sections contributed by the host and plugins. Open on wide screens for discovery, yield space to writing on narrow screens. |
| Footer | Accurate local or sync state, vault and document information. Never imply a local draft has synced. |

Avoid permanent vault tabs, a second vertical vault rail or a dock below the editor. These consume writing space and duplicate the switcher. Inline content stays with the page. The inspector can be closed without affecting its content.

## Vaults, folders and file types

Keep a separate workspace per vault, including active tab, open tabs, folder expansion, navigation, selection and scroll positions. Switching restores the previous workspace. Search and plugin data stay within the active vault. Never merge results across vaults implicitly. Future local, synced and shared vaults use the same shell. Apply authorization on the server to each linked resource.

Use stable IDs for folders and files. Resolve breadcrumbs from parent relationships. A folder and its optional overview page are distinct. Pinning and tabs reference the original entry. Closing a tab does not delete the page. A new note needs no title or filing decision.

| Entry | Target behavior |
| --- | --- |
| Nodeira page | Block editor with undoable commands |
| Markdown | Source editing and preview, explicit conversion to a native page |
| PDF or image | Native preview tab with access to the original |
| Source code | Lower priority text preview with language-aware highlighting |
| Other files | Download or save the original attachment. No implicit execution. |

## Extensions

Start with a trusted, compiled-in registry. Contributions declare stable IDs and supported surface and block versions. A plugin can expose an activity, inspector section and an insertable document block together. Reuse the same data projection in each surface. Follow [ADR 0004](0004-dynamic-blocks.md) for transient data and [ADR 0001](0001-block-documents.md) for unknown blocks. Read-only rendering must never create document history. User mutations go through the document engine.

Plan for commands, menus, sidebar views, tab content, file handlers, settings and folder views. Keep layout, permissions, theme and lifecycle under host control. Install plugins at application scope and enable them per vault. Preserve unknown plugin content and show a labeled fallback when disabled. Declarative contributions are the preferred portable interface. Executable third-party plugins require a separate capability and isolation decision. Existing web React plugins do not run directly in the native app.

## Verification and delivery

1. Exercise the shell using separate in-memory vaults, real nested entries and per-vault tabs. Switch vaults and check that search, editing, pins and navigation stay isolated.
2. Demonstrate live task data in both the inspector and an inline block. Toggle a task, undo, hide the inspector and disable the plugin. Check that the source and unsupported content survive.
3. Add durable workspace state with [local storage](0003-local-storage.md). Restore against valid IDs only. Test renames, moves, missing files and revoked access.
4. Add real file handlers, then broader plugin surfaces. Validate export of original bytes and safe fallback without claiming unsupported previews.
