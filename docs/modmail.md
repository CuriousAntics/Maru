# Modmail

Maru accepts member DMs and a public **Contact Mod Team** button. Each conversation has a private thread inside a staff-only text channel. Staff use buttons to reply as **Mod Team** or close the conversation. Ordinary thread messages stay internal.

Each server has independent settings, tickets, staff authorization and transcript destinations. The migration leaves Modmail Off. No contact post, DM or thread is created by deployment alone. No new environment variables or slash-command registration are required.

## Prepare Discord

1. Keep using the existing Emperor Maru bot application, including its existing token.
2. Create a normal text channel such as `modmail-staff`.
3. Deny **View Channel** to `@everyone`. Grant access only to Emperor Maru and the roles configured as Maru staff for this server. Server administrators inherently retain access.
4. In this channel, give Maru **View Channel**, **Send Messages**, **Read Message History**, **Embed Links**, **Attach Files**, **Create Private Threads**, **Send Messages in Threads** and **Manage Threads**.
5. Give staff **View Channel**, **Read Message History**, **Send Messages in Threads** and **Manage Threads**. Manage Threads lets staff see all private conversations without inviting members individually. Members who contact Maru are never added to these threads.
6. Create a separate text channel such as `modmail-transcripts`, with the same staff-only visibility. Maru needs **View Channel**, **Send Messages**, **Read Message History**, **Embed Links** and **Attach Files** there.
7. Choose a member-visible text channel such as `contact-staff` for the contact button. Maru needs **View Channel**, **Send Messages**, **Read Message History** and **Embed Links**.
8. Remove member-specific View Channel allowances for nonstaff from both staff channels. A visible ordinary role also makes the destination ineligible. Maru checks privacy again before each queued delivery. Administrators and Maru's own integration role are allowed.

The existing Message Content intent remains in use. The code also requests the standard Direct Messages gateway intent and partial DM channels; there is no separate privileged DM-intent switch to enable. REST membership lookups do not require enabling a new privileged Server Members intent just for Modmail.

## Configure the website

1. Deploy the Modmail patch and migration `043_modmail.sql`, after the previous `042_resource_original_links.sql` patch is present. Do not deploy an older migration history over a database that already has newer migrations.
2. Sign in to Maru's website and select the **test server** first.
3. Open **Modmail** in navigation.
4. Choose the staff Modmail channel, separate transcript channel and public button channel.
5. Set **Accept new conversations** to **On**, then click **Save Modmail settings**.
6. Click **Publish Contact Mod Team button** once. Refresh and check that its delivery is `sent`.
7. Test the checklist below before configuring Dinusty Empire separately. Staff role mappings still come from each server's existing Maru staff-access configuration.

Admins and Mods with full access can configure settings, publish contact posts and recover uncertain deliveries. Any currently configured Admin or Mod can reply and close a ticket through its own staff thread. Discord channel access alone does not grant Maru staff authorization.

Settings changes use a current website session, fresh Discord role lookup, CSRF protection and a saved revision. A stale browser tab cannot overwrite another administrator's changes.

## Member experience

- **Server button:** Clicking Contact Mod Team sends an explanatory DM. The member replies to that DM. Maru does not open an empty staff thread merely because someone clicked the button.
- **Direct DM:** If only one enabled server is shared, Maru routes the message there. With multiple shared enabled servers and no previous selection, Maru holds the message and asks the sender to choose a server. Every held message has its own owner-bound menu, usable for 24 hours.
- A selected destination becomes the route for following DMs. If that server becomes unavailable or Modmail is disabled there, Maru asks for a fresh selection instead of silently sending the message to another server. To switch servers, the member uses the other server's Contact Mod Team button. Replies identify the server, reducing confusion if two conversations are open.
- A saved message cannot subsequently be selected for a different server. Maru checks current server membership before accepting each message.
- Members must permit DMs from Maru. If Discord blocks a DM, Maru reports the problem rather than pretending it was delivered.
- Member text and up to ten attachment URLs are copied to the staff thread. Long messages use a plain text attachment. These are URL references; Maru does not download or permanently back up uploaded media.
- Intake is limited to 30 messages per member per five minutes, with at most 20 awaiting server selection. Each server can have up to 200 active conversations. Capacity errors ask the member to try again later.

A queued acknowledgement means the message was saved for delivery, not that staff have read it. Events missed while Maru is offline are not backfilled. Edits and deletions are not synchronized.

## Staff workflow

