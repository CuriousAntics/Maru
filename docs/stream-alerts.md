# Twitch live and YouTube upload alerts

This increment adds **Stream alerts** to the staff website. It watches accounts configured by staff; members do not connect their own accounts. It implements automatic Discord notifications for Twitch going live and new public YouTube uploads. Social post monitoring and publishing to X, Bluesky, LinkedIn personal profiles and Instagram professional accounts remain later increments.

## Configure on the website

Admins and Mods with full access can create, edit, switch Off or delete an alert. Ordinary Mods can view settings and delivery results. Every new alert starts **Off**. Each alert has:

- Provider and watched account: Twitch username/profile URL, or YouTube @handle, channel ID or matching channel URL.
- Discord destination, editable message template and optional notification roles, @everyone and @here.
- Check interval: Twitch 1–60 minutes (default 1), YouTube 5–60 minutes (default 10).
- Provider setup status, baseline status, last/next check in UTC, safe provider error text, and recent Discord delivery results.

Templates support `{account}`, `{title}`, `{url}` and `{game}` (Twitch category; empty for YouTube). Include `{url}`. Defaults are:

```text
🔴 {account} is live on Twitch!
{title}
{url}

📺 New YouTube upload from {account}:
{title}
{url}
```

Provider names, titles and categories are inserted as literal escaped text, not additional template syntax or extra mentions. Only selected roles/everyone/here can notify; typed user mentions cannot ping users. Use up to 20 distinct roles. Completed content must fit Discord's 2,000-character limit. Metadata lengths are bounded, and template validation accounts for their maximum lengths. Preview and Save do not send test notifications.

Saving an enabled alert resolves the account through its official API and verifies the destination and notification permissions. Missing/unavailable channels are shown explicitly rather than silently replaced. Off alerts can be configured without credentials. Invalid saves preserve entered text and channel choices. Stale revisions, revoked access, expired sessions, forged proofs, duplicate fields and cross-origin requests are rejected. A genuine settings change cancels pending notifications; a settings change waits while a notification is Sending. An already dispatched send may finish.

## Baseline, detection and deduplication

The **first successful check after enabling or re-enabling** establishes a baseline. Existing uploads and a currently live Twitch stream are recorded without posting. Wait until the page says **Baseline ready**, then start a new stream or publish a new video for a live test. Activity that occurs between enabling and that first baseline check is part of the baseline and is not announced.

New Twitch stream IDs generate one notification per configured alert. Repeated polling, restarts and temporary offline results do not repeat the same stream ID. Before posting, Maru checks that the account is still live with that stream ID. A stream that starts and ends between polls can be missed. Twitch usernames may change; polling uses the resolved account ID, while event URLs/display names are taken from the current stream response. Re-saving an enabled alert resolves the configured username again.

YouTube resolves the configured channel and its uploads playlist, then reads up to the latest 50 items and their public video metadata. No expensive search API polling is used. Private/unlisted/deleted videos and upcoming/current broadcasts are excluded. Public videos, Shorts and completed live replays can be announced. Events older than 24 hours are marked seen without posting. The worker checks the video's current public/channel status before dispatch. Updates to a video already seen do not create another upload notification. More than 50 uploads between successful checks can exceed this detection window; offline history is not reconstructed beyond these bounds.

Deduplication is scoped to the alert, so separate alerts can intentionally announce the same creator to different channels. Changing the provider/account or re-enabling an alert starts a new baseline. Message/channel/interval edits on the same continuously enabled source retain its baseline, cancel pending old-version jobs and use new settings for future events. Deleted alerts retain deduplication and delivery history but stop checking and cancel pending notifications. Type `DELETE` to remove one.

## Provider setup

This patch uses optional server-side credentials. Do not paste credentials into chat, message templates or source files. Put them in the appropriate Railway service variables and redeploy:

```text
TWITCH_CLIENT_ID=
TWITCH_CLIENT_SECRET=
YOUTUBE_API_KEY=
```

Missing variables do not stop Maru or disable existing features. They make only that provider unavailable for enabling new alerts.

