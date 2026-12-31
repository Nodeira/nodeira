# Page plugins v1 and v2

A plugin author distributes one JSON file. Start with [Journal](bundled/journal.json) for a daily calendar or [Reading log](examples/reading.json) for a new page each time. Install the file from the desktop inspector or the browser’s **Plugins** menu. The [author guide](../../apps/desktop-rs/plugins/README.md) describes the controls. [ADR 0009](../../docs/adr/0009-declarative-page-plugins.md) records the design.

## Checkboxes and reports in v2

Start with [Habit Tracker](bundled/habits.json). Set `apiVersion` to 2. V1 text and choice fields keep their syntax. A checkbox declares `"type": "checkbox"` and has no options. The host stores JSON booleans in `kindMeta`. An absent key on an existing entry renders unchecked. Keep keys stable when renaming habits.

Daily plugins can include up to four ordered, read-only views. For example, a plugin with a checkbox named `walk` and a text field named `route` can use:

```json
"views": [
  { "type": "chart", "title": "Walks", "days": 14, "fields": ["walk"] },
  { "type": "table", "title": "Routes", "days": 5, "fields": ["route", "walk"] }
]
```

Each view supplies a title, a window of 1–31 calendar days and distinct declared field keys in display order. The window ends on the open entry’s local date. A chart displays one horizontal bar per checkbox, counting true values over the whole window. A table shows one row per date, newest first, with any mix of checkbox, text and choice columns. A missing entry appears as a dash. Reading a view never creates an entry. Edit a previous day through its calendar.

Reports use only this plugin’s native pages in this vault. They recompute from the local replica and upload no extra records. Duplicate historical dates count once. The open page supplies its own row. An offline device can show an unlogged day until the next pull.

## Per-vault checkbox settings

V2 plugins whose declared fields are all checkboxes get a settings editor on all three clients. The host derives the active form from the manifest and a separate vault property. This example renames a built-in field and adds a custom field.

```json
{
  "pluginSettings": {
    "nodeira-habits": {
      "checkboxes": {
        "walk": { "label": "Hike", "position": 0, "removed": false },
        "custom_3c3606be-cde0-442f-ac0e-9d79789d7434": { "label": "Meditate", "position": 4, "removed": false }
      }
    }
  }
}
```

Defaults retain manifest order and report membership. Added keys use `custom_` followed by a fresh UUID. They follow the defaults in position and key order and appear in every report. Setting `removed` hides a field from all dates without deleting its key or changing past pages. Restore reverses this. With all fields hidden, reports disappear and settings remain accessible. The editor accepts up to 12 active names, each unique ignoring case and limited to 80 UTF-8 bytes.

Settings sync as part of the vault record. Clients replay pending edits by checkbox key over incoming settings, so different keys can merge. When two devices edit the same key, each client replays its pending item over the received version. The last accepted write wins. An unrelated conflict with the vault name or folder layout may still require review. Use updated clients for all vault writes. The API rejects a vault write that drops an existing checkbox, field or mood override, omits a previously stored label, position or removal flag, or changes a custom field’s type. A rejected batch leaves the previous revision intact.

## Journal settings

The bundled v1 Journal also supports host settings. Inside `pluginSettings["nodeira-journal"]`, the `moods` and `fields` objects follow the per-key merge and ordering rules above. Neither changes the published manifest.

- Mood keys for existing options are the original lowercase values, such as `good`. A new mood gets a `custom_` UUID key. Store that key in `kindMeta.mood`. A renamed label is a display override. A removed option stays readable on earlier pages and cannot be selected again until restored.
- Additional fields have a `custom_` UUID key, a label, a position, a removed flag and a fixed `type` of `text`, `checkbox` or `choice`. A choice field also stores its list of labels in `options`. Names and labels are unique within their group ignoring case, up to 80 UTF-8 bytes each. The editor accepts 1–32 moods, at most 12 total fields and 1–32 options per choice.
- Daily values use the custom key in `kindMeta` and the normal text, boolean or lowercase choice encoding. Changing a choice label keeps its old value readable as removed. A field rename retains all values. Hiding a field never rewrites a page. Reusing a removed label creates a separate key, so restore the original to recover its history.

## Review after concurrent edits

Two devices can each make valid changes that together exceed a limit or repeat a label. Keep every override on the wire. All three hosts render eligible items in manifest order followed by custom items sorted by position and key. Skip removed items and later duplicates after trimming and lowercasing names. Reserve the built-in Journal fields first. Stop at 12 fields or checkboxes and 32 moods. Only visible checkbox keys enter reports. When no moods remain, keep the existing value readable and require the owner to restore or add a mood before selecting one.

Show a review notice and keep all rows in settings, including the overflow. The owner can rename duplicates, remove extra items or restore a mood. Save only a valid list. No automatic removal flag is written and no daily page is rewritten. A draft based on an older list must be reopened when the underlying choices change.

## Validation

Use [the JSON Schema](page-plugin.schema.json) for editor assistance. Run `python packages/plugin-spec/check.py` with jsonschema installed. The Rust, Kotlin and browser hosts also check that the manifest fits 65,536 bytes, field keys are unique, labels use at most 80 UTF-8 bytes and templates contain at most 10,000 paragraphs. Unknown attributes invalidate a definition. No executable hooks are available.

## Wire format

The existing vault record carries `pagePlugins`, an object keyed by stable ID with a complete manifest at each key, and `disabledPlugins`, an array of IDs. Clients check that the key matches the declared ID. Missing catalogs identify legacy vaults. Preserve unrecognized entries on unrelated writes. Desktop-only trusted tools keep local settings.

Pages store `properties.pluginId`, `properties.kind` and an object at `properties.kindMeta`. The kind equals the plugin ID except for the historical Journal kind `journal`. A text value is a string. Choices store the lowercase label. An empty string clears a field. Keep option labels stable. For a daily page, `kindMeta.date` is a local ISO calendar date.

Look up an existing page by vault, plugin and date before deriving IDs. New daily pages use UUID v5 with the vault UUID as namespace and UTF-8 name `{pluginId}/{YYYY-MM-DD}`. Paragraphs use the page UUID and names `body`, `body/1`, `body/2` and so on. A new root folder uses the vault UUID and `{pluginId}/folder`. Reuse existing folders by ID or root name. Note schedules use a fresh page UUID and omit the date.

### Journal stats

In the browser choose **Journal → Journal stats**. On desktop select **Journal stats** above the sidebar calendar. On Android open the Journal calendar and select **Stats**. Choose a month and field. Select a bar to highlight matching dates, then select it again to clear the filter. Open a recorded date to read or edit its entry.

The calendar and frequency bars use the active vault's local daily pages, including offline changes. Each recorded date contributes once. Missing values and blank text are excluded. Only explicit checkbox values count toward Yes or No. Text groups are case-sensitive after trimming whitespace. Previously selected moods use the latest label for their stored key. Removed options remain visible in history.

Charts are calculated on each device. No extra sync records or manifest changes are required.
