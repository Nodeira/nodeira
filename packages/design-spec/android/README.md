# Nodeira on Android

**Mobile navigation and collections** · [Shared design language](../README.md) · [Compose client](../../../apps/mobile/notes/)

## Four primary destinations

The Android 0.11.0 debug build uses a persistent bottom bar for Notes, Quick Notes, Tasks and Reminders. Each destination keeps its search and filters. New and Capture sit in the header so they leave the list unobstructed. Tap the avatar for account settings and the vault name to switch vaults. The tab switcher appears once a page is open.

These are Pixel 6 emulator captures at 1080 × 2400 with a synthetic vault and a local HTTPS test service. The service supplies the sample note reminder. The screenshots do not verify delivery.

| Notes | Quick Notes |
| --- | --- |
| [![Notes and journal shortcut](screens/notes.png)](screens/notes.png) | [![Pinned and unpinned Quick Notes](screens/quick.png)](screens/quick.png) |

| Tasks | Reminders |
| --- | --- |
| [![Tasks grouped by due date](screens/tasks.png)](screens/tasks.png) | [![Note reminders and task reminders](screens/reminders.png)](screens/reminders.png) |

| Checklist | Task filters |
| --- | --- |
| [![Expanded Quick Note](screens/expanded.png)](screens/expanded.png) | [![Task filter sheet](screens/filters.png)](screens/filters.png) |

| Compact layout (360 dp) | Note editor (360 dp) |
| --- | --- |
| [![Compact header with tab count](screens/compactnotes.png)](screens/compactnotes.png) | [![Checklist flags in the editor](screens/editor.png)](screens/editor.png) |

## Editor and canvas

The editor and canvas captures below use a local sample vault on a Pixel 6 emulator. Sync status reflects local fixture state. The examples contain no production data.

| Rich note | Block commands |
| --- | --- |
| [![Formatted text, checklist and table](screens/note.png)](screens/note.png) | [![Searchable commands](screens/commands.png)](screens/commands.png) |

Tap the text-format icon or type a slash in an empty text block to browse commands. Select text for inline styles. Use **Select across blocks** in the action menu or the dashed selection icon on the bottom bar for a continuous text selection. Adjust the handles, then copy, cut, paste or format. **Back to note** returns to the block layout. Tables, code, canvases and other non-text elements bound the selection. Replacements that would discard a scheduled task or unknown block metadata are blocked.

| Dedicated canvas | Linked canvas |
| --- | --- |
| [![Dedicated canvas with cards and arrows](screens/canvas.png)](screens/canvas.png) | [![Linked canvas within a note](screens/reference.png)](screens/reference.png) |

Use **New → New canvas** for a standalone board. In a note, choose **Canvas** to insert an editable board or **Embed existing canvas** to display a read-only reference. Open the source from its title to edit the original.

- Drag the background to pan. Pinch or use the zoom controls. Tap the fit icon to return to the whole board. The minimap appears when zoomed in.
- Tap a card to edit, connect, open, select multiple cards or remove it. Drag its lower right corner to resize. Moving a group also moves the cards fully inside it.
- Use the cable icon to choose the start and end sides and a destination. Tap an arrow to disconnect it.
- Choose an image from the vault, pick a file, paste an image or drop one from another app. Replace or remove the staged file before saving. New uploads use the vault's Attachments folder. Removing a card leaves the attachment intact.

| Staged image | Selected connection |
| --- | --- |
| [![Image preview before saving](screens/preview.png)](screens/preview.png) | [![Disconnecting a selected arrow](screens/edge.png)](screens/edge.png) |

| Text selection | Full-screen multi-select |
| --- | --- |
| [![Range editing above the keyboard](screens/editing.png)](screens/editing.png) | [![Two cards selected](screens/multi.png)](screens/multi.png) |

[Full-screen canvas with zoom and fit controls](screens/fitfull.png)

## Vaults, organization and settings

Tap the vault name to switch vaults or open **Folders & files** and **Plugins**. The pencil changes a vault’s name or icon. The last selected vault is local to this account on this phone. Icon IDs, folder order, file positions, installed manifests and plugin settings travel through the shared sync feed.

Drag the handle at the left of a row to reorder siblings. The overflow menu offers single-step moves, top and bottom shortcuts and a folder picker. Tap a folder to organize its contents. Quick Notes stay in their own destination.

| Vault switcher | New vault | Folders and files |
| --- | --- | --- |
| ![Vault icons and note counts](screens/vaults.png) | ![Studio vault with headphones](screens/vault-new.png) | ![After dragging Travel and Weekend plans to the top](screens/ordered.png) |

