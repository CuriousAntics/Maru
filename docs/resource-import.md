# One-time resource channel import

The **Resource import** dashboard page scans an old text channel and prepares
one forum post per unique HTTP/HTTPS link from human messages. It is a migration
tool, not an ongoing channel mirror. Nothing is published during scanning.

The supplied channel defaults are:

- Source text channel: `208859247453143040`
- Destination forum: `1562145750744432700`

Both must belong to the server configured for this Maru instance through the
existing `DISCORD_TEST_GUILD_ID` setting. The field name also applies to a
production instance. The tool rejects other servers and wrong channel types.
For a test, enter test-server text/forum IDs instead of the defaults. Do not
switch a running instance's server configuration just to bypass this check.

## Install

1. Apply the patch to main and run `npm run check` and `npm run build`.
2. Run `npm run db:migrate` to apply `030_resource_import.sql`.
3. Run `node --import tsx --test --test-concurrency=2 test/*.test.ts`.
4. Deploy the updated bot and website. Production should apply the migration
   through its normal pre-deploy command before running the updated bot.
5. No new package, API key, slash command, or environment variable is needed.

## Discord access

Maru needs **View Channel** and **Read Message History** in the source.
In the forum, give it **View Channel**, **Read Message History**, **Send
Messages / Create Posts**, **Send Messages in Threads / Posts**, **Embed
Links**, **Attach Files**, and **Manage Threads**. Manage Threads permits
moderated tags and a complete forum history check. The bot refreshes its roles,
member record, and channel permissions during the migration.

Keep the existing **Message Content** intent enabled in both the Developer
Portal and the bot. History containing inaccessible/deleted messages cannot be
recovered. The source channel and original messages are never changed or deleted.

## Test first

1. In the test server, create a small text channel and a forum with a few of the
   intended existing tags, including Other.
2. Post two useful links as a human. Put both in one message with descriptive
   text. Repeat one URL in a second message.
3. Put one of those links in an existing forum post or reply.
4. Sign in to the website as an Admin or a Mod with full access. Ordinary Mods
   can inspect imports but cannot start, edit, or publish them.
5. Open **Resource import**. Enter the test channels and choose **Scan and build
   preview**. This only queues reading; it does not post anything.
6. Use **Refresh progress** periodically. The stages are `forum-list`,
   `forum-messages`, `source`, then `review`. Scanning reads complete message
   history in batches and saves its pagination cursors.
7. In the preview, confirm the existing forum link is marked `duplicate` and
   the other link appears once. Check **All results** for duplicates/skipped
   items. The review list has 25 resources per page.
8. Edit the remaining resource's title and tags. Choose **Save and approve**.
9. Type `IMPORT`, then choose **Publish approved posts**. The tool refreshes the
   entire forum index again before it begins posting.
10. Refresh until the item is `sent`. Follow **View forum post** and verify the
    resource URL, title, tags, contributor, original text, date, and source link.
11. Run publication again. It must not create another post for the same item.

## Run the real migration

1. Use a Maru instance already configured for the server containing both channels.
2. Give Maru the permissions above and verify the destination's existing tags.
3. Open **Resource import** and use the supplied source and destination IDs.
4. Click **Scan and build preview**. The importer indexes active and public
   archived forum threads, reading their full message history, including replies,
   then scans the entire source channel. Bot/webhook source posts are ignored.
5. Wait for `review`. No date range or silent page limit truncates the history.
   The source snapshot begins with its first read; messages posted afterward
   are outside the one-time snapshot.
6. Review suggested titles and tags. **Save and approve** stores your changes.
   **Skip** permanently excludes that resource from automatic publication.
7. Use the preview to skip alternate URLs that lead to resources already included.
8. Ask staff/members to pause manual posting, editing, and reorganizing of the
   destination forum until the final index and publication finish. An independent
   Discord client can otherwise race the importer's duplicate snapshot.
9. Publish one approved item first, and inspect its resulting forum post.
10. Once satisfied, approve the remaining resources individually, then use
    **Publish approved posts**; or, after reviewing the remaining suggestions,
    type `IMPORT` and choose **Approve remaining suggestions and publish**.
    This bulk option approves pending items across all preview pages.
