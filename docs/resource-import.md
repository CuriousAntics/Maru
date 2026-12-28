# Resource import — retired

The one-time resource import and Original message link cleanup are finished. The importer has been retired from Maru's website and bot runtime.

## What remains

- Published resource forum posts, resource links, copied text, attribution, titles, tags, attachments and replies remain in Discord.
- Existing thread archive and lock settings remain as they are.
- PostgreSQL retains the import runs, every resource item and its URL, original message snapshots, forum thread IDs, duplicate index, link checks, title history and cleanup results.
- Existing audit events remain. Migration `044_retire_resource_import.sql` adds an audit entry and retirement timestamp for each import run.
- Every historical migration remains unchanged so existing databases and fresh installations can both validate their migration history.

This change performs no Discord API calls and deletes no posts, threads, channels or stored resource records. It does not remove the source archive channel; its deletion remains a separate server-management action.

## What was removed

- The Resource import navigation link, editor, preview, publication and cleanup controls.
- The importer worker, scheduler and Discord adapter.
- Import-only URL checking, metadata fetching, title refresh and cleanup code.
- Historical tests for the removed implementation; retirement tests now verify preservation and blocked entry points.

Old importer URLs return **410 Gone** with a retirement notice. Old forms cannot start scans, publish, archive, rename, clean up or delete anything. Modmail and all other Maru features remain available.

Migration 044 pauses saved importer runs and disables their publication/cleanup/recovery/title/archive/Modo/original-link job flags. It preserves their actual phase and item outcomes rather than relabeling unfinished or skipped items as successful. There are no new importer jobs, automatic link checks or recurring resource maintenance tasks.

## Apply this follow-up

1. Keep the Original message cleanup patch (migration 042) applied.
2. Apply the Modmail patch (migration 043) first.
3. Apply the resource-import retirement patch on that same branch.
4. Run the checks below, then commit, push, merge after green CI and let Railway deploy.

```powershell
npm run check
npm run build
npm run db:migrate
node --import tsx --test test/resource-import-retirement.test.ts test/modmail.test.ts test/multi-server.test.ts test/dashboard.test.ts
```

The migration refuses retirement with `RESOURCE_ARCHIVE_RESTORE_PENDING` if a prior cleanup still owes a thread its original archive state. This preserves the current deployment: finish the pending restoration with the previous version before retrying retirement. It never clears a restoration record or changes the thread merely to pass the migration.

No new environment variables or command registration are required. The removal is instance-wide, covering both configured servers.