1. Open the new private `modmail-<ticket UUID>` thread.
2. Keep the generated thread name so Maru can verify ownership. Read the member's message. Each relay includes **Reply to member** and **Close conversation** controls.
3. Discuss the issue normally inside the thread. Those messages are internal notes; they are never automatically forwarded.
4. Click **Reply to member**, enter up to 1,800 characters and submit. The member receives a DM from Emperor Maru branded **Mod Team · server name**. The staff member's name and ID are not included in the member-facing reply.
5. After Discord confirms delivery, Maru adds a **Mod Team reply delivered** receipt to the staff thread. If a receipt does not appear, inspect the website's delivery jobs before sending the answer again.
6. Replies in this first version are text; paste a URL if needed. Attachments typed directly into the staff thread are internal notes and attachment references, not outgoing replies.
7. Click **Close conversation** and enter a staff-only close reason.
8. Closing freezes new intake and internal-note capture for that ticket. Already accepted deliveries finish first. Maru writes a plain text transcript in the saved staff log channel, confirms its message ID, then locks and archives the thread. A final anonymous DM tells the member the conversation has closed.
9. New DMs after closure start a new conversation. A message sent while closure is still in progress must be resent after it finishes.

New transcript headers show the server name and the member’s and closing staff member’s Discord display name plus username, with IDs retained in parentheses. Names are looked up when the transcript is generated. If a name cannot be resolved, the saved ID is used. Existing transcript files are preserved. Staff names remain private to the staff transcript.

The transcript includes the member's messages, requested staff replies and their delivery states, internal notes received while Maru was online, internal staff IDs, timestamps, attachment URLs and close reason. It is private staff material. Previously saved edits/deletions are retained as originally observed. Staff notes sent after closing begins are not added to that transcript.

The transcript upload is limited to 7.5 MB. An oversized transcript stops closure rather than archiving without a saved transcript. Contact the bot maintainer for an unusually large conversation. Uploaded file links can expire; a transcript is not a permanent backup of attachment bytes. Maru retains conversation records in PostgreSQL; this patch does not add a retention or deletion policy.

## Delivery safety and recovery

Each thread creation, member relay, anonymous reply, staff receipt, transcript, archive and contact post is durable queued work. Per-ticket ordering prevents archiving before confirmed transcript delivery. One server's failures do not release private messages into another server. The worker processes at most one job per server every three seconds and respects Discord's REST rate-limit scheduling.

- `pending`: saved, waiting for earlier jobs or the worker.
- `sending`: a dispatch was durably recorded.
- `sent`: Discord returned a validated result and Maru saved it.
- `failed`: a definite rejection or a failed check before dispatch. Fix permissions, membership, privacy or blocked DMs, then an administrator may use **Retry failed delivery**.
- `unknown`: the request might have succeeded, including after a restart. Maru never automatically resends it, and dependent work for that ticket waits.

The website shows the latest 100 conversations and 100 delivery jobs, including exact ticket/job IDs and confirmed result IDs. For an uncertain message, inspect its destination and use the message's footer `Maru Modmail · <job UUID>`. Enter that message ID in **Verify existing Discord result**. For an uncertain opening, locate the bot-owned private thread named `modmail-<ticket UUID>` in the configured staff channel and enter its thread ID. For an uncertain archive, confirm the original thread ID after checking it is locked and archived. Verification checks bot ownership, saved guild/channel/thread and the delivery marker; it does not send another message.

If a delivered reply was deleted or an uncertain result cannot be found, keep the conversation on hold and ask the maintainer to investigate. There is intentionally no blind resend button for unknown work. Retrying an unrelated failed item does not unblock an earlier unknown item.

Turning Modmail Off stops new member intake, while already accepted work and existing staff replies/closures can finish. Channel changes affect new tickets. Older tickets keep their original private staff/transcript channels; do not delete those channels while conversations are active. A replacement public contact channel disables old-channel contact buttons. This release publishes contact posts explicitly rather than editing or deleting old copies.

## Live test checklist

1. With the feature Off, confirm no ticket is created by a DM or old button.
2. Configure the test server, publish its button, click it as a regular member and send a DM. Confirm one private thread and one member relay.
3. Send another DM, including a file. Confirm the same thread receives it and staff can open the attachment reference.
4. Write an internal note. Confirm the member receives nothing.
5. Reply through the button. Confirm anonymous branding in the member DM and a delivered receipt in the staff thread.
6. Check that a nonstaff account cannot view the staff/transcript channels or use staff controls.
7. Block DMs, queue a staff reply and inspect its failed job. Unblock DMs, retry that failed job and confirm one successful reply.
8. Close the ticket. Confirm the transcript arrives before the thread is locked/archived, contains the internal note and staff attribution, and is not sent to the member.
9. Send a new DM after closure and confirm a new ticket.
10. Enable both servers and use a shared test account with no previous Modmail selection to check the initial server menu. Then test server-button switching, with staff messages/tickets/transcripts staying in their selected server.
11. Remove a required permission or make a staff channel public. Confirm delivery stops without forwarding private content. Restore privacy, then retry the failed job.

## Local checks

```powershell
npm run check
npm run build
npm run db:migrate
node --import tsx --test test/modmail.test.ts test/multi-server.test.ts test/dashboard.test.ts
```
