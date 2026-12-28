# One bot and website for multiple servers

Maru supports an explicit allowlist of up to ten Discord servers in one running
bot and one website. The shared dashboard has a server selector. Each server
retains its own staff mappings/grants, settings, channels, roles, forms and files,
cases, Starboards, announcements, alerts, Modmail conversations, and clear schedules.
Historical resource import records remain saved per server after importer retirement.

Use the existing Maru Test application and rename it **Emperor Maru**. Its bot
user ID, token, application ID, and OAuth client secret remain the same, so it
still owns and can edit existing posts. The newly created, separate Emperor Maru
application is not used by this setup. Do not substitute that application's
credentials for the existing bot's credentials.

## Install on the existing deployment

1. Apply the patch after chat-clear schedules PR #42, run `npm run check` and
   `npm run build`, and apply `npm run db:migrate` for migration
   `032_multi_server_dashboard.sql`.
2. Run `node --import tsx --test --test-concurrency=2 test/*.test.ts`.
3. Commit/push, complete the PR checks, merge, and let the existing Railway service
   deploy. Keep the existing database and website address.
4. With only the existing `DISCORD_TEST_GUILD_ID` configured, the website will
   initially list the test server alone. This legacy variable remains a fallback;
   existing settings and messages are preserved.
5. Existing valid sign-ins are adopted after checking current staff membership.
   If a cached pre-update form is open, reload it from the new selector before
   saving. Old unscoped POST forms are intentionally rejected.

No second service or database is needed. Keep the current `DISCORD_TOKEN`,
`DISCORD_APPLICATION_ID`, `DISCORD_CLIENT_SECRET`, `DATABASE_URL`, and
`APP_BASE_URL`. The OAuth redirect remains `APP_BASE_URL/auth/discord/callback`.

## Connect the main server

1. Open the existing **Maru Test** application in Discord's Developer Portal and
   rename it/its bot as desired. Keep using that application's credentials.
2. Invite that same bot to the main server with `bot` and `applications.commands`
   scopes. Grant the permissions needed for the features you intend to enable.
   For Modmail private threads and transcripts, follow the channel permissions in
   [the Modmail setup guide](modmail.md). Moderation and role features need their
   separately documented permissions and role hierarchy.
3. Copy both server IDs with Discord Developer Mode. These are server IDs, not
   channel IDs, role IDs, application IDs, or bot tokens.
4. Set this in both Railway and the local `.env` used for setup commands, replacing
   the placeholders with the real IDs:

   ```dotenv
   DISCORD_GUILD_IDS=TEST_SERVER_ID,MAIN_SERVER_ID
   ```

5. `DISCORD_GUILD_IDS` takes precedence when nonempty. The legacy test-server
   variable can stay set to the test server for clarity, but changing it alone
   no longer changes the allowlist. Redeploy for allowlist changes to take effect.
6. Startup creates a minimal settings row for each listed server, preserving any
   existing row. A new server has no staff mappings and no enabled feature rules.
   Servers the bot has joined but which are not allowlisted are not managed.
7. Bootstrap the main server's staff mappings from the repository, with the local
   `.env` pointing at the same shared database and existing bot application:

   ```powershell
   npm run staff:setup -- MAIN_ADMIN_ROLE_ID MAIN_MOD_ROLE_ID MAIN_SERVER_ID
   ```

   Replace all three values. With more than one configured server, the third
   argument is required; setup will not silently select a default server. Existing
   test staff mappings/grants remain unchanged. The role IDs are verified against
   the selected Discord server before writing them.
8. Register the built-in commands in the main server:

   ```powershell
   npm run commands:test -- MAIN_SERVER_ID
   ```

   The historical script name is retained. With no argument it registers in all
   configured servers; with one allowed server ID it registers only there. It
   upserts Maru's built-ins individually and preserves unrelated commands.
9. Open the same website, choose **Main server**, and click **Switch server**.
   The actual Discord server names and IDs are displayed. Only servers where
   the signed-in user has current configured Maru staff access are offered.
10. Configure the main server's own log channel, staff exemptions, roles, and other
    settings. Test-server channel/role IDs and enabled rules are not copied over.
    Keep each main-server feature Off until configured and ready for use.
