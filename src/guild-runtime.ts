import {resourceImportDependencies} from './resource-import-discord.js';
import {startResourceImportWorker} from './resource-import.js';
import { actionLogDependencies } from './action-log-discord.js';
import {selfRoleDependencies,handleSelfRoleButton} from './self-role-discord.js';
import {startSelfRoleWorker} from './self-roles.js';
import { startActionLogWorker } from './action-log.js';
import { createStreamProviders } from './stream-providers.js';
import { startStreamAlertWorker } from './stream-alerts.js';
import { announcementDependencies } from './announcement-discord.js';
import { startAnnouncementWorker } from './announcements.js';
import { welcomeDependencies } from './welcome-discord.js';
import { startWelcomeWorker } from './welcome.js';
import { handleFormInteraction, formsDelivery, formIdentityReader } from './forms-discord.js';
import { startFormsWorker } from './forms-worker.js';
import { inlineCommandDependencies } from './inline-command-discord.js';
import { startInlineCommandWorker } from './inline-commands.js';
import { builtInCommandNames } from './commands.js';
import { customCommandSync } from './custom-command-discord.js';
import { startCustomCommandWorker } from './custom-command-sync.js';
import { handleCustomCommand } from './handle-custom-command.js';
import { chatClearDependencies, chatClearResources } from './chat-clear-discord.js';
import { startChatClearWorker } from './chat-clear-engine.js';
import { createScamFeed, startScamFeedWorker } from './scam-feed.js';
import { raidDependencies } from './raid-discord.js';
import { startRaidWorker } from './raid-worker.js';
import { startCommunityWorker } from './community-worker.js';
import { communityDependencies, communityResources, communityVoiceSnapshot } from './community-discord.js';
import { startHoneypotWorker } from './honeypot-worker.js';
import { honeypotDependencies, honeypotResources } from './honeypot-discord.js';
import { Client, MessageFlags, ChannelType, PermissionFlagsBits } from 'discord.js';
import pg from 'pg';
import { getStaffAccess } from './staff-access.js';
import { handleStaffAccess } from './handle-staff-access.js';
import { handleBan } from './handle-ban.js';
import { banDependencies } from './ban-discord.js';
import { handleTimeout } from './handle-timeout.js';
import { timeoutDependencies } from './timeout-discord.js';
import { handleWarning } from './handle-warning.js';
import { warningDependencies } from './warning-discord.js';
import { parseStarboardEvent, enqueueStarboardEvent, startStarboardWorker } from './starboard-worker.js';
import { starboardRuntimeDependencies } from './starboard-runtime-discord.js';
import { starboardResources } from './starboard-discord.js';
import { autoModResources, autoModDependencies } from './automod-discord.js';
import { startAutoModWorker } from './automod-worker.js';
import { dashboardConfig } from './web-security.js';
import { Routes } from 'discord.js';
import type { RESTGetAPIGuildMemberResult, RESTPostAPIChannelMessageResult } from 'discord.js';

import type {DashboardOptions} from './dashboard.js';
import {packetGuildId} from './guild-routing.js';