11. Refresh progress to see sent, duplicate, failed, skipped, and unconfirmed
    counts. Maru creates at most one post every five seconds, with one importer
    active per server. The worker obeys readiness and stops safely on errors.
12. Keep the source channel available if you want the original-message links to
    continue working. You can make it read-only separately in Discord.

## Titles, tags, and preserved information

Titles use the matching Discord link-preview title when present, then nearby
message text or a readable URL path. The tool does not fetch arbitrary external
sites, follow redirects, test whether links still work, or send content to an AI
service. A missing preview can produce a rough title that needs editing.

Tag suggestions use the URL, saved preview, and original message text. They
match only existing tag names: Blender, Unreal, Unity, Substance Designer,
Substance Painter, Zbrush, 3D Coat, Maya, Hardware, Models, Materials, Plugins,
Tutorials, References, Workflow, Talks, Houdini, and Article. Unclassified links
use an existing Other tag. No tags are created. Up to five tags can be applied
to a post. Suggestions are heuristics; staff review determines the final tags.

Posts are authored by Maru, with the contributor's display name and username
as supplied by Discord at scan time, user ID, source date, and original-message
link in the post. The complete original text is included in an embed; text
over 4,000 characters is preserved in `original-message.txt` instead. Member,
role, @here, and @everyone mentions do not notify anyone. Attachments and
messages with no HTTP/HTTPS text links are not migrated as separate resources.

When the same normalized URL appears more than once in the source, the earliest
available human contribution supplies the preserved context and credit. Each
distinct link from that message still gets its own post. An imported post's
original-context text is not treated as additional imported resource URLs.

## Duplicate handling and recovery

Duplicate matching normalizes HTTP/HTTPS, www hostnames, trailing slashes,
ordinary fragments, common tracking parameters, query order, Twitter/X hosts,
and common YouTube video URL variants. Meaningful query parameters and hash
routes remain distinct. Different URL shorteners, redirects, mirrors, and
unrecognized aliases can still identify the same resource; review catches those.

The database prevents repeated items for a channel pair, and repeating **Scan**
with the same pair opens its existing import. Sent items are never automatically
sent again. A fresh forum scan is mandatory before each publication batch.

- **Pause** stops further work. A Discord create request already in flight may
  still finish. **Resume** continues saved scanning or approved work.
- A read/database failure pauses without advancing an uncommitted cursor.
  Check permissions/connectivity, then resume. A stale edit requires reload.
- A failed post stops the batch. Check the affected item's error, correct its
  title/tags/permissions, and save/approve it before publishing again. Wait
  before retrying a rate-limited request.
- An uncertain create or interrupted outcome save is marked `unknown` and
  pauses publication. It is never automatically re-sent.
- Inspect Discord, then choose **Recheck forum for duplicates / unconfirmed
  posts**. A complete new index recognizes a matching import marker and records
  the existing post as sent. A pre-existing resource URL is marked duplicate.
- If an unknown item cannot be found, it remains blocked. After inspecting
  Discord, **Skip unconfirmed item** permanently excludes it and permits the
  rest of the batch to continue. It does not retry or delete any Discord post.
- If the forum reaches Discord's active-thread limit, pause and manage old
  threads in Discord, then review the failed item. The importer does not archive
  or delete other people's threads automatically.

Scan checkpoints, source text, reviewed titles/tags, publication claims, and
results persist in PostgreSQL. Existing audit events record staff actions and
dispatch/results using IDs, without duplicating source message text in the
audit trail. Keep the import records after completion to retain deduplication
and avoid repeating a migration accidentally.

## Link availability before publication

Every approved resource receives a fresh availability check immediately before
Maru claims and creates its forum post. This also applies to approvals saved
before this update. Paused imports stay paused; previously sent posts, original
messages, scan cursors, titles, tags, and duplicate records are preserved.

- A successful HTTP 2xx response allows publication. Redirects on the original website/source are followed
  for up to five hops; the original resource URL is retained in the forum post.
- HTTP 404/410 automatically marks the resource **skipped — broken link**,
  without staff review. YouTube video links also require
  a successful public oEmbed response, since a watch page can return 200 for an
  unavailable video. This uses no YouTube API key or extra credentials.
- Access restrictions (including 401/403), rate limits, server errors, DNS/TLS
  errors, timeouts, and unsafe destinations are **held for review**. They are not
  declared permanently dead and are not posted.