11. Keep the existing Developer Portal intents enabled as required by the features.
    Community/Welcome/Action-log environment flags control the one client's event
    subscriptions; each server's own feature switches still control its behavior.
    Follow any privileged-intent review notice Discord issues for the application.

If a server is missing from the selector, check its allowlist ID, that the same
bot has joined it and is available, the user's current membership/roles, and the
staff mappings/grants for that server. Native Discord Administrator permission
alone does not bypass Maru's configured staff-access policy.

## Server boundaries in the website

- Sign in once through the existing Discord `identify` OAuth flow. No additional
  user OAuth scope is needed. Provider access/refresh tokens are not retained.
- Pages have explicit paths such as `/g/SERVER_ID/forms` and
  `/g/SERVER_ID/chat-clear`, with server-scoped links, form actions, redirects,
  image URLs, and file downloads. The page identifies its selected server.
- Each server derives its own secret session key and existing CSRF proofs from
  the shared browser identity. A form copied to another server URL cannot reuse
  its proof, even when both servers have a case numbered 1 or similar settings.
- Switching the preferred server affects navigation only. An older tab keeps
  its own server URL, session key, and form scope; its saves cannot move to the
  newly selected server. Existing unprefixed GET bookmarks redirect for viewing;
  unprefixed writes must be reopened from the selector.
- Staff membership, role mappings, and full-access grants are checked separately
  for each selected server on every request and again by existing mutations.
  Loss of access to one server does not grant or revoke access to another.
- Sign out ends the shared identity across all server pages. Identity and session
  revocation commit together. First-use adoption locks the old auth session to
  prevent a concurrent lookup from recreating a signed-out identity.
- Derived server sessions are marked scoped and cannot be promoted back into
  global sign-ins. Identity/session expirations remain bounded by the original
  sign-in; adopting a session does not extend its lifetime.

Migration 032 adds shared identity metadata and a scoped-session flag only. It
retains existing server records, staff grants, audit/case history, schedules,
posts, forms, and file bytes. Background workers are not controlled by the
currently selected website page.

## Bot events and background work

Each configured server gets bound adapters and workers. Gateway packets, voice
changes, and interactions route to their own allowlisted server runtime. Each
runtime has its own activity buffers, action-log snapshots, readiness state,
role lookups, and resource/channel validation. Workers use the existing
server-scoped database keys and locks.

Unavailable or removed servers stop processing until available again. Shard
reconnects reset only affected runtimes. Unlisted guilds and DMs do not enter a
managed runtime. A failure in another server's selector lookup does not prevent
opening a currently authorized, available server.

The PostgreSQL pool starts at five connections for one configured server, ten
for two, and is capped at twenty for larger allowlists. Use one Railway replica
unless you deliberately review the existing worker coordination and hosting
capacity. Stop drains each runtime's workers before the shared client/database.

Both servers run the same deployed code, bot credentials, and shared provider
credentials. Their feature settings are isolated, but an experimental code
release reaches both. Review changes and leave new main-server features Off
while exercising them in the test server.

## Acceptance checks

1. Sign in with access to both servers. Verify both appear with the correct names.
2. Choose the test server; open a form/settings page in a second tab. Switch the
   first tab to the main server. Saving in the older tab must affect only test.
3. Verify main-server settings begin unconfigured; test settings remain intact.
4. Confirm an ordinary Mod in only one server cannot access the other's prefixed
   URLs, case details, form responses, files, or mutation endpoints.
5. Configure separate disposable chat-clear schedules and verify independent
   timers. Configure a test log in each and verify each destination separately.
6. Use `/ping` in both allowlisted servers after registering commands. Existing
   Maru-owned test posts/buttons remain usable because the bot ID is unchanged.
7. Run the resource scan with the main server selected, before approving any
   migration posts. Source and destination still must belong to that same server.

Automated tests cover legacy sign-in adoption, OAuth across configured guilds,
access revocation, server-bound forms, old-tab writes, file/response isolation,
logout/relogin, malformed requests, unavailable servers, event routing, runtime
readiness, preservation of existing settings, and independent clear schedules.
