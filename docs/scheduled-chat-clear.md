# Independent scheduled channel clearing

The **Scheduled chat clear** page supports multiple channels, each with its own
interval, On/Off switch, next deadline, countdown, and sweep history. Select text,
announcement, or voice channels. Voice channels have their text chat cleared;
voice participants remain connected.

Each channel can have one saved schedule. Configure up to 100 schedules per
server, including schedules currently Off. The default interval is six hours;
each schedule accepts a whole number from 1 to 720 hours. Forum/media channels,
threads, stage channels, categories, and other servers are excluded.

## Install and preserve existing schedules

1. Keep the earlier database migrations present, apply this patch, and run `npm run check`
   and `npm run build`.
2. Run `npm run db:migrate` to apply `031_chat_clear_schedules.sql`. Production
   must apply this migration before starting the updated bot.
3. Run `node --import tsx --test --test-concurrency=2 test/*.test.ts`.
4. Deploy and wait for the updated bot and website to finish rolling out before
   adding schedules.

Migration 031 gives the existing schedule an ID and associates its existing
countdowns and sweep history with it. It preserves its enabled state, selected
channel, interval, revision, next deadline, active sweep cutoff/cursor, counts,
and notice outcomes. It does not restart the timer, automatically clear another
channel, or enable a new schedule. Previously applied migrations are unchanged.
No new package, secret, environment variable, slash command, or intent is needed.

## Website controls

1. Sign in as an Admin or a Mod with full access. Ordinary Mods may view schedules
   and their results.
2. Open **Scheduled chat clear** and find **Add a clear schedule**.
3. Choose a channel. Choices identify text, announcement, and voice chats.
4. Set **Clear every (hours)** for that channel, enter a reason, select On or Off,
   and click **Save clear schedule**. New forms start Off.
5. Repeat for each additional channel. For example, configure voice chat for six
   hours, one text channel for 24 hours, and an announcement channel for 168 hours.
6. Each saved schedule has its own card showing its interval, enabled state,
   next clear in UTC, and current countdown results.
7. Edit and save one card to change only that schedule. A genuine change starts
   its full new interval. Saving identical values keeps its deadline and revision.
8. To stop one channel, switch only its schedule Off and save. Other channels
   retain their timers and work.
9. To remove a schedule, expand **Delete this schedule**, enter a reason and type
   `DELETE`, then click **Delete schedule**. This cancels further batches for that
   schedule, preserves its sweep history, and leaves existing messages intact.
   A new schedule may then be created for the channel.
10. Use **View this schedule’s sweep history** to filter recent sweeps to one
    schedule. **Show all schedules** restores the combined recent history.

A channel already assigned to another nondeleted schedule is rejected, including
when that other schedule is Off. This prevents competing clocks for the same
channel. Stale forms and proofs from another schedule cannot update it. Current
staff access, sessions, native channel access, and audit writes remain enforced.
A failed save preserves submitted values for correction without changing timers.

## Clearing behavior and permissions

Each sweep removes the selected channel's unpinned history present when the
sweep starts, including staff/bot messages and messages older than two weeks.
It does not delete messages from another channel or include the channel's
threads. Messages created at or after the fixed sweep cutoff wait for its next
sweep. Unknown/nondeletable system message types are preserved.

Pinned messages observed in either the history page or the immediate lookup
before deletion are kept. Discord has no atomic delete-only-if-unpinned call;
a pin applied after the final lookup can race deletion. Pin important messages
before the sweep starts. Deleted messages cannot be restored.

Maru needs **View Channel**, **Read Message History**, **Send Messages**, and
**Manage Messages** in each selected channel. Access is checked when enabling
and before processing its message batches. Losing access pauses that channel's
sweep for retry; other schedules can continue.

Each schedule posts quiet notices about five minutes, one minute, and ten
seconds before clearing. A confirmed first warning is required before deletion.
If downtime missed its warning window, that schedule receives a fresh five-minute
countdown. An uncertain first warning is never automatically reposted and cannot
authorize deletion. Reset only that schedule by switching Off/save, then On/save.
No mentions or DMs are sent. Countdown notices are unpinned messages and are
removed with the scheduled history.

## Multiple schedules and recovery

Settings, countdown claims, run IDs, cursors, and revisions are scoped by server
and schedule ID. Changes/deletion cancel only that schedule's active sweep.
A deletion or notice already dispatched may finish before a change takes effect.

The worker polls every five seconds and selects the least recently serviced due
schedule. It processes one bounded batch of up to ten messages, then gives other
due schedules a turn. This prevents a large or permission-blocked channel from
monopolizing the worker. Network latency, Discord rate limits, and the number of
due schedules can delay notices or actual clearing beyond displayed deadlines.
The intervals remain independent; they are not a shared server-wide timer.

Sweep intentions commit before deletion. Lost deletion responses retry only the
same fixed ID range with fresh pin checks. Row locks and one-active-run-per-
schedule constraints coordinate workers and settings changes. Progress survives
restarts. Completion advances only that schedule's deadline, skipping missed
intervals rather than replaying a destructive catch-up backlog.

Settings and their audit events commit together. Audits record schedule/channel
IDs and aggregate sweep results. Chat messages, attachment bytes, and message
contents are not stored by this feature. History is retained after schedule
removal. Existing migration 018 remains part of the full migration chain.

References: [Discord messages and deletion endpoints](https://docs.discord.com/developers/resources/message),
[channel types](https://docs.discord.com/developers/resources/channel).

## Validation and live acceptance

Automated tests use isolated PostgreSQL-compatible storage and fake Discord calls.
They cover the migration of a live legacy schedule, independent deadlines,
countdown isolation, simultaneous sweeps, fair processing, per-schedule Off and
deletion, duplicate-channel rejection, stale/proof/access checks, permission
failures, preservation of pins/new messages, restart cursors, and audit rollback.
Automated tests never delete live Discord messages.

In the private test server, create two disposable text channels. Pin one message
and leave another unpinned in each. Configure separate one-hour and two-hour
schedules and verify both next deadlines. Switch one Off and verify the other's
deadline remains unchanged. Verify countdowns and clearing for the enabled one,
retention of its pin, and no changes in the other channel. Then test the second
schedule and its history filter. Keep main-server schedules Off until configured
and reviewed for the intended channels.
