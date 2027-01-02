# Nodeira workspace design

[Android screenshots and proposed mobile layout](android/README.md)

[The design tokens](tokens.json) define the dark palette and dimensions in logical pixels. The React shell loads them as CSS variables. Use the same roles and proportions as the reference for future Craft desktop changes.

## Navigation

- The 48 px top bar holds the connected-node logo, commands, save status and account controls. Put personal export and operator backup in Account settings.
- A 68 px rail keeps Files, Pinned, Tasks, Trash and plugin destinations in one place. Use a short visible label below each icon.
- The 268 px explorer groups the vault selector, search, New note, Quick capture and the tree. Show the saved icon, name, live note count and current selection in a floating vault menu. Open the icon and name editor in a dialog. Keep tree actions in floating menus so rows stay put. Keep page names as links so native browser tab gestures work.
- Anchor panel controls to opposite ends of the tab strip. Use directional sidebar icons that show which edge moves. Keep each control reachable when its panel closes. Expose the panel state and action to assistive technology.
- Keep the writing area centered. Place page actions above the title. The right inspector holds links and page context. At 700 px and below, prioritize one active pane at a time.

## Keyboard and commands

In the browser, / focuses note search outside text inputs and editable content. Ctrl+K opens Commands. Ctrl+P searches pages. The palette groups actions under Notes, Plugins, Workspace, Vaults, and Files and imports. Omit empty groups. Each row has an icon and label, with a shortcut on the right when available. Arrow keys move between actions across groups. Enter runs the highlighted action and Escape returns focus.

## Visual hierarchy

Use the system sans serif with 12 px captions, 14 px labels, 17 px body text and 34 px page titles. Build spacing in 4 px increments, with 8 px between related controls and 12–16 px between groups. Standard controls are 34 px tall with 7 px corners.

Use rail, nav and bg for increasing surface brightness. Separate panels with line. Use ink for content and muted for context. Reserve teal for primary actions, active markers and focus. Pair selected text with the select background and use hover for pointer feedback. Keep the 2 px keyboard focus indicator inside clipped tree rows. Communicate errors in words as well as color.

Use Tabler outline icons at 18 px with 1.75 stroke width. Give icon buttons accessible names and tooltips. Quick capture uses Pencil Plus. Keep vault icon identifiers stable across clients and render a folder fallback for unknown values.

## Local iteration

From `apps/api-go/ui` run `npm ci` followed by `npm run dev`. Open [the loopback preview](http://127.0.0.1:5178/). A fresh browser profile gets Personal and Work vaults. The preview uses IndexedDB, skips service worker registration and blocks API calls. Use a fresh browser context to repeat the initial experience.

React and TypeScript own the shell and dialogs. Radix Toggle Group handles keyboard movement in the vault icon picker. The existing JavaScript editor owns the document selection and text input. Keep sync and recovery outside the component lifecycle.

Run `npm run build` to type-check and bundle for Go. With Playwright and Chromium installed, run `node ../ops/test-design.cjs` against the running preview to check both panel controls, icon selection, capture, plugins, vault switching and narrow screens.
