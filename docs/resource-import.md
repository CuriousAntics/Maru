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
