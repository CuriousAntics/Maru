# Self-assign role posts

Members use buttons on a Maru Discord post to add or remove ordinary member
roles. Staff build and publish these posts under **Community roles → Self-assign
role posts** on Maru's website. There is no application or approval step.
Existing automatic join roles and activity-based Community roles continue to
use their existing settings. Self-assign posts also work when activity tracking
is Off.

## Install

1. Apply the patch to current main, install the existing dependencies if needed,
   and run `npm run check` and `npm run build`.
2. Run `npm run db:migrate` to apply `029_self_roles.sql`. Production must run
   its normal pre-deploy migration command before starting the updated bot.
3. Run the tests, including `test/self-roles.test.ts` and `test/community.test.ts`.
4. Deploy the updated website and bot. No new environment variables, privileged
   intents, slash-command registration, or third-party account setup is needed.

## Discord permissions

1. Give Maru **Manage Roles**.
2. In Server Settings → Roles, move Maru's highest role above every role it will
   offer. Maru cannot manage roles at or above its own highest role.
3. Give Maru **View Channel**, **Send Messages**, **Embed Links**, and **Read
   Message History** in the destination text or announcement channel.
4. Review the permissions and channel access of the roles you intend to offer.
   Everyone able to use the post can assign themselves any role listed on it.

Maru rejects @everyone, integration-managed roles, roles it cannot manage,
configured staff roles, and the configured Nomad and Community roles. Roles
with administrative, moderation, channel/role management, mass-mention, audit
log, event/thread management, expression/nickname management, or voice
moderation permissions are also excluded. These checks run when configuring,
publishing, and clicking. Channel-specific access still requires staff review.
Automatic Community configuration also rejects roles offered by saved or live
self-assign panels, so the two features cannot compete for the same role.

## Create a post

1. Sign in to Maru's website as an Admin or a Mod with full access.
2. Open **Community roles** and find **Self-assign role posts**.
3. Click **Create self-assign post**.
4. Enter a title, an optional message, and the destination Discord channel.
5. Choose a role for the first button. Enter a label, or leave it blank to use
   the role's name.
6. Click **Add button row** for each additional role. **Remove button** removes
   a row. Each post supports 1–25 distinct roles; the server supports up to 50
   saved panels. Titles allow 100 characters, messages 2,000, and labels 80.
7. Click **Save draft** to save without publishing, or **Publish / update Discord
   post** to save all entered fields and queue publication together.
8. Wait a few seconds and reload. Check **Latest publication: sent**, **Buttons
   active**, and **View Discord post**. Publication runs while the bot is ready.
9. In Discord, click a button. Maru replies privately with **Role added**. Click
   again to remove it. Members keep their unrelated roles and may select
   multiple roles from the post.

Ordinary Mods can inspect the page but cannot change panels. Members never
need dashboard access to use the buttons. There are no DMs or role pings.

## Edit, pause, and delete

- Open a saved panel and edit its fields. **Save draft** retains the currently
  published version and working buttons until you publish the edits.
- **Publish / update Discord post** saves all current fields and pauses old
  buttons while publication is pending. It updates the existing message when
  the destination channel is unchanged. A different channel creates a new
  active message; the old message's buttons stop working.
- **Pause buttons** immediately prevents new assignments and removals through
  that panel. Publish it again to reactivate it.
- To replace a deleted or obsolete Discord message, expand **Replace a missing
  or old post** and click **Post new copy**. Inspect Discord first if a prior
  publication is unconfirmed. This explicitly creates another message.
- To remove the configuration, type `DELETE` and click **Delete panel**.
  Assigned roles remain on members. Pause and deletion do not delete Discord
  messages or visually remove their buttons; staff can delete old posts in
  Discord. Old, copied, or superseded buttons cannot change roles.

Concurrent or stale edits are rejected. Reload before editing again. Saving a
new draft cancels publications that have not started; a publication currently
being sent must finish before another edit can be saved.

## Publication and click troubleshooting

- **pending/sending:** wait, then reload. Confirm the bot is connected and check
  the channel and role permissions.
- **failed:** check permissions, role hierarchy, staff access, and whether the
  original message still exists. Fix the issue and publish again, or explicitly
  post a new copy when the old message was deleted.
- **unknown:** Maru could not confirm the outcome. Inspect Discord, then use
  **Check unconfirmed publication**. Recovery only looks for the existing
  publication; it never sends another message. The worker also checks every
  five minutes. New-post recovery searches the latest 100 channel messages;
  an older buried post may require manual inspection and explicit replacement.
- A restart recovers abandoned sending claims after two minutes. A durable
  dispatch record prevents automatic re-sending when an outcome is uncertain.
- A button reporting unavailable may belong to a paused, deleted, superseded,
  copied, or manually edited post. Publish the current panel and use its link.
- A role error means the role is now protected, managed, missing, above Maru,
  or otherwise unusable. Recheck permissions and the saved role configuration.
- A brief per-member cooldown and a shared member lock prevent overlapping
  role changes. Wait a few seconds before another click.
- If a click's Discord response is lost, Maru checks the member's actual roles
  without repeating the mutation. An unconfirmed result asks the member to
  inspect their roles. Replaying the same interaction never toggles twice.

Publication and role-change intents/results are recorded in the existing
database audit trail. The Discord action log can independently record member
role changes when that event category is enabled. Self-assign configuration and
live message bindings are server-scoped, checked again before role mutations,
and limited to the member who clicked the actual published Maru message.