| Vault plugins | Journal | Habit Tracker |
| --- | --- | --- |
| ![Plugin manager](screens/plugins.png) | ![Journal moods](screens/journal-settings.png) | ![Habit settings](screens/habits.png) |

Open **Account** from the avatar. Device session revocation and OAuth approval use the web sign-in. **Administration** appears for administrators. Only the owner can change roles or server policy. Personal exports and recovery copies are separate from the password-confirmed database download.

| Account | Notifications | Connected apps |
| --- | --- | --- |
| ![Account overview](screens/account.png) | ![ntfy preferences](screens/notifications.png) | ![MCP setup](screens/connected.png) |

| Devices and security | Data and backups | Administration | Backup confirmation |
| --- | --- | --- | --- |
| ![Device security](screens/devices.png) | ![Personal data exports](screens/exports.png) | ![Administrator controls](screens/administration.png) | ![Download confirmation](screens/backup.png) |

These Pixel 6 emulator captures use synthetic accounts and a local HTTPS fixture. The backup test used an empty TAR fixture. No production data or notification delivery was involved.

## Before the navigation update

These are original screenshots from the 0.11.0 debug build on a Pixel 6 emulator at 1080 × 2400, using a synthetic offline vault. The sync label reflects local state. These captures don't verify network connectivity. Tap a screenshot to inspect it at full size.

| Library | Note editor | Tasks |
| --- | --- | --- |
| [![Library showing two filter rows and three floating actions](home.png)](home.png) | [![Note with separate rows for task flags](note.png)](note.png) | [![Task list with three rows of filters](tasks.png)](tasks.png) |

| Quick Notes | Expanded checklist |
| --- | --- |
| [![Pinned grocery list and two short notes](quick.png)](quick.png) | [![Editable groceries with promotion actions](expanded.png)](expanded.png) |

The library spends about 44% of the screenshot above the first card. Pinned is clipped on the right and the bottom actions sit over a note. Quick Notes and Tasks switch to gray-purple cards and different search fields. The editor gives each flag a line of its own. Expanding Groceries repeats the title and squeezes the first item beside Promote all.

## Design targets and remaining work

The screenshots above document the implemented screens. The tablet layout remains a separate design target.

- **Navigation.** Keep Notes, Quick Notes, Tasks and Reminders in a bottom bar. Preserve the current vault, scroll position, filters and search for each destination. Place the vault icon and name at the top left, sync status and account avatar at the right. Open settings from the avatar. Move tabs into a switcher with a count and keep the existing reorder and close actions.
- **Library.** Put search and a filter button on one row. Open a sheet for folders, file type and pinned items. Show active filters as removable chips. Keep Today’s journal reachable from the library. Use one New button above the bar with note, canvas and import choices. Reserve enough scroll padding to reveal the last item. Tapping a note opens a full-screen editor.
- **Quick Notes.** Place a capture field at the top. Expand a card in place, replacing its heading with an editable title. Show checkboxes in previews. Place the flag immediately after each item with a full touch target. Move Promote all into a separate checklist header. Put Trash in the overflow menu and Done at the right. Preserve pinning, dedicated search and Open in editor.
- **Tasks and reminders.** Default to open tasks by due date. Show a single summary control such as “Open · Personal · Due date” that opens filters and grouping. Use a calendar and clock with quick presets. Show priority and the source note on each row. Keep the same scheduling form for single and bulk promotion.
- **Editor.** Put Back, save status, tab switcher and overflow in one header. Keep formatting above the keyboard and ensure the caret remains visible. Offer selection actions for styled copy and paste across blocks. Give a dedicated canvas the entire content area. Use pinch to zoom, drag to pan and a bottom sheet for selected cards or connections.
- **Account.** Use full pages for account, notifications, connected apps and export. Show the signed-in identity and server. Keep pairing in advanced setup. Distinguish saved locally, pending upload, offline and confirmed sync.

## Shared components and review criteria

Use the connected-node logo, shared dark surfaces, mint selection and consistent button styles throughout. Start with 16 dp side margins, 12 dp between groups, 8 dp between controls, 48 dp touch targets, 16 sp body text and 24 sp screen titles. Label icon actions for TalkBack. Place Cancel before the primary action on the right.

Review at 360 and 412 dp widths, with large text and the keyboard open. Check long vault names, multiline tasks, empty states, offline edits and conflicts. Verify that the first note begins within the top third at default text size, that every card scrolls clear of actions and that Back dismisses an active sheet before leaving a screen. On wider screens, test a library and editor side by side with the same destinations and actions.