- Broken resources use the existing `skipped` status, are excluded from **Needs
  review**, and count under `skipped` in progress. Their reason and check time
  remain available under **All results**. Uncertain links use `failed`, remain
  under **Needs review**, and display their reason, HTTP status when available,
  and check time. No action is required for automatically skipped broken links.
- Other approved links continue. A `completed` batch may therefore still contain
  held or broken items. **Approve remaining suggestions and publish** approves
  only `pending` items and cannot bypass a failed link check.
- To retry a held item, inspect it manually, use **Save and approve**, and then
  **Publish approved posts**. Every retry checks again; approval never overrides
  availability. Use **Skip** to exclude it permanently from publication.

The check is a lightweight public HTTP request. It cannot guarantee that a page
still contains the intended resource, detect every “not found” page returning
HTTP 200, or prove that a download or JavaScript application works. A site may
work in your signed-in browser while blocking Maru; that result remains held.
Checks send no Discord token, user cookies, authorization headers, or referrer.
Availability checks inspect response headers; title-enabled checks may read a
bounded metadata body as described below. They do not download full files or
execute page content. A total 12-second deadline includes DNS and redirects.
Only standard public HTTP/HTTPS destinations are permitted; private/reserved
addresses and ports are blocked at every hop, and DNS results are pinned to the
connection to prevent redirect or DNS rebinding access to internal services.

### Resume an existing paused import (including a partly published batch)

1. Keep the import paused while applying this update and migration
   `033_resource_link_checks.sql` and deploying the new code.
2. Open the same server and saved import. Verify the previous sent count and
   paused state. Do not start over or delete its database records.
3. Click **Resume** if it was paused during publication. Remaining approvals are
   checked as they are processed; publication does not recheck or resend sent items.
4. Use **Refresh progress**. Broken links are skipped automatically. Inspect `failed` items
   in **Needs review** only for uncertain checks. Resuming does not reapprove these items automatically.
5. Review any held links and retry or skip them as described above. Publication does not edit or delete existing posts; the separate cleanup
   control described below can remove off-source imported posts.

## Keep redirects on the original source

Approved links are now skipped automatically when an HTTP redirect leaves their
original website/source. Each hop is checked before requesting that destination;
a redirect cannot pass through an unrelated site and return to the original.

- Hostnames must match after case, trailing-dot, and `www.` normalization.
- Known YouTube aliases (`youtu.be`, `youtube.com`, `www.youtube.com`, and
  `m.youtube.com`) are allowed only when a video link keeps the same video ID.
- Different domains and other subdomains are not assumed to have common ownership.
  General URL shorteners and renamed domains therefore skip automatically unless
  an explicit source alias is supported. No staff review is needed for these skips.
- This does not detect domain resale, unrelated content served at the same URL,
  JavaScript navigation, or HTML meta-refresh navigation. It checks HTTP redirects.

### Remove already imported off-source redirects

1. Deploy this update and migration `034_resource_source_cleanup.sql` while the
   existing import remains paused. Migration does not start cleanup or publish.
2. In the same saved import, click **Check sent posts and remove off-source
   redirects**. It checks only `sent` items recorded by this import in this server.
3. Refresh progress to see cleanup `pending`, `kept`, `removed`, `held`, or `failed`
   counts. A confirmed off-source redirect is removed automatically, with no
   per-item approval. Original source-channel messages stay intact.
4. Cleanup verifies the saved thread's server, destination forum, bot owner,
   starter-message author, exact original URL, and unique import marker before
   deletion. Posts with replies are preserved. Manually posted forum resources
   and other import/server records are never queued for deletion.
5. HTTP errors, timeouts, dead links, and access restrictions alone do not authorize
   deletion of an already sent post. Those are held. Ownership failures, replies,
   or unconfirmed deletion outcomes are recorded without claiming a deletion.
6. **Pause** stops cleanup as well as publishing. A request already in flight can
   finish. Cleanup resumes after a process restart using its durable saved queue;
   a claimed deletion rechecks the same immutable thread ID and requires a fresh
   off-source result before another delete request. A missing thread
   is reconciled as removed instead of deleting a different post.
7. Cleanup finishes with publication still paused. When ready, type `IMPORT` and
   choose **Publish approved posts** to reindex duplicates and process remaining
   approvals with the new source filter. `Resume` only continues an active phase;
   it does not start publication from `review` or `completed`.