**Twitch:** Register an application in the [Twitch developer console](https://dev.twitch.tv/console/apps), obtain its Client ID and client secret, then configure both Railway variables. The implementation obtains app access tokens with the client-credentials flow; it does not require watched broadcasters to authorize personal accounts or reveal stream keys. Tokens are kept in memory, checked when issued and revalidated approximately hourly while used. Revoked/expired credentials produce a visible provider error. Follow the current Twitch application-registration requirements for the console fields.

**YouTube:** In a [Google Cloud project](https://console.cloud.google.com/), enable **YouTube Data API v3** and create an API key. Restrict that key to the YouTube Data API. Store it as `YOUTUBE_API_KEY` in Railway. This reads public channel/video data; channel-owner OAuth login is not needed. The key is sent through `x-goog-api-key`, not embedded in request URLs or browser code.

At the default 10-minute interval, a nonempty YouTube channel uses approximately 288 polling list calls/day, plus account-resolution and per-notification verification calls. Empty playlists use fewer calls. At five minutes the polling estimate doubles. The website shows an aggregate estimate for enabled YouTube alerts; compare it to the actual quota in your Google project when adding channels. Provider access, quota and rate-limit failures are reported safely and back off checking for 30 minutes. Credentials and provider response bodies never appear in those error messages.

## Delivery and recovery

The worker ticks every five seconds, claims one due provider check and one eligible delivery. Each rule's saved interval controls when it is next checked. Provider requests have bounded timeouts and response sizes and use fixed official API hosts; account inputs cannot select arbitrary remote URLs. Poll claims advance their next check before the external request. A settings revision check discards results if the alert changes during a poll.

New events and seen markers are saved transactionally with queue/audit events. A persistent delivery claim and audit commit before sending to Discord. Current staff access, alert enabled/revision state, channel permissions and source activity are rechecked before dispatch. If the configuring staff member loses full access, their queued notifications are cancelled; another authorized staff member can save the alert to take responsibility for future notifications.

Temporary failures during provider/permission-data reads **before Discord dispatch** defer the pending notification for five minutes. Hard channel/template rejections fail the job. Twitch ended streams and removed/nonpublic videos are cancelled. Pending content older than 24 hours is cancelled rather than announced late.

Once a Discord request is dispatched, its uncertain outcome is never automatically retried. The shared announcement sender disables transport retries and uses a stable enforced nonce for the notification job. Sent means Discord confirmed creation; Failed means a definite rejection; Unknown means the post may have arrived. An interrupted Sending job becomes Unknown after two minutes. If the outcome audit fails after a send, the claim remains durable, preventing restart from sending again. Inspect Discord before manually posting after an Unknown result. Source metadata is stored with delivery history; credentials and message bodies/files are excluded from audit details.

## Installation and private-server checks

Apply after announcements PR #36. This patch adds `026_stream_alerts.sql`; run the usual migration workflow before starting this version:

```powershell
npm run db:migrate
```

Railway should continue using the existing pre-deploy migration command. No new packages, slash commands or Discord gateway intents are required. Provider credentials can be configured after deployment, with all alerts Off.

1. Open Stream alerts, add an account Off, choose a private Discord channel and save. Reopen and verify the account, text, interval and channel remain.
2. Configure credentials for one provider, redeploy and confirm its setup status changes. Enable the alert; wait for Baseline ready. Confirm existing content does not cause an announcement.
3. Start a new Twitch stream after baseline, or publish a new public YouTube upload. Wait for its configured check interval. Confirm exactly one Discord post, correct source link and Sent in delivery history.
4. Wait for another check and restart Maru; verify the same stream/video is not announced again. A different stream/video should produce a new notification.
5. Switch Off and trigger new activity; confirm no alert. Re-enable, wait for its new baseline, then trigger a fresh event.
6. Test explicit role pings only with a disposable role/private channel. Ordinary Mods can view but cannot change alerts. Deleting an alert should stop checks while preserving its history.

Automated tests use fake HTTP/Discord and an isolated PostgreSQL-compatible database. They cover baseline/no-backfill, new-event detection, duplicate suppression, settings races, Off/re-enable/delete, permissions, scoped sessions/CSRF, metadata escaping, provider credential/response handling, public video filtering, fixed API hosts, bounded data, hourly token validation, read-failure deferral and lost-send/audit recovery. Live API credentials, real provider delivery and browser layout still require the checks above.

References: [Twitch Streams API](https://dev.twitch.tv/docs/api/reference/streams), [Twitch app-token flow](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/), [Token validation](https://dev.twitch.tv/docs/authentication/validate-tokens/), [YouTube channels.list](https://developers.google.com/youtube/v3/docs/channels/list), [playlistItems.list](https://developers.google.com/youtube/v3/docs/playlistItems/list), [videos.list](https://developers.google.com/youtube/v3/docs/videos/list), [Google API-key handling](https://docs.cloud.google.com/docs/authentication/api-keys-best-practices).