export function createGuildRuntime(input:{client:Client;pool:pg.Pool;guildId:string;token:string;communityEvents:boolean;memberEvents:boolean;webConfig?:ReturnType<typeof dashboardConfig>;isStopping:()=>boolean}){
 const {client,pool,guildId,token,communityEvents,memberEvents,webConfig}=input;
 let stopping=false,communityConnected=false;
 const ready=()=>!stopping&&!input.isStopping()&&communityConnected&&client.isReady()&&client.guilds.cache.get(guildId)?.available===true;
  const readLogChannels = async () => {
    const guild = await client.guilds.fetch(guildId);
    await guild.roles.fetch();
    const me = await guild.members.fetchMe({ force: true });
    const channels = await guild.channels.fetch();
    return [...channels.values()].flatMap((channel) => {
      if (!channel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) return [];
      const permissions = channel.permissionsFor(me);
      return [{ id: channel.id, name: channel.name, usable: permissions.has([
        PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
      ]) }];
    }).sort((a, b) => a.name.localeCompare(b.name));
  };
  const warningDeps = warningDependencies(client, guildId, readLogChannels);
  const timeoutDeps = timeoutDependencies(client, guildId, token, warningDeps);
  const banDeps = banDependencies(client, guildId, token, warningDeps);
  const scamFeed = createScamFeed(pool);
  const raidDeps = raidDependencies(client, guildId, token, communityEvents);
  const announcementDeps = announcementDependencies(client, guildId, token);
  const streamAlertDeps = {discord: announcementDeps, providers: createStreamProviders({twitchClientId: process.env.TWITCH_CLIENT_ID, twitchClientSecret: process.env.TWITCH_CLIENT_SECRET, youtubeKey: process.env.YOUTUBE_API_KEY})};
  const welcomeDeps = welcomeDependencies(client, guildId, token, memberEvents);
  const actionLogDeps = actionLogDependencies(client, guildId, token, memberEvents);
  const resourceImportDeps=resourceImportDependencies(client,guildId,token);
  const selfRoleDeps = selfRoleDependencies(client,guildId,token);
  const dashboardOptions:DashboardOptions = {
    pool, guildId, config: webConfig, guildName:()=>client.guilds.cache.get(guildId)?.name??guildId,
    isBotReady: ready,
    sendTestMessage: async (channelId, body) => {
      const message = await client.rest.post(Routes.channelMessages(channelId), {
        body, signal: AbortSignal.timeout(15000),
      }) as RESTPostAPIChannelMessageResult;
      return { id: message.id, channel_id: message.channel_id };
    },
    readLogChannels,
    readActionLogResources: actionLogDeps.resources,
    streamAlertDependencies: streamAlertDeps,
    announcementDependencies: announcementDeps,
    readWelcomeResources: welcomeDeps.resources,
    readFormIdentity: formIdentityReader(client, guildId),
    readChatClearResources: chatClearResources(client, guildId),
    raidDependencies: raidDeps,
    scamFeedStatus: scamFeed.status,
    readCommunityResources: communityResources(client, guildId, communityEvents),
    selfRoleDependencies: selfRoleDeps,
    resourceImportDependencies:resourceImportDeps,
    readHoneypotResources: honeypotResources(client, guildId),
    readAutoModResources: autoModResources(client, guildId),
    readStarboardResources: starboardResources(client, guildId),
    readMemberRoles: async (userId) => {
      try {
        const member = await client.rest.get(Routes.guildMember(guildId, userId)) as RESTGetAPIGuildMemberResult;
        return member.roles;
      } catch (error: unknown) {
        if (error && typeof error === 'object' && 'code' in error && [10007,10004,50001].includes(Number(error.code))) return null;
        throw error;
      }
    },
  };
  const actionLogWorker = startActionLogWorker(pool, guildId, actionLogDeps, ready);
  const resourceImportWorker=startResourceImportWorker(pool,guildId,resourceImportDeps,ready);
  const selfRoleWorker = startSelfRoleWorker(pool,guildId,selfRoleDeps,ready);
  const streamAlertWorker = startStreamAlertWorker(pool, guildId, streamAlertDeps, ready);
  const announcementWorker = startAnnouncementWorker(pool, guildId, announcementDeps, ready);
  const welcomeWorker = startWelcomeWorker(pool, guildId, welcomeDeps, ()=>memberEvents&&ready());
  const formsWorker = startFormsWorker(pool, guildId, formsDelivery(token, readLogChannels, warningDeps.readActorRoles), ready);
  const starboardWorker = startStarboardWorker(pool, guildId, starboardRuntimeDependencies(client, guildId, token),
    ready);
  const autoModWorker = startAutoModWorker(pool, guildId, { ...autoModDependencies(client, guildId, token), checkScamDomains: async (domains) => scamFeed.check(domains) },
    ready);
  const honeypotWorker = startHoneypotWorker(pool, guildId, honeypotDependencies(client, guildId, token, warningDeps),
    ready);
  const inlineCommandWorker = startInlineCommandWorker(pool, guildId, inlineCommandDependencies(client, guildId, token), ready);
  const customCommandWorker = startCustomCommandWorker(pool, guildId, customCommandSync(client, guildId, token), ready);
  const chatClearWorker = startChatClearWorker(pool, guildId, chatClearDependencies(client, guildId, token), ready);
  const scamFeedWorker = startScamFeedWorker(pool, guildId, scamFeed, ready);
  const raidWorker = startRaidWorker(pool, guildId, raidDeps, warningDeps, ready);
  const communityWorker = startCommunityWorker(pool, guildId, communityDependencies(client, guildId, token), {
    isReady: ()=>communityEvents&&ready(),
    snapshot: () => communityVoiceSnapshot(client, guildId),
    readParent: async (id) => {
      const guild = await client.guilds.fetch(guildId);
      const channel = guild.channels.cache.get(id) ?? await guild.channels.fetch(id);
      if (!channel) throw new Error('CHANNEL_UNAVAILABLE');
      return channel.isThread() ? channel.parentId : null;
    },
  });

 return {
  dashboardOptions,
  ready,
  shardId:()=>client.guilds.cache.get(guildId)?.shardId,
  setConnected:(connected:boolean)=>{communityConnected=connected;communityWorker.resetVoice();actionLogWorker.reset();},
  voiceChanged:()=>{if(ready())communityWorker.voiceChanged();},
  accept:(packet:{t?:string|null;d:unknown})=>{
   if(!ready()||packetGuildId(packet)!==guildId)return;
    actionLogWorker.accept(packet);
    welcomeWorker.accept(packet);
    inlineCommandWorker.accept(packet);
    communityWorker.accept(packet);
    honeypotWorker.accept(packet);
    autoModWorker.accept(packet);
    const event = parseStarboardEvent(packet, guildId);
    if (event) void enqueueStarboardEvent(pool, event).catch(() => console.error('Starboard event could not be saved; observed messages will be rechecked.'));
  },
  interaction:async(interaction:import('discord.js').Interaction)=>{
   if(!ready()||interaction.guildId!==guildId)return;
    try{if(await handleSelfRoleButton(interaction,pool,guildId,selfRoleDeps))return;}
    catch{console.error('Self-role interaction could not be acknowledged.');return;}
    try { if (await handleFormInteraction(interaction, pool, guildId)) return; }
    catch { console.error('Form interaction could not be acknowledged.'); return; }
    if (!interaction.isChatInputCommand()) return;
    if (!builtInCommandNames.has(interaction.commandName)) {
      try { await handleCustomCommand(interaction, pool, guildId); }
      catch { console.error('Custom command acknowledgement could not be completed.'); }
      return;
    }
    try {
      if (interaction.guildId !== guildId || !interaction.member) {
        await interaction.reply({
          content: 'This server is not configured for this Maru instance.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (interaction.commandName === 'ping') {
        await interaction.reply({ content: 'Pong! Maru is online.', flags: MessageFlags.Ephemeral });
        return;
      }

      // Acknowledge before the database query so a slow query cannot time out the interaction.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (interaction.commandName === 'ban' || interaction.commandName === 'unban') {
        await handleBan(interaction, pool, guildId, banDeps);
        return;
      }
      if (interaction.commandName === 'timeout' || interaction.commandName === 'untimeout') {
        await handleTimeout(interaction, pool, guildId, timeoutDeps);
        return;
      }
      if (interaction.commandName === 'warn' || interaction.commandName === 'case') {
        await handleWarning(interaction, pool, guildId, warningDeps);
        return;
      }
      if (interaction.commandName === 'staff-access') {
        await handleStaffAccess(interaction, pool, guildId);
        return;
      }
      const roleIds = Array.isArray(interaction.member.roles)
        ? interaction.member.roles
        : [...interaction.member.roles.cache.keys()];
      const access = await getStaffAccess(pool, guildId, interaction.user.id, roleIds);
      await interaction.editReply(access === 'none'
        ? 'Access denied: you do not have a configured Maru staff role.'
        : `Your Maru access level: ${access === 'admin' ? 'Admin' : 'Moderator'}.`);
    } catch {
      console.error('Command failed; a requested change may already have been saved.');
      try {
        const content = 'Maru could not finish this request. A requested change may already have been saved.';
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply(content);
        } else {
          await interaction.reply({ content, flags: MessageFlags.Ephemeral });
        }
      } catch { console.error('Could not send the command failure response.'); }
    }
  },
  stop:async()=>{stopping=true;
    const stoppedWorkers = await Promise.allSettled([starboardWorker.stop(), autoModWorker.stop(), honeypotWorker.stop(), communityWorker.stop(), raidWorker.stop(), scamFeedWorker.stop(), chatClearWorker.stop(), customCommandWorker.stop(), inlineCommandWorker.stop(), formsWorker.stop(), welcomeWorker.stop(), announcementWorker.stop(), streamAlertWorker.stop(), actionLogWorker.stop(), selfRoleWorker.stop(), resourceImportWorker.stop()]);
   if(stoppedWorkers.some(r=>r.status==='rejected'))throw Error('GUILD_WORKER_SHUTDOWN');
  },
 };
}
