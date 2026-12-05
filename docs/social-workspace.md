# Social media workspace

This patch adds **Social workspace** to Maru's staff website at `/social-workspace`.
It is a preparation area for social posts while account access is unavailable.
It requires no social credentials and does not call social provider APIs.

## What staff can do

- Create and reopen a shared draft with an internal title.
- Select X, Bluesky, LinkedIn personal profiles, and/or Instagram.
- Keep a separate caption for each platform. Unchecking a platform preserves its text.
- See live text previews while typing; selected platforms control which cards appear.
- Upload up to four JPEG/PNG images, 5 MiB each; preview images and add descriptions.
- Keep staff notes separate from public caption previews.
- Record a proposed schedule with a timezone for that draft: once, fixed interval,
  selected weekdays, or monthly date. The timezone initially follows the browser.
- Archive and restore drafts using the status control; filter Drafts, Archived, or All.
- Permanently delete a draft and its images after typing `DELETE`.

**No publishing, account connection, or delivery scheduling is implemented by this
patch.** All four platforms show **Account not connected**. Saving a planned time
stores a plan only: it does not create a worker, delivery job, or Discord message.
The page makes this explicit even after a successful save. Existing Twitch/YouTube
alerts and Discord announcement schedules continue through their existing modules.

This is an approximate content preview, not an exact rendering of a social feed.
Character counts describe the draft text; they are not provider-specific weighted
length validation. Each caption can store up to 4,000 characters. Real publishing
will need platform validation and account authorization in a later patch. Instagram
will require supported media. Video upload, carousels as a publishing format,
social post monitoring, OAuth flows, token storage, and cross-post delivery are deferred.

## Access and storage

Admins and Mods granted full access can create, update, archive, restore, and delete.
Ordinary Mods can view drafts and their private images. Every image request goes
through dashboard session and current Discord staff-access checks. Public viewers
cannot retrieve draft images, and another server cannot access them by guessing IDs.

Mutation checks include current session/full access, same-origin form submission,
session-scoped CSRF proofs, strict fields, and optimistic revision checks. Concurrent
staff edits cannot silently overwrite a saved revision. If a conflict occurs, copy
unsaved text, then reload the saved version before applying changes.

Captions and notes are escaped as text, including in previews. Preview scripts use
`textContent`; they do not interpolate draft text into HTML or script source.
The social page alone permits same-origin and local blob images in its content
security policy. Remote image URLs, HTML, SVG and other file formats are not accepted.
Raster headers/dimensions are checked, with a 40-million-pixel bound per image.
Full image decoding and platform-specific media conversion are not included; malformed
image data can still fail to display. Uploaded filenames are never used as HTTP headers.

Drafts, captions, notes, planned schedules and image bytes live in PostgreSQL.
There are up to 200 saved drafts per server, including archived drafts, with 50 per
list page. Direct editing of older drafts works independently of the current page.
Deletion cascades to image rows. Audit events retain only draft IDs, revisions,
platforms, state, image count and whether a plan exists, rather than draft content.
The audit and draft/media writes commit in one transaction.

Do not paste app passwords or API keys into captions or notes. There are no credential
inputs in this patch. Social account setup can wait until the owner has access.

## Install

Apply to main after stream-alerts PR #37 (base commit `25a05cc`). No new packages,
environment variables, bot intents, slash commands, or worker are needed.

```powershell
git apply --check .\Patches\maru-social-workspace.patch
git apply .\Patches\maru-social-workspace.patch
npm run check
npm run build
npm run db:migrate
node --import tsx --test --test-concurrency=2 test/*.test.ts
```

Migration `027_social_workspace.sql` adds `social_drafts` and `social_draft_media`.
Run the migration on the database this instance uses before starting the new code.
Railway should continue to use its existing pre-deploy migration command. A successful
local migration does not migrate a separate Railway database.

New files: the migration, this document, `src/social-workspace.ts`,
`src/social-workspace-web.ts`, and `test/social-workspace.test.ts`.
Existing changes: dashboard routes/image policy, website navigation, and the CI test list.

## Website acceptance checks

1. Open Social workspace from navigation and confirm every connection is unavailable.
2. Create a draft with different text for each selected platform and staff notes.
   Change caption text before saving and confirm previews update. Save, reopen, and
   verify all captions, selections and notes remain.
3. Uncheck a platform, save, re-check it, and confirm its earlier caption remains.
4. Upload two images and save. Add distinct descriptions and save again. Confirm
   image order and descriptions remain. Uncheck one image and save to remove it.
5. Save a planned time using a timezone different from another moderator's timezone.
   Reopen it and verify the saved timezone and local time remain. Confirm the page
   says the plan does not schedule delivery.
6. Save while scrolled down and confirm the existing scroll-retention behavior remains.
7. Open one draft in two tabs. Save in the first, then save in the second. The second
   must display a conflict instead of replacing the first tab's changes.
8. Archive a draft and find it under Archived; restore it by saving status Draft.
9. Delete a disposable draft with `DELETE`; its image URLs should become unavailable.
10. An ordinary Mod can view but cannot save/delete. Sign out and confirm saved image
    URLs require authentication. No step in these checks publishes a social post.

Automated checks cover storage, plans, image order/ownership, permissions, CSRF,
conflicts, rollback/audit behavior, raster constraints, private image responses,
caption escaping, validation recovery, deletion, limits, and pagination. Live browser
layout and the acceptance checks above should be verified after deployment.