Removed posts retain their original context, thread ID and cleanup result in
**All results**, with status `skipped`. They are excluded from future automatic
publication and from **Needs review**. Deleting a Discord forum post is permanent;
the cleanup button starts these deletions directly, rather than a review queue.

## Gumroad storefront redirects and source recovery

Legacy links such as `gumroad.com/l/MonserMash_Tails_01` legitimately redirect to
`mdunnam.gumroad.com/l/MonserMash_Tails_01`. These are the same product/source.
Maru now permits a move between Gumroad's main host and a single creator
storefront only when the exact `/l/product` slug is unchanged. Moves to another
product, a homepage, a different creator from an existing creator URL, or a
lookalike domain remain blocked. Normal HTTP availability checks still apply.

Earlier versions could incorrectly skip these links or remove their imported
posts. The saved import context is retained and can be recovered:

1. Keep the import paused while deploying migration
   `035_resource_source_recovery.sql` and the matching code. Installation does
   not send, delete, recover, or resume anything automatically.
2. Choose **Recover valid links skipped by source checking** on the saved import.
   This queues only automatic `LINK_SOURCE` skips, plus already sent posts with
   held/failed cleanup outcomes. Manual skips, ordinary broken links, unconfirmed
   original publication attempts, and unrelated imports/servers are not queued.
3. Refresh until **checking source recovery** disappears and recovery `pending`
   reaches zero. `ready` means a fresh check passed and the item is approved for
   publication; `kept` means a valid already sent post was verified still present.
   `held` means the URL or existing post could not be verified and stays unchanged.
4. Already sent candidates are checked for presence and original ownership using
   a read-only operation, with deletion disabled. A valid post proven missing
   after an unconfirmed cleanup is queued for recovery; an existing valid post
   is kept without reposting it. A failed ownership or presence check never
   authorizes publication or deletion.
5. Publication stays paused. Type `IMPORT` and choose **Publish approved posts**
   when recovery finishes. The normal mandatory forum duplicate reindex runs
   first, followed by another fresh link check before each restored post. There
   is no blind resend. Titles, tags, attribution, and original text are retained.
6. Pause stops recovery. Progress survives a process restart. Audit failure rolls
   back recovery changes, and staff access and server-bound proofs are rechecked.

A recovered removed post is recreated as a new forum post when published; the
old Discord thread ID cannot be restored. Historical cleanup audit records stay
available. Neither recovery nor this exception allows unrelated redirects.

## Correct resource titles (including existing forum posts)

New publications now look up the resource's current page metadata instead of
relying only on old Discord previews, surrounding message text, or URL fragments.
Cubebrush product headings, Open Graph/Twitter titles, document titles, and public
YouTube video metadata are used when available. For example, the Cubebrush URL
`https://cubebrush.co/pavlovich/products/ejf2tq` resolves to **ZBrush 4R8 What's New!**
rather than its URL product ID or surrounding chat text. Titles fit Discord's
100-character limit; simple HTML entities are decoded and marketplace suffixes
are removed where supported. No title is invented when reliable metadata is absent.

After deploying migrations `035` and `036` and the combined patch:

1. Keep the existing import paused. First run **Recover valid links skipped by
   source checking**, then wait for its queue to finish as described above.
2. Click **Refresh resource titles (including sent posts)**. This queues current
   `pending`, `approved`, `failed`, and `sent` resources that have automatic titles.
   Skipped, duplicate, and uncertain/sending original publications are excluded.
3. Use **Refresh progress**. Title results include `updated`, `unchanged`,
   `unavailable`, `missing`, `manual`, or `failed`. A missing or unreliable page
   title leaves the existing title intact. This queue is processed in saved
   batches, and publication stays paused throughout it.
4. Unpublished resources have only their saved title changed; their approval or
   failure status, tags, attribution, original message text, and files are preserved.
5. Existing posts are renamed in place, preserving their thread IDs, replies,
   starter messages, attachments, and tags. Maru verifies the stored server,
   forum, bot owner, starter author, original URL, and unique import marker first.
   It sends only the thread `name` field. It never recreates a missing post here.
