# Maru

A TypeScript and PostgreSQL Discord community bot with a staff website. Features
include moderation/cases, AutoMod, Honeypot and manual raid response, Community
and self-assign roles, Starboards, custom responses, forms, welcomes, Discord
announcements/schedules, Twitch/YouTube alerts, action logs, social drafts,
resource migration, and independent channel-clearing schedules.

One application and website can manage explicitly configured servers. Each server
has separate staff access, settings, channels, and saved work. Start with the
[multi-server setup guide](docs/multi-server.md). Individual feature guides are
in [docs](docs).

## Setup

Use Node.js 24, PostgreSQL, and a Discord application installed in the intended
servers. From the repository in PowerShell:

```powershell
npm ci
Copy-Item .env.example .env
```

Configure `.env` with the existing bot application's credentials, a reachable
PostgreSQL URL, and either `DISCORD_GUILD_IDS` (comma-separated IDs) or the legacy
single-server `DISCORD_TEST_GUILD_ID`. Keep credentials private and out of Git.

```powershell
npm run check
npm run build
npm run db:migrate
```

Bootstrap staff mappings for each server before dashboard access. Replace the
three placeholders in this command:

```powershell
npm run staff:setup -- ADMIN_ROLE_ID MOD_ROLE_ID SERVER_ID
npm run commands:test
npm run dev
```

The command-registration script retains its historical name; it registers the
built-ins in configured servers, not globally. Optional `-- SERVER_ID` limits
registration to one allowed server. Run `/ping` to confirm connectivity.

The website also needs `APP_BASE_URL`, `DISCORD_APPLICATION_ID`, and
`DISCORD_CLIENT_SECRET`, plus the matching OAuth redirect in Discord. See the
setup guide before configuring multiple servers. New-server features start Off.

## Deployment and validation

Use the existing Dockerfile and a persistent Railway service with PostgreSQL.
Apply migrations through `npm run db:migrate:deploy` before the updated service
starts. Railway supplies `PORT`; the healthcheck path is `/healthz`. Keep app
sleeping disabled for the persistent Discord connection. Startup does not
register commands automatically.

```powershell
node --import tsx --test --test-concurrency=2 test/*.test.ts
```

Automated tests use isolated PostgreSQL-compatible storage and fake Discord
operations. Live server checks are separate. Keep new features Off until their
channels, roles, permissions, and intended behavior have been verified.

For local setup commands, use a database endpoint reachable from your computer;
Railway private hostnames are intended for services inside its network.
