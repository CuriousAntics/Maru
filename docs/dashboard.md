# Current multi-server setup

The shared server selector and server-specific page URLs are described in [multi-server.md](multi-server.md). Existing sign-ins and server settings are preserved. The original single-server setup below remains applicable through the legacy fallback.

# Dashboard sign in

The dashboard supports Discord sign-in, a live staff access display, the latest 20 audit events for the configured test server, and sign-out. Staff can browse [Moderation case history](case-history.md), filter by member ID, and inspect individual saved cases. The server settings page now configures the moderation log destination; see [Server settings](server-settings.md). Grant/revoke website forms are not included yet.

## Hosting configuration

Use the existing Maru Railway service and its existing `DISCORD_TOKEN`, `DISCORD_TEST_GUILD_ID`, and private database reference. Add these dashboard variables to that service:

| Variable | Value |
| --- | --- |
| `APP_BASE_URL` | `https://maru-production-ae8c.up.railway.app` |
| `DISCORD_APPLICATION_ID` | The Application ID for Maru Test, already saved in your local `.env` |
| `DISCORD_CLIENT_SECRET` | The Maru Test OAuth2 client secret from the Discord Developer Portal |

The client secret is different from the bot token. Never commit either secret. The callback registered under Maru Test OAuth2 Redirects must be exactly:

```text
https://maru-production-ae8c.up.railway.app/auth/discord/callback
```

Missing dashboard variables disable website sign-in but do not stop the bot. Invalid configuration is logged without values. The existing `/healthz` endpoint continues to report bot/database readiness, not dashboard configuration readiness.

## Database migration

Apply `002_dashboard_auth.sql` using the existing migration runner. The pre-deploy command remains `npm run db:migrate:deploy`. The SQL creates login-attempt and session tables; no existing roles, grants, or audit records are rewritten. A successful first application reports `Applied 002_dashboard_auth.sql`.

## Session behavior

Sign-in uses the authorization-code flow and the `identify` scope. The server validates a browser-bound, five-minute, single-use state before exchanging a code. Discord access tokens are used for identity, never stored, and revocation is attempted immediately afterward.

Sessions have an eight-hour absolute expiry and are stored in PostgreSQL, allowing them to survive a bot restart. Only the session-token hash is stored. Production cookies are host-only, Secure, HttpOnly, and SameSite Lax. Sign-out requires a same-origin POST with a session-bound proof, and deletes the server-side session.

Every dashboard request fetches current membership through the bot and reuses the existing database staff-access policy. Losing staff roles invalidates the session. Grant revocation immediately changes the next request's access level. Membership/provider/database failures do not grant access or expose audit data.

A public sign-in page is available to visitors; audit data requires staff access. The page does not request email or server-list OAuth scopes. Audit timestamps are explicitly displayed in UTC. Existing `/staff-access` commands continue to manage grants.

## Verification

```powershell
npm run check
npm run build
node --import tsx --test test/staff-access.test.ts test/staff-grants.test.ts test/dashboard.test.ts
```

The automated HTTP and PostgreSQL tests use an isolated in-memory database and fake Discord responses. They do not contact Discord or Railway. Tests cover the login lifecycle, invalid state/callbacks, permission changes, session expiry, logout, escaping, and server isolation.

Live checks after deployment:

1. Open `/healthz` and confirm ready.
2. Open `/`, choose Continue with Discord, and authorize Maru Test.
3. Confirm your name, current access, and the known grant/revoke audit events.
4. Sign out and confirm `/dashboard` redirects to sign-in.
5. Verify ordinary Mods can view their own Moderator access; members without configured staff roles are denied.
6. Refresh a signed-in dashboard after removing staff roles and confirm access is denied.

Production callback URL: never share screenshots or browser URLs containing an OAuth `code`. Share only the final dashboard or the generic error page.

Reference: https://docs.discord.com/developers/topics/oauth2

## Starboard configuration

The Starboard navigation item opens the multiple-board settings page for configured Admins and Mods. See [starboard-settings.md](starboard-settings.md) for fields, permissions, audit behavior and deployment steps. Reaction posting is available per board through its On/Off setting. See [starboard-reactions.md](starboard-reactions.md) for Message Content Intent setup and live verification.

## Honeypot

The Honeypot navigation item opens trap-channel settings and recent event results. Protection defaults Off. See [honeypot.md](honeypot.md) for 24-hour softbans, protected members, restart recovery, setup and the consolidated deferred live checklist.

## Community roles

The Community roles page configures Nomad, permanent Community, message/voice activity and preservation of current role holders. Tracking, automatic role changes and privileged event intake default Off. See [community-roles.md](community-roles.md) for setup, persistence, deferred validation and the still-pending StatBot progress migration.

## Manual raid response

The Raid response page configures designated ordinary invites and builds a fixed join-window preview. Staff review exclusions and the exact selected action list before count-based confirmation. The tool defaults Off. See [raid-response.md](raid-response.md) for permissions, partial-result recovery, Community preservation limits and deferred live checks.

## Link protection

Link protection has separate saves for repeated URLs and known scam-domain matching, with shared AutoMod exemptions and per-rule overrides. Both default Off. See [link-protection.md](link-protection.md) for normalization, configurable 12-hour link punishment, unverified review logging, provider limits and deferred live checks.

## Scheduled voice-channel chat clear

`/chat-clear` configures periodic clearing of one voice channel's text chat (default Off, every 6 hours, adjustable from 1–720 whole hours). Admins and full-access Mods can save; ordinary Mods can view. Pins are always preserved. Quiet countdown notices appear about 5 minutes, 1 minute and 10 seconds before the clear. The page shows the next UTC deadline, countdown delivery and sweep history. See [scheduled-chat-clear.md](scheduled-chat-clear.md) for recovery, permissions and private-server acceptance checks. Requires migration `018_scheduled_chat_clear.sql` before startup.

## Custom slash-command responses

`/custom-commands` manages saved public text/emoji/media-link responses such as `/magic`. New entries default Off; Admins and full-access Mods may manage them and ordinary Mods may view. Enabled commands are available to all members subject to Discord permissions. Maru synchronizes individual guild slash-command registrations in the background, preserving built-ins and unrelated commands. See [custom-commands.md](custom-commands.md) for registration recovery and live acceptance. Requires migration `019_custom_slash_responses.sql` before startup.

## Dashboard navigation and theme

Selected server pages show the server name in the header. Use the small **Switch server** link to return to the server picker. The picker keeps server IDs in form values; normal navigation displays server names. Other tabs remain bound to the server in their own URLs.

**Overview** is a direct link. Remaining pages are grouped into native dropdowns:

| Category | Pages |
| --- | --- |
| Moderation | Moderation cases, AutoMod, Honeypot, Modmail, Link protection, Raid response |
| Community | Community roles, Welcome messages, Starboard, Forms |
| Publishing | Announcements, Stream alerts, Social workspace |
| Automation | Custom commands, Scheduled chat clear |
| Administration | Server settings, Action log |

Dropdowns open with Enter or Space, close with Escape or an outside click, and remain usable without JavaScript. The current page and its category are highlighted. On smaller screens the menus expand in the navigation flow.

The shared theme uses Dinusty's dark plum background (`#140611`), off-white text (`#f7f6f3`) and yellow accent (`#f1e052`), with matching plum surfaces and visible keyboard focus outlines. No external font, asset or script is required.

This update changes presentation only. Existing settings, permissions, form proofs, schedules, sessions and saved data are preserved; no database migration is required.
