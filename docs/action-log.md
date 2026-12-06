# Discord action log

Adds six activity categories to the existing Discord moderation log destination:
message edits/deletions (including bulk deletes), member joins/leaves, server nickname
changes, and member role changes. The website has **Action log** settings only; it does
not display the captured activities or their message text. Existing moderation cases,
logs, welcomes, Twitch/YouTube alerts, and social drafts continue through their own modules.

## Setup

1. Apply after social workspace PR #38 (main base `19a5c1d`). Run the migration workflow
   for `028_action_log.sql`, then deploy. No new packages or slash commands are required.
2. In Discord's Developer Portal, check the bot's **Server Members Intent** and
   **Message Content Intent** access. Member events are needed for joins/leaves, nickname
   and role changes; message content is needed for text. Large apps may need Discord's
   privileged-intent review: follow the notices for the actual application.
3. In Railway, set `ACTION_LOG_EVENTS_ENABLED=true` and redeploy if neither the existing
   `COMMUNITY_EVENTS_ENABLED` nor `WELCOME_EVENTS_ENABLED` already requests member events.
   Any of those three flags requests GuildMembers. Gateway MessageContent is already
   requested by Maru. A website save cannot change gateway intents on a running process.
4. In Maru -> **Server settings**, confirm the existing moderation log channel. Choose
   a private staff channel as appropriate. Action logging uses that same destination.
5. Give Maru **View Channel**, **Send Messages**, **Embed Links**, and **Attach Files** in
   the destination. Full long message text is delivered as a plain text attachment.
6. Open **Action log**, select **On**, choose event types and optional source exclusions,
   then **Save action log settings**. New installations default **Off** with all six
   categories selected. Other bots are excluded by default when their identity is known.
7. Wait a few seconds for configuration refresh. Member baselines warm through a member
   fetch/chunks after enabling or reconnecting; allow that to finish before nickname/role
   tests. Warmup failures produce a safe Railway log message and can retry later.

Admins and Mods granted full access can change settings. Ordinary Mods can view them.
Current sessions/roles/grants, same-origin POSTs, CSRF proofs and revisions are checked.
Stale forms cannot silently overwrite another save. Staff are not exempt from logging;
AutoMod exemptions and ignored channels are separate from these activity-log exclusions.

## What each log contains

- Member/author display identity and Discord ID where available.
- Source channel and message ID for message activity; a message link for edits.
- Before/after message text or deleted-message text when observed and still cached.
- Before/after nickname, or added/removed role IDs (with Discord role references).
- Attachment filenames when observed. Source attachments are not downloaded or archived.
- Event observation timestamp and a delivery reference. Allowed mentions are empty.

Short text appears escaped in embeds. Text over 400 characters on either side includes
an attachment with the complete captured text, within the capture bound of 16,000
characters per side. Larger role diffs attach their full ID lists. No user, role,
everyone, or here pings are sent. Filenames are descriptive metadata, not retained files.

Member role changes means a member gaining/losing roles, not editing role definitions.
Nickname means the server nickname, not a global username/profile rename. Content and
attachment edits are observed; embed-preview-only, reaction, and pin updates do not count
as content edits. A leave does not say whether it was voluntary, a kick, or a ban.

**Responsibility is not inferred.** A message author is not necessarily the person who
deleted it. Deletions, role changes and nickname changes label the executor unknown.
The logger does not require View Audit Log or guess a match from unrelated audit entries.

## Missing text and baselines

The gateway does not send deleted-message text and it cannot be fetched after deletion.
Maru observes creates/updates while enabled and holds up to 10,000 recent message
snapshots for up to two hours since their last observation. A missing/expired/evicted
snapshot yields **Unavailable** instead of guessed text. Text is not backfilled from
channel history. Disconnects, configuration changes, shutdown and turning Off reset
the snapshot cache. Missed offline events cannot be reconstructed.