6. Titles edited through Maru are protected. Historical item-edit audits are used
   to preserve old reviewed titles conservatively, including old tag-only reviews
   that cannot be distinguished from title edits. Future tag-only changes do not
   mark a title manual. A Discord title that differs from Maru's saved title is
   treated as a manual edit and preserved instead of overwritten.
7. Pause stops the title queue. Progress survives a restart, and an interrupted
   rename checks whether the desired title is already present before retrying.
   Staff permissions and pause status are rechecked immediately before writes.
8. When queues finish, type `IMPORT` and choose **Publish approved posts**. That
   still runs the forum duplicate check and fresh source/availability checks.
   Unpublished automatic titles are refreshed again just before publication.

Metadata reads use the same public-address pinning, source redirect checks,
redirect limits, and overall timeout as link checks. At most 256 KiB is read;
only HTML/XHTML or the known public YouTube oEmbed JSON title is parsed. No scripts
run, no page assets are fetched, and no user or Discord credentials are sent.
Compressed/unsupported responses, login/challenge pages, and unavailable metadata
leave titles unchanged. JavaScript-only sites and inaccurate publisher metadata
cannot always yield an accurate automatic title.

## Resume an interrupted background job

Operational errors previously discarded which background task was running. With
migration `037_resource_job_resume.sql`, paused imports with pending title,
cleanup, or recovery work retain that task identity. The migration records the
intent only: it does not activate a job or start publishing. Existing item states,
scan cursors, sent posts, and completed title results are preserved.

- **Resume title refresh**, **Resume source recovery**, or **Resume sent-post
  cleanup** continues only that saved queue. Publication remains paused.
- Resume does not reset or requeue completed entries. In particular, a stopped
  title refresh with 5,532 pending and 249 completed entries keeps those counts
  and continues the pending/sending title entries.
- The separate **Refresh resource titles** button intentionally starts a fresh
  title pass; use the named Resume button to continue an interrupted pass.
- When a background task completes, its saved mode clears and publication is
  still paused. Type `IMPORT` and use **Publish approved posts** when ready.
- Known temporary Discord rate limits, service interruptions, database timeouts,
  connection failures, or transaction contention receive up to three consecutive
  automatic retries. The delay is at least 30/60/90 seconds and respects a longer
  Discord retry/reset delay. Successful progress clears the retry budget.
- Permission loss, staff-access loss, schema problems, and unexpected errors stop
  the task immediately. Exhausted temporary retries also stop; the queue remains
  resumable. Manual Pause wins over an in-flight retry and prevents reactivation.
- These background-task retries are separate from read-only scan retries below.
  Publication attempts with uncertain delivery retain the existing no-blind-resend
  protections.
- An interrupted title change checks the same thread and desired title before
  writing again. Cleanup retries reverify the same saved thread and fresh
  off-source result; recovery remains read-only until explicit publication.

The website now distinguishes rate limits, database contention/timeouts/schema
problems, service connection failures, and unexpected worker errors. Railway
logs include the guild/import IDs, task, stage, and a fixed diagnostic category;
they omit raw error messages, resource URLs, bot credentials, provider response
bodies, and database connection strings. A rate-limit label is shown only when
that error is actually observed, not inferred from stalled counts.

For an existing paused title refresh showing the old generic error, deploy this
update, reload the saved import, and use **Resume title refresh**. Do not start a
fresh pass or publish just to resume pending title work. If it stops again, send
the new diagnostic notice and matching `Resource import` log line.


## Forum scan rate-limit recovery

The forum duplicate scan now schedules its own retries for `forum-list`,
`forum-messages`, and initial `source` history reads. Previously, the saved
background-task retries did not cover these stages, so a normal Discord rate
limit paused the import until a moderator clicked Resume again.

- Discord rate limits leave the scan active, waiting until its persisted
  `next_at` delay expires. Native discord.js millisecond retry/reset delays and
  raw Discord 429 `retry_after` seconds are respected. Repeated rate limits keep
  waiting automatically rather than exhausting the three-error budget.
- Each successful scan batch is spaced by at least five seconds. This is local
  pacing, not an assumption about Discord's rate limits; provider delays still
  take precedence when a request is rejected.
- The scan resumes its last committed thread/message cursor, including after a
  process restart. It does not clear the index, rescan completed threads, reset
  title results, or change approved/sent items during the wait.
