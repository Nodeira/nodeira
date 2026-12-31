# ADR 0008 · Android notes pilot

**Status** · Implemented for evaluation.

## Context

The original Android client authenticates against the existing API and edits Yjs documents in a WebView. The Rust desktop stores versioned block pages and uses the private personal sync feed described in [ADR 0005](0005-postgres-sync.md). Mobile capture needs to work when the server is unreachable after the first successful pairing.

## Decision

Build [Nodeira Notes](../../apps/mobile/notes/README.md) in the existing Android project as an independently installable Compose application. Keep the current app and its account, reminder and WebView data separate. The phone opens one vault at a time. The primary actions are search, folder filtering, pinning and creating a note. A new note requires no title. Editing starts in the page and saves locally during typing.

Use the desktop device file for private HTTPS pairing. Keep its token and CA in Android Keystore-backed encrypted preferences. Check the server identity before submitting pending mutations to a new endpoint. All connected clients share a single owner credential. Losing a paired device requires rotating that credential.

Use the existing page envelope directly in Kotlin. Preserve unknown fields, block IDs and surrounding runs when editing. Leave unsupported blocks read-only. Keep the local draft, last server value, current revision, cursor and in-flight batch in an app-private SQLite transaction. Send only changed pages. Allow other notes to sync while the user reviews a conflicting page. Acknowledging an older mutation must preserve typing that occurred in flight.

## Alternatives and consequences

Adapting the legacy WebView would require a second editor protocol in the web bundle. A shared Rust engine via JNI would improve long-term parity and would introduce a native Android build and packaging dependency. The Compose pilot currently implements a subset of the Rust commands. Recheck interoperability as the schema evolves. SQLite stores changes per record with a checkpoint after each incoming batch. Test memory limits for larger vaults since the app still keeps the loaded records in memory. The app has no attachment viewer, shared-vault authorization or legacy import.

## Verification

Run the JVM tests for formatting, conflict isolation, server identity and delayed acknowledgements. Exercise pairing, creation, desktop edits, checklist changes and offline restart against a disposable PostgreSQL database and Rust profile. Test on a physical phone over Tailscale before relying on vendor-specific background scheduling.
