# 0013 · Tasks and checklist promotion

Accepted

## Context

A shopping list can have twenty checkboxes and one item that needs a deadline. Users should be able to track that item without creating a copy or adding every checkbox to Tasks.

## Decision

Keep the text and completion flag on the original version 1 `core.check` block. A flag action adds `props.nodeiraTask` to that block. Returning it to the checklist removes only this property. A new checklist line starts unpromoted.

A standalone task is a synced page with `properties.pageType` set to `task` and one promoted checkbox. The web client shows it in Tasks and keeps it out of Files. Both types use the ordinary page revision and conflict handling. The web view derives its list from active local pages. MCP reads the latest stored pages within the OAuth vault grant and requires a current page revision for edits.

Store priority, optional calendar date, repeat frequency and anchor, optional reminder instant and IANA zone together. Completing a repeat in the web client or through MCP advances the date to the next future occurrence and leaves it open. A notification alone does not complete a task.

Maintain a derived delivery row per account, page and block in the existing reminders table during sync. A changed reminder instant resets delivery. Completion disables delivery while preserving the receipt, so reopening the same occurrence does not resend it. Demotion or clearing the reminder removes the row. Use the existing ntfy worker and account privacy settings.

## Consequences

Tasks work offline on the web. Scheduling changes reach the worker only after sync. Editing another block on the same page can invalidate an MCP revision. Clients without task support can display the underlying checkbox but cannot advance recurring schedules on completion.
