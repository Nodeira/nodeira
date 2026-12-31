# Reminders, ntfy and MCP

Use Go 1.25 or newer. Build the React bundle with `bash ops/build-web.sh` before compiling the Go service. The server applies migrations through version 8 at startup. The Caddy stack generator passes the optional ntfy configuration through to the existing service. No new container is required.

## ntfy delivery

1. Open **Settings → Administration** and set the ntfy server (or initialize `NODEIRA_NTFY_ORIGIN` before first use) to the trusted HTTPS origin of your ntfy server, for example `https://ntfy.example.org`. Omit the topic, path, query and credentials. Redirects are rejected.
2. To use access tokens, set `NODEIRA_NTFY_KEY` to 32 random bytes encoded as 64 hexadecimal characters. Generate once with `openssl rand -hex 32`, store it as a deployment secret and retain it separately from PostgreSQL. Changing the key requires re-entering saved tokens. Changing the origin disables existing settings.
3. Subscribe to a private topic in ntfy. In Nodeira, open **Account → Notifications**, enter the topic and a token with publish permission, choose priority and send a test. Enable delivery and save. Tokens remain encrypted in the database, and the API returns only whether a token is present.
4. Use the bell on a note, Quick Note or canvas. Open **Reminders** for all vaults, a vault filter, completed items and standalone reminders. Wait for new pages to sync first. Changes require connectivity. The Vite design preview stores examples in that browser only and sends nothing.

Generic messages omit the reminder title and body by default. The click URL reveals your host and the linked page ID to the ntfy service. Opening the link still requires Nodeira sign-in. Title and preview are independent options. The preview uses up to 280 characters of top-level note text.

The worker polls every ten seconds. It suspends delivery for trashed notes and folders, rechecking in five minutes. Failed sends retry after one minute, doubling up to 64 minutes. Delivery attempts are recorded for 30 days. Disabling delivery leaves outstanding reminders pending, so enabling it can send overdue reminders. Recurring schedules advance to the next future occurrence on successful delivery or completion. Missed repeats are coalesced. Snooze delays the current occurrence by 15 minutes from now. Calendar repeats use the original local time and clamp short months.

## Connect Codex

Open **Account settings → Connected apps · MCP** on the signed-in server and copy the command. The design preview shows a placeholder because it has no account backend. Use the [Codex CLI OAuth setup](https://developers.openai.com/codex/mcp/) on the computer where you use Codex.

```sh
codex mcp add nodeira --url https://YOUR_NODEIRA_HOST/mcp --oauth-client-id nodeira-codex
```

If sign-in does not start automatically, run `codex mcp login nodeira`. Approve only a connection you initiated, select the vaults and leave editing off unless needed. Start a new Codex chat and ask it to list your Nodeira vaults. Open Connected apps to review recent activity or revoke the connection.

The public client uses the default HTTP loopback callback on 127.0.0.1 with a dynamic port and the exact path `/callback`. Use the default callback settings. No client secret or registration endpoint is required. The authorization code is bound to the full callback, PKCE challenge, issuer and client. Refresh is bound to the same client.

## Connect ChatGPT

Use the HTTPS account service behind Caddy. Copy the endpoint from **Account → Connected apps**. In ChatGPT's [plugin connection flow](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt/), use `https://YOUR_NODEIRA_HOST/mcp`, OAuth and automatic client metadata discovery. Sign in on Nodeira, check the account, choose vaults and approve. Leave edit access unchecked for a read-only connection.

Expand **Connect ChatGPT** to copy the server URL. The server recognizes the [ChatGPT public client](https://chatgpt.com/oauth/client.json) and its stable issuer-aware callback. It implements the [OpenAI OAuth flow](https://developers.openai.com/apps-sdk/build/auth/) with a single Nodeira scope and per-grant permissions. Codes expire after three minutes, access tokens after one hour and refresh tokens after 30 days without rotation. Connected apps shows the ten most recent successful tool calls and supports revocation. The event log retains tool names and times for up to 90 days, bounded by the connection lifetime.

| Read tools | Use |
| --- | --- |
| `list_vaults` | Discover granted vaults, folders and daily field keys |
| `search_notes` | Search top-level text and titles, page through 50 matches at a time |
| `read_note` | Retrieve the page and current revision |
| `read_attachment` | Read a file page in 48 KiB base64-encoded chunks |
| `daily_stats` | Count moods and completed habits over an inclusive date range |
| `list_tasks` | List standalone and promoted items, optionally filtered by vault and state (open or completed). Page with offset in batches of 50. |
| `list_reminders` | List reminders and versions |

Task writes require edit access. Use `create_task` with a vault and label or `promote_task` with the vault, page, block and revision from `read_note`. Use those identifiers and the latest revision for `update_task` with action `edit`, `complete`, `reopen` or `demote`. Only standalone tasks accept label edits. Demotion applies to linked tasks.

Optional fields include `taskDate` (YYYY-MM-DD), `priority` (low, normal, high, urgent), `remindAt` (RFC 3339), `zone` (IANA, defaults to UTC) and `frequency` (once, daily, weekdays, weekly, monthly, yearly). Clear a date or reminder with an empty string. Repeats require a date. Completion advances a repeat. Task alerts use the existing worker and link to the page and block IDs. Manage them through the task tools.

Other tools available with edit access include `create_note`, `capture_quick_note`, `edit_note`, `save_daily_entry`, `create_reminder` and `update_reminder`. For edits, read the current revision first. Rename, pin, move, append text or replace a plain paragraph by ID. Rich blocks stay intact. Use stored field keys for Journal and Habit Tracker. Reminder timestamps use RFC 3339 and an IANA zone. The update tool supports snooze and completion.

## Isolated tests

Run `go test -race ./...` with `NODEIRA_TEST_DATABASE_URL` pointing to a dedicated test instance that can create temporary databases. For Chromium tests install Playwright as in the document workflow and set `NODEIRA_TEST_ACCOUNT_BROWSER=1`. The integration tests use a temporary HTTPS ntfy receiver and intercept the ChatGPT callback in Chromium. No real account or publishing token is required.