Member snapshots are also memory-only, capped at 20,000. Initial guild/member chunks
establish a baseline without manufacturing join events. An update for a member without
an old baseline establishes one rather than claiming an unknown nickname/role diff.
Late baseline chunks do not overwrite a newer observed update. Changes during warmup
can therefore be missed; the logger favors an accurate diff over a fabricated one.

Excluded source channels retain no message snapshot. Parent-channel exclusions also
apply to threads whose parent is known to Discord's channel cache. The log destination
is always excluded. Known own-bot messages are suppressed; unknown authors cannot be
reliably classified as human or bot. Excluded bot message bodies are not kept; limited
identity metadata permits their subsequent known deletes to respect bot exclusions.

## Queue, retention and delivery

Activity is not a website history feature. PostgreSQL stores transient delivery payloads
and internal delivery metadata. Captured text is not copied to general audit details.
Settings changes alone appear in the regular configuration audit.

The worker checks every two seconds, flushes up to 20 observed events and delivers one
job per tick. Intake is capped at 1,000 in-memory events; durable pending/sending jobs
are capped at 2,000. Overflow has a safe console warning; intake beyond the memory cap
can be dropped. Accepted in-memory events can be lost on an abrupt process termination
before insertion. Repeated gateway deletes/joins and queued events are deduplicated.

The worker commits a durable Sending claim before the Discord request. Transport retries
are disabled and the message has a stable enforced nonce. Confirmed sends are Sent;
explicit rejections are Failed; uncertain outcomes are Unknown and are never blindly
resent. A Sending claim older than two minutes becomes Unknown. A lost outcome write
therefore cannot trigger a duplicate send after restart.

Temporary failures before Discord dispatch defer a job for five minutes. Missing hard
destination permissions fail it. Message bodies are cleared from terminal jobs, including
cancelled jobs. Pending jobs older than 24 hours are cancelled and cleared by maintenance.
Finished delivery metadata is removed after seven days. Maintenance requires a running,
ready bot and database; shutdown/outages can delay cleanup. These limits do not delete
messages already posted in Discord; Discord channel retention is managed separately.

Turning Off or changing action-log settings cancels pending old-version jobs. Changing
the moderation log destination cancels old-destination jobs; it does not forward their
captured contents to a different channel. Already-dispatched sends may finish. The worker
flushes remaining accepted events to the database during graceful shutdown where possible.

## Checks

```powershell
npm run check
npm run build
npm run db:migrate
node --import tsx --test --test-concurrency=2 test/*.test.ts
```

Private-server acceptance checks after deployment:

1. Confirm the destination and permissions. Enable all categories in Action log.
2. Send a test message in a permitted source channel, edit it, then delete it. Confirm
   before/after and the final deleted text in the log channel. Try long text and open
   the attached text file. No pings should occur even if the source text has mentions.
3. Delete an older uncached message: IDs should be logged with unavailable text.
4. Delete two observed messages in bulk: each ID should be logged once.
5. After member warmup, change a test nickname and add/remove a disposable role.
   Confirm accurate old/new values and role diffs; the executor should remain unknown.
6. Have a test member join and leave. Welcomes remain a separate setting.
7. Exclude a source channel, save, then test an edit/delete there and in its thread.
   Neither should be logged. The log channel itself should never create a loop.
8. Turn Off and generate activity. Confirm no new automatic action logs. Ordinary
   Mods should be unable to change settings, but able to read the settings page.

Automated tests use fake Discord/HTTP and an isolated PostgreSQL-compatible database.
They check cache/baseline behavior, text/attachment changes, duplicate suppression,
source and bot exclusions, auth/CSRF/revisions, transactional settings, queue limits,
destination changes, bounded embeds, complete long-text files, redaction, interrupted
sends, permission failures, adapter identity checks, and shutdown intake draining.

References: [Discord privileged intents](https://support-dev.discord.com/hc/en-us/articles/6207308062871-What-are-Privileged-Intents),
[Discord intent access review](https://support-dev.discord.com/hc/en-us/articles/40281523410967-Changes-to-Privileged-Intent-Access-for-Discord-Apps),
[discord.js missing/deleted data](https://discordjs.guide/legacy/popular-topics/partials).
