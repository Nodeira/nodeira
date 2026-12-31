# Native page plugins

[Journal](../../../packages/plugin-spec/bundled/journal.json) adapts the daily workflow from [nodeira-journal](https://github.com/Nodeira/nodeira-journal). The host provides the rail action, explorer, inspector switch and inline fields. The manifest describes a page workflow. It cannot run scripts, load a library, fetch data or access other pages directly. Existing React bundles require a port.

## Install and share

Choose **Install plugin…** in the desktop inspector and select [reading.json](../../../packages/plugin-spec/examples/reading.json). Use the star on desktop or **+ Reading log** in the Android library to create a page. Edit the author and status on one device and open the page from Books on the other.

The desktop publishes local definitions in each vault on initial catalog creation, install and explicit **Reload plugins**. Enable or disable a plugin in the inspector for the active vault. These switches sync independently by vault. Re-enabling restores the controls for existing data. Check local files before reloading because local definitions with matching IDs take precedence on explicit publication. A remote catalog stays in the profile database and never writes executable files. Use updated desktop clients together because earlier clients can discard catalog keys when writing metadata.

## Journal settings

Open **Journal settings** under Journal in the plugin inspector. In **Moods**, add, rename, remove or restore options. In **Fields**, add text, checkbox or choice inputs. Enter choice options separated by commas. Edit names inline and click **Save** to apply both tabs to this vault. **Cancel** discards the draft.

Mood and Listening to stay built in. There can be 1–32 active moods and 12 total active fields including those two. Renaming a mood or field keeps previous entries linked. Removing a mood leaves it readable on old entries. Restore a field to show its saved values again. To switch a field’s type, remove it and add a new one. Custom choice values use lowercase labels, so renaming a choice option creates a new choice and older values remain visible as removed.

## Habit Tracker

New profiles include [Habit Tracker](../../../packages/plugin-spec/bundled/habits.json). In a vault that predates v2, open the inspector and click **Add Habit Tracker** to add the definition to just that vault. Alternatively install the JSON file to publish across vaults. Open the star in the rail and select a date. Mark the completed habits. The chart and history below the controls update as you edit. Use the calendar to backfill a day. Choose **Manage habits** under Habit Tracker in the inspector. Edit names inline, choose **+ Add habit**, **Remove** or **Restore**, then **Save**. The active vault can have up to 12 active habits with unique names. Removing a habit hides its entire report column while retaining past check-ins. Restore that row to recover its history. Adding another habit with the same label starts a new history. Settings sync to other updated clients without changing the JSON file.

## Resolve synced settings

When the inspector shows a review notice, open **Manage habits** or **Journal settings**. Two offline edits can create duplicate names, exceed a limit or remove the last mood. Rename duplicates, remove extra rows or restore a mood, then save. All rows remain in settings while the form and reports show only the first eligible items. Hidden rows retain their history.

## Author a plugin

Use the [shared contract and schema](../../../packages/plugin-spec/README.md). The same file supplies native controls on both clients.

- Use a unique stable ID. IDs and field keys allow 1–64 ASCII letters, digits, underscores or hyphens. Built-in IDs and the field key `date` are reserved. Files are limited to 64 KiB. Unknown manifest properties fail validation.
- Choose an icon from `folder`, `home`, `flag`, `code`, `calendar`, `star`, `image`, `layers`, `list`, `pin`, `success` or `file`.
- Use `daily` for a calendar and a single entry per plugin, vault and local date. Use `note` for a new entry on every invocation. New entries use the named top-level folder. Each line of the optional template starts a paragraph.
- Supply up to 12 optional fields. For fields without an explicit type, an empty or omitted options list creates a single-line input. A choice field accepts up to 32 options and stores the lowercase choice. Labels and options are limited to 80 UTF-8 bytes.
- The page stores `pluginId`, `kind` and `kindMeta` in properties. Journal uses kind `journal` with an ISO date and optional `mood` and `listeningTo` fields. Keep IDs and keys stable across updates. Reload after editing or removing a manifest in the profile. Missing and disabled plugins leave the page body editable and retain its metadata.