- The website shows **waiting to retry** and explains that Resume is unnecessary
  during a scheduled wait. During `forum-messages`, it also shows the number of
  completed threads out of those collected for this duplicate check. A thread
  counts as completed only after all its message pages are read. Publication
  totals can stay unchanged while this check progresses.
- Known network/database interruptions get up to three consecutive scan retries,
  with a minimum 30/60/90-second delay. Successful progress clears the budget.
  Permission/staff-access failures, invalid pages, schema errors and unexpected
  errors still pause for investigation. Manual Pause prevents automatic retries,
  including when it happens during an in-flight request.
- Automatic scan retries may finish the duplicate check and continue an already
  explicitly requested publication batch. They never turn a preview-only scan
  into publication. Forum creation attempts and uncertain delivery retain their
  existing protections; this change does not blindly resend a create request.

For an existing import paused at `forum-messages` with **Discord rate-limited an
API request**, deploy this update and click **Resume** once. Subsequent scan rate
limits wait automatically. Use **Refresh progress** to observe the thread count;
do not restart the scan, start a new title pass, or re-publish the batch just to
recover a rate-limit wait. No new environment variables or migration are needed.

## Archive imported posts to free active-thread capacity

Discord limits active threads across the server. Resource forum posts are threads,
so importing many active posts can prevent members from creating other threads.
Archiving preserves the post rather than deleting it. See Discord's
[thread documentation](https://docs.discord.com/developers/topics/threads#active--archived-threads).

Apply migrations `038_resource_post_archiving.sql` and
`039_resource_platform_exclusions.sql` and `040_resource_modo_exclusion.sql`
through the usual migration workflow.
Deployment queues existing confirmed sent posts for archiving, but does not
activate a paused import, publish resources, or call Discord from a migration.

1. Keep the saved import paused. Select **Archive imported resource posts**.
   This works even while an unrelated publication remains `unknown`.
2. The **Post archiving** counts show pending, archiving, archived, missing, or
   held posts. One saved post is handled per worker batch, spaced by five seconds;
   capacity becomes available gradually as active posts are archived.
3. The job verifies the saved guild, forum, exact thread ID, bot owner, bot starter
   message, exact resource URL, and item-specific import marker. It sends only
   `archived: true`. Names, tags, content, attribution, replies, attachments and
   existing lock settings are preserved. Member-created or unverifiable posts
   are left unchanged. Missing posts are recorded and never recreated by archiving.
4. Pause stops the queue. **Resume post archiving** continues it. Temporary
   Discord/network/database failures use the saved retry delay and existing
   bounded background retry policy. Permanent failures stop with a diagnostic.
   Lost PATCH responses or outcome-save failures reconcile the same thread ID
   before another idempotent archive; no post creation is retried by this job.
5. When the archive pass finishes, publication remains paused. Recheck the forum
   for any existing unknown publication. If it stays unknown, inspect that item
   and Discord before explicitly skipping it. Never guess that a post was not sent.
6. Once unknown entries are resolved, type `IMPORT` and **Publish approved posts**.
   The existing forum duplicate check still applies. Every newly confirmed post
   is checked against the six-month original-date policy below. Eligible pending
   imports are archived before another create is attempted; recent ones are skipped. This automatic step also drains old pending
   imports if publication is resumed without a separate archive pass.

A confirmed Discord `160006`/`160007` capacity rejection now has a specific
**THREAD_CAPACITY** notice and leaves the item approved, since Discord explicitly
rejected its creation. It pauses publication rather than inventing an uncertain
sent post. Other unknown delivery outcomes retain the no-blind-resend protections.

Archiving is limited to this import's saved confirmed posts. It does not prune
member discussions, delete resources, remove locks, or permanently reserve server
capacity. Members can reopen unlocked posts through later activity; Maru does not
continuously close their discussions. Run the archive pass again if needed.

## Excluded resource platforms

Facebook, Twitch and ArtStation links are skipped automatically without review.
The policy covers their exact domains and subdomains, including mobile Facebook,
Twitch clips, and artist ArtStation subdomains; `fb.watch` and `fb.com` are also
excluded. Lookalike domains and URLs that merely mention a platform in a path or
query are not treated as platform links.

Migration 039 changes existing pending, approved and failed platform links to
`skipped` with `LINK_PLATFORM`, preserving their other saved information. New
source scans apply the same policy. A dispatch-time check also prevents an old
or manually re-approved platform link from being sent, before any link-check
network request or forum create. Bulk approval never reactivates skipped items.
Already published posts are preserved and eligible for archiving. Unknown
publication outcomes are left for duplicate reconciliation, not silently skipped.
Existing off-source redirect checks continue to reject external shorteners that
redirect to a different source.


## Remove Modo resources created by this importer

Modo is excluded by an explicit whole-word match in the saved title or resource
URL, including version forms such as `Modo17` and `Modo 16.1`. URL percent escapes
are decoded for matching at runtime. Original message text alone is not a removal
criterion, and `Komodo` does not match. A newly fetched Modo page title is also
excluded before an unpublished post can be created. Migration 040 marks existing
pending/approved/failed matching entries skipped with `LINK_MODO`; sent and unknown
outcomes are preserved until the separate removal/reconciliation steps.

While paused, select **Remove imported Modo posts (including replies)**. This
queues only matching, confirmed `sent` entries saved by this import. It does not
scan the server for arbitrary Modo discussions. Deployment does not start deletion.

Before each deletion, Maru verifies the guild, destination forum, exact saved
thread ID, bot owner, bot-authored starter, absence of webhook authorship, exact
resource URL and item-specific import marker. It also checks that the fresh
Discord title or saved URL still matches Modo. A renamed post that no longer
matches is kept. An unverifiable post is held without deletion.

For these specifically authorized Modo imports, deletion removes the entire
thread, including its replies, even when members have participated. It never
selects member-created threads or other Maru messages outside this import.
Contents cannot be recovered by Discord after deletion. Non-Maru/non-import
ownership never authorizes a delete; no exception is made for a matching title.

The **Modo removal** counts show pending/removing/removed/held/kept. A missing
thread is reconciled as removed; it is never recreated. A durable removing claim
and pre-dispatch audit survive lost responses and save failures. **Pause** stops
the queue, and **Resume Modo removal** retries the same remaining saved threads.
Staff grants and job revision are rechecked immediately before each DELETE.
Temporary failures use the existing background retry policy; permanent failures
pause with a diagnostic. Publication remains paused throughout and afterward.

Recommended order for the current full server:

1. Run **Remove imported Modo posts (including replies)** and wait for completion.
2. Run **Archive imported resource posts** to free further active-thread capacity.
3. Recheck the forum for duplicates and the existing unknown publication.
4. Resolve any still-unknown outcome explicitly, then use **Publish approved posts**.
   Future Facebook, Twitch, ArtStation and matching Modo resources stay skipped.


## Keep the last six months of resources active

Migration `041_resource_archive_age.sql` changes future archive attempts to use
an age cutoff. A resource is archived only when its **original source message**
was shared more than six calendar months before the attempt. The newly created
forum post date is not used. Dates are compared as instants in UTC, with calendar
month subtraction and end-of-month clamping (for example, August 31 minus six
months is February 28, or February 29 in a leap year). Exactly-on-cutoff and future
source timestamps are protected from archiving.

This policy applies to both automatic post-publication archiving and the manual
**Archive imported resource posts** pass, including pending work resumed after
deployment. Recent entries are marked `recent` with `ARCHIVE_RECENT`; they do not
block remaining publication or get retried on every worker tick. Unverifiable
dates are held with `ARCHIVE_DATE`, rather than guessed old enough to archive.

The change never unarchives a post. Previously archived posts remain archived,
even when their original resource dates fall within six months. A `recent` result
means this archive attempt was skipped; it does not assert that a previously
archived post has been reopened. The migration changes only allowed state values,
preserving saved jobs, existing archives, publication totals and unknown outcomes.

As time passes, running the manual archive pass again re-evaluates original dates
against the current cutoff. This patch does not add a daily archive sweep after
an import is complete. The six-month exception also does not prevent Discord's
own inactivity archiving or a moderator from archiving a post.

Recent imported posts that remain active still consume server thread capacity.
Capacity rejections continue to pause publication safely. Platform/Modo exclusion,
Modo removal, duplicate detection and link checking are unaffected by this rule.


## Locate an unconfirmed publication

When an item has an unknown delivery outcome, **Import progress** now links
straight to **Review unconfirmed publications (count)**. This opens the
**Unconfirmed only** preview, with the affected title, URL, original message,
and existing **Skip unconfirmed item** control. The normal **Needs review** view
also puts unknown outcomes first, ahead of approved and pending resources.
Pagination and item-action redirects retain the selected view.

Finding an item does not resolve its delivery outcome. Recheck the forum and
inspect Discord before deciding to skip. Skipping excludes that one item from
future publication and does not delete a possibly existing Discord post. The
preview change does not automatically skip, resend, approve, or mark anything
sent; the original no-blind-resend behavior and access checks remain in force.
No migration or environment variable changes are needed.


## Bulk approve suggestions and retry held link reviews

Use **Approve all suggestions and retry held links** to approve pending suggestions
and requeue only failed entries with `LINK_REVIEW`. The operation preserves their
titles, tags, manual-title flags and earlier check details. Each requeued link
still gets a fresh availability/source/exclusion check before a post is created;
if verification is still inconclusive, it returns to held status for that attempt.

This action does not clear the forum index or reset scan cursors, thread progress,
publication intent, pause state, current errors or retry timers. An active batch
can include the new approvals after its current work; a paused or preview-only
batch still requires the normal publish control to start publication. A read-only
page in flight may be re-read safely after approval changes the run revision.

Sent, skipped, unknown and other failure categories are unchanged. An unconfirmed
publication still blocks publishing until resolved. Source scanning must have
completed, background cleanup/title/archive/removal jobs must be stopped, and
normal Admin/full-access checks, CSRF proof and revision checks apply. If a forum
create is already in flight, the action returns Busy without changing anything;
wait for that request to settle and retry. The approval has an audit event and
makes no Discord API create call itself. No migration or new variables are needed.

## Remove Original message jump links after the import finishes

Use **Remove Original message links** after publication is complete and there are
no pending, approved, sending or unknown entries. Failed/held links that were never
published do not have forum posts to edit. The action starts a saved, paused
maintenance job over confirmed `sent` posts only. It never starts automatically
on deployment. Migration `042_resource_original_links.sql` adds its checkpoints.

The job removes only the **Original message** field from Maru's marked attribution
embed when its value exactly matches that item's saved guild/source/message jump
link. It preserves the resource URL, copied source text, author attribution,
original date, import marker, other rich embeds, attachments, components, replies,
title and forum tags. An already-cleaned post is unchanged; a missing starter or
thread is recorded rather than recreated. Unexpected ownership, edited jump-link
fields or non-rich embed structures are held without reconstructing their content.

Every mutation verifies the saved server, destination forum, exact thread and
starter IDs, thread owner, starter author, absence of webhook authorship, exact
resource URL and import marker. Only Maru's saved imported posts are selected.
The source channel itself is not needed for this job: forum permissions and the
saved item metadata suffice, including if the source was already deleted.

Archived posts require special handling because Discord can reject message edits
in archived threads. Before temporarily opening one, Maru records a durable
obligation to restore its archive state. The next worker step restores that same
thread before any more importer mutations. Threads that started active stay
active; threads that started archived are returned to archived. Lock settings
are never changed. Only one pending restoration is processed at a time.

**Pause** stops further content edits. Restoration of a thread already opened by
this job still completes as a compensating action, even if the requesting staff
member subsequently loses access. Restoration independently rechecks Maru's
ownership and import marker. If restoration fails, the saved retry delay is
respected and other importer work remains blocked rather than accumulating open
threads. The dashboard links directly to the affected thread. Fix the indicated
permissions/capacity problem before continuing if intervention is needed.

**Resume Original message cleanup** continues the saved queue. An interrupted
edit reads the same starter again; it does not create a message or repeat an
already-completed field removal. Temporary failures use the existing bounded
job retry policy. Missing posts and changed/unverified content remain recorded.
No raw URLs, tokens or response bodies are written to diagnostic logs.

Wait until the job finishes, archive restoration is no longer pending, and the
**Original message cleanup** counts are checked. `updated` and `unchanged` posts
have been verified; inspect `held` entries and any `missing` results before
considering source-channel deletion. Keeping the source until this verification
is recommended, even though the cleanup can run without it. This action does not
delete the source channel or remove the saved source metadata from the database.
