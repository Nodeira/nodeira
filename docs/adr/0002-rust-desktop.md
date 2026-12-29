# ADR 0002 · Rust desktop with Craft

**Status** · Rust and Craft selected. Native editor implementation subject to the editing prototype.

## Context and decision

The [existing Electron shell](../../apps/desktop/src/main.ts) provides shortcuts, a tray, settings and native notifications around the React app. Build a sibling Rust application in `apps/desktop-rs/` with its own app ID, profile, installer and update channel. Leave Electron and its SQLite database untouched.

Use a Cargo workspace, edition 2024, with a checked-in lockfile. Start with `crates/document` for the [model](0001-block-documents.md), `crates/desktop` for eframe and Craft, then `crates/store` for [local persistence](0003-local-storage.md). Add a transport crate when the API exists. No renderer dependencies in the model. Route disk and network work through workers that return typed results and request a repaint.

## Bootstrap

1. Reproduce the known Game Room baseline in an isolated manifest. Start with `craft-ui-widgets` and `craft-window` from `storytold/craft-libs` at `48ffd92c9241587d1d43e345fca20ceb39cca8d7`, eframe 0.37 with Glow, default fonts, X11 and Wayland on Linux. Verify compatibility in this repo before accepting the pin.
2. Mirror the workspace-root patches for ecolor, emath, epaint, epaint_default_fonts, egui, egui-winit, egui_glow and eframe from `storytold/egui` at `3825167ffcd80f99c1c72993f084d7cd86c50ba9`, plus `storytold/winit` at `60d49bec0ab21a0f085dd0f89587771d42fdeda4`. Check dependency access on clean CI runners and inspect duplicate UI types with `cargo tree -d`. Record the tested compiler and system packages. Avoid sibling path dependencies.
3. Install the Craft theme and widgets through `craft_ui_widgets::install` during app creation. Verify the window adapter for focus, DPI, close and restore on each target. Add other Craft crates only for a concrete need.
4. Start with one fixture-backed window. Put the Inbox and search on the left, results in a collapsible list, and the page in the main pane. Collapse navigation at narrow widths. Expose a command palette and keyboard navigation. Keep vault and folder choices optional at capture.

## Editor risk to resolve first

Use a single editor controller owning focus, anchor, caret, composition, undo and clipboard. A block renderer measures and paints a block and emits commands. Avoid independent undo stacks per text field. Prototype egui text layout and hit testing before designing all block controls.

| Interaction | Required result |
| --- | --- |
| Enter mid-run, Backspace at start | Split and rejoin with marks, IDs and caret restored on undo |
| Shift+Arrow or drag through three blocks | One selection, one replace command and one undo |
| Paste multiline plain text and copy formatted blocks | Preserve paragraph boundaries, publish plain-text fallback and remap copied IDs |
| Compose text with an IME, then cancel | No duplicate committed characters or premature split |
| Move a checklist between containers | Stable identity, predictable focus and a keyboard alternative to dragging |
| Scroll through 1,000 blocks and resize | Record frame times and layout cost, preserve caret and scroll anchor |

Test light and dark themes, font scaling, clipboard, keyboard-only navigation and assistive labels. If egui text fields cannot pass the selection and composition tests, prototype a dedicated text layout/input adapter behind the same controller. Compare correctness and latency before expanding to rich blocks. Retain the Craft shell and document contract either way.

## Capture and release

Register a configurable shortcut, initially matching Electron's Ctrl/Cmd+Shift+Q where available. Detect registration conflicts during coexistence. Show a focused, compact capture window with no mandatory title or login. Ctrl/Cmd+Enter saves and returns focus after local commit. Escape dismisses while keeping nonempty drafts. Empty drafts leave no Inbox entry. Provide tray and in-app actions when global shortcuts are unavailable, including restrictive Wayland sessions.

Run formatting, Clippy with warnings denied, locked workspace tests and clean builds on Linux, Windows and macOS in a separate workflow. Check native bundle launch and asset paths. Record first input latency on warm and cold starts separately. Compare against the same machine running Electron. Defer replacing [desktop distribution](../../.github/workflows/desktop.yml) until the [transition checks](0006-transition.md) pass.

## Alternatives and consequences

Reusing the React renderer inside a WebView would preserve editing features sooner but retain a browser dependency for the primary workflow. Native rendering requires ownership of text input, accessibility and cross-platform packaging. The early prototype determines whether this cost is acceptable.
