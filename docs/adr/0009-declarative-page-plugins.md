# ADR 0009 · Shared declarative page plugins

**Status** · Accepted. The first release covers the v1 page workflow on Rust desktop and Android.

## Context

[ADR 0007](0007-desktop-workspace.md) reserves space for plugin views. [ADR 0008](0008-android-notes.md) introduced a native editor with offline sync. Journal previously needed Kotlin changes whenever its fields or daily workflow changed. A plugin author should be able to distribute one definition and reuse native controls, accessibility, storage, and conflict handling on both platforms.

## Decision

Adopt a versioned JSON manifest and a native renderer per client. The [shared package](../../packages/plugin-spec/) owns the schema, bundled definitions and examples. The desktop uses Craft and egui. Android uses Compose. Plugins describe intent. The host chooses layout, touch targets, navigation, focus and persistence.

| Contribution | V1 behavior |
| --- | --- |
| Page and template | A plugin ID owns pages. Each template line becomes one paragraph. The folder is a root folder in the selected vault. |
| Text and choice fields | The host edits only the named keys in the page’s metadata. A phone may use chips where desktop uses a dropdown. |
| Daily schedule | Provide a calendar, dated entry list, open-today action and backfill. Reuse the entry for that plugin, vault and civil date, including renamed or moved entries. |
| Note schedule | Create a fresh page on each invocation. Reuse the vault’s existing library for browsing. |
| Placement | Desktop rail and inspector, Android library actions, and inline fields on both. Journal keeps its one-tap shortcut. |

[Journal](../../packages/plugin-spec/bundled/journal.json) is the first bundled plugin. [Reading log](../../packages/plugin-spec/examples/reading.json) exercises the same renderer without a calendar. Preserve the existing v1 syntax for installed plugins. Infer the field type from options and views from schedule. New field types, such as checkboxes, and views, such as tables or charts, require a compatible contract revision and support in each host. Authors can then use them without writing platform code.

## Distribution and data ownership

- The desktop owns installation and per-vault enablement in this release. Explicit install or reload publishes local definitions to vault metadata. A paired phone obtains the same catalog and switches through the existing private feed and caches them offline. An explicit empty catalog disables the legacy bundled fallback.
- Follow [ADR 0005](0005-postgres-sync.md). Definitions and enablement travel with a vault revision, independent of page edits. Vault conflicts use existing metadata resolution. A folder must sync before pages referencing it. No API endpoint or database migration is needed.
- Store the stable plugin ID and field values in the ordinary page. A missing, disabled, invalid or newer plugin leaves the body usable and keeps unfamiliar data intact. Never derive identity from a title. A conflicting daily page uses the ordinary page conflict flow.
- Upgrade publishing desktops together. Older writers can drop unfamiliar vault metadata. Existing desktop profiles keep their local files and previous Journal entries. A legacy Android client only understands its built-in Journal.

## Execution boundaries

Both hosts validate every manifest independently, including those received from the server. Reject unsupported versions, unknown properties and reserved IDs. A manifest cannot execute code, load libraries, initiate network requests, access the filesystem, or enumerate unrelated pages. Existing trusted desktop block renderers remain separate.

Prefer extending the shared vocabulary when a use case recurs. Bespoke interactive widgets can require native implementations on each supported platform. A future WebAssembly runtime for portable logic would need a separate decision covering permissions, isolation, resource budgets, distribution and compatibility. V1 provides no downloaded executable code.

## Acceptance

Install Reading log on desktop, create a templated page on Android, choose a status, and verify both fields and paragraph boundaries on desktop. Disable the plugin in one vault and check that pages and metadata survive there and remain interactive in another vault. Verify Journal uses the same IDs on both hosts and still opens older entries by date. Keep these checks in addition to validation and sync tests.

## V2 amendment · Daily reports

V2 adds checkbox fields with boolean values and two bounded daily views, a history table and a horizontal completion chart. [Habit Tracker](../../packages/plugin-spec/bundled/habits.json) is the reference plugin. Hosts project named fields from the same plugin’s pages in the active vault over the 1–31 days ending on the selected date. The host renders the open page’s unsynced edits immediately. Derived reports are read-only and require no server aggregation, executable expressions, cross-vault queries or replicated summary records. Existing v1 manifests remain valid. Older clients preserve unsupported pages through their fallback.

## V2 amendment · Vault settings

Store user preferences independently of the published manifest. The first editable setting is the checkbox list for v2 plugins made entirely of checkboxes. Both clients can manage it. Installation and plugin enablement remain desktop actions. A stable field key identifies each habit across renames, removals and restores. Derive fields and views locally from the manifest plus the active vault’s overrides. Keep historical page values intact and never rewrite entries when changing a setting. The [wire contract](../../packages/plugin-spec/README.md) defines the merge unit and report behavior.

## Journal settings amendment

Keep the original Journal manifest compatible with existing vaults. Both hosts apply per-vault mood and custom-field settings before rendering. Keep built-in mood keys stable, generate persistent keys for new moods and fields, and store entry values in ordinary page metadata. Merge independent settings by key. Custom fields reuse native text, checkbox and choice controls. A field’s type stays fixed to protect earlier values. See the [shared contract](../../packages/plugin-spec/README.md) for removal and restore behavior.
