import {withoutOriginalMessage} from './resource-original-links.js';
import {ChannelType,GatewayIntentBits,PermissionFlagsBits,REST,Routes,RateLimitError} from 'discord.js';
import type {APIChannel,APIMessage,Client,RESTGetAPIGuildMemberResult} from 'discord.js';
import {postId} from './announcements.js';
import {ResourceImportError} from './resource-import.js';
import type {ResourceDependencies} from './resource-import.js';
import {checkResourceLinkWithTitles} from './resource-link-check.js';
import {resourcePost,importMarker,isModoResource,resourceArchiveAge} from './resource-links.js';
export function resourceImportDependencies(client:Client,guildId:string,token:string,override?:Pick<REST,'get'|'post'>&Partial<Pick<REST,'delete'|'patch'>>):ResourceDependencies{
 const rest=override??new REST({version:'10',retries:0,timeout:15000,rejectOnRateLimit:()=>true}).setToken(token);
 const get=(route:`/${string}`,query?:URLSearchParams)=>rest.get(route,{query,signal:AbortSignal.timeout(15000)});
 const checkThread=(t:APIChannel,forum:string)=>{if(!t||t.type!==ChannelType.PublicThread||t.guild_id!==guildId||t.parent_id!==forum||!postId(t.id))throw new ResourceImportError('THREAD_SCOPE');return t;};
 const originalPost=async(run:Parameters<NonNullable<ResourceDependencies['removeOriginalLink']>>[0],item:Parameters<NonNullable<ResourceDependencies['removeOriginalLink']>>[1],restoring=false)=>{
  if(run.guild_id!==guildId||item.guild_id!==guildId||item.import_id!==run.id||item.status!=='sent'||!postId(item.thread_id??'')||restoring&&!item.original_restore_archive)throw new ResourceImportError('THREAD_SCOPE');
  let channel:APIChannel;try{channel=await get(Routes.channel(item.thread_id!)) as APIChannel;}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10003)return null;throw error;}
  const t=checkThread(channel,run.forum_id);if(t.id!==item.thread_id||!('owner_id'in t)||t.owner_id!==client.user?.id||typeof t.thread_metadata?.archived!=='boolean')throw new ResourceImportError('ORIGINAL_OWNERSHIP');
  let starter:APIMessage;try{starter=await get(Routes.channelMessage(t.id,t.id)) as APIMessage;}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10008){if(restoring)throw new ResourceImportError('ORIGINAL_OWNERSHIP');return null;}throw error;}
  if(starter?.id!==t.id||starter.channel_id!==t.id||starter.author?.id!==client.user?.id||starter.webhook_id||starter.content!==item.url||!starter.embeds?.some(embed=>embed.footer?.text===importMarker(item.id)))throw new ResourceImportError('ORIGINAL_OWNERSHIP');
  return {thread:t,message:starter};
 };
 return {
  inspectOriginalForum:async forum=>{
   if(!postId(forum))throw new ResourceImportError('CHANNELS');
   const guild=await client.guilds.fetch(guildId);const me=await guild.members.fetchMe({force:true}),channel=await guild.channels.fetch(forum,{force:true});
   if(!channel||channel.guildId!==guildId||channel.type!==ChannelType.GuildForum)throw new ResourceImportError('CHANNELS');
   if(!channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.SendMessagesInThreads,PermissionFlagsBits.EmbedLinks,PermissionFlagsBits.ManageThreads]))throw new ResourceImportError('PERMISSIONS');
  },
  restoreOriginalArchive:async(run,item)=>{
   const post=await originalPost(run,item,true);if(!post)return 'missing';if(post.thread.thread_metadata?.archived)return 'archived';
   if(!rest.patch)throw new ResourceImportError('ORIGINAL_UNAVAILABLE');
   const changed=checkThread(await rest.patch(Routes.channel(post.thread.id),{body:{archived:true},reason:'Resource import: restore archive state after source-link cleanup',signal:AbortSignal.timeout(15000)}) as APIChannel,run.forum_id);
   if(changed.id!==post.thread.id||changed.thread_metadata?.archived!==true)throw Error('UNCONFIRMED_ARCHIVE_RESTORE');return 'archived';
  },
  removeOriginalLink:async(run,item,isCurrent,archiveIntent)=>{
   let post=await originalPost(run,item);if(!post)return 'missing';
   const expected=`https://discord.com/channels/${guildId}/${run.source_id}/${item.source_message}`;
   let embeds=withoutOriginalMessage(post.message.embeds,importMarker(item.id),expected);if(!embeds)return 'unchanged';
   if(!rest.patch)throw new ResourceImportError('ORIGINAL_UNAVAILABLE');
   if(post.thread.thread_metadata?.archived){
    if(!await archiveIntent()||!await isCurrent())throw new ResourceImportError('PAUSED');
    const changed=checkThread(await rest.patch(Routes.channel(post.thread.id),{body:{archived:false},reason:'Resource import: temporarily open for source-link cleanup',signal:AbortSignal.timeout(15000)}) as APIChannel,run.forum_id);
    if(changed.id!==post.thread.id||changed.thread_metadata?.archived!==false)throw Error('UNCONFIRMED_UNARCHIVE');
    post=await originalPost(run,item);if(!post)return 'missing';
    embeds=withoutOriginalMessage(post.message.embeds,importMarker(item.id),expected);if(!embeds)return 'unchanged';
   }
   if(!await isCurrent())throw new ResourceImportError('PAUSED');
   const edited=await rest.patch(Routes.channelMessage(post.thread.id,post.thread.id),{body:{embeds,allowed_mentions:{parse:[],roles:[],users:[],replied_user:false}},signal:AbortSignal.timeout(15000)}) as APIMessage;
   if(edited?.id!==post.thread.id||edited.channel_id!==post.thread.id||edited.author?.id!==client.user?.id||edited.webhook_id||edited.content!==item.url||withoutOriginalMessage(edited.embeds??[],importMarker(item.id),expected)!==null)throw Error('UNCONFIRMED_ORIGINAL_EDIT');
   return 'updated';
  },
  checkLink:checkResourceLinkWithTitles,
  readTitle:checkResourceLinkWithTitles,
  botId:()=>client.user?.id??'',
  readRoles:async id=>{try{const m=await get(Routes.guildMember(guildId,id)) as RESTGetAPIGuildMemberResult;if(m.user?.id!==id||!Array.isArray(m.roles)||m.roles.some(r=>!postId(r)))throw new Error('INVALID_MEMBER');return m.roles;}catch(err){if(err&&typeof err==='object'&&'code'in err&&Number(err.code)===10007)return null;throw err;}},
  inspect:async(source,forum)=>{
   if(!postId(source)||!postId(forum)||source===forum)throw new ResourceImportError('CHANNELS');
   if(!client.options.intents.has(GatewayIntentBits.MessageContent))throw new ResourceImportError('MESSAGE_CONTENT');
   const guild=await client.guilds.fetch(guildId);await guild.roles.fetch();const me=await guild.members.fetchMe({force:true});
   const a=await guild.channels.fetch(source,{force:true}),b=await guild.channels.fetch(forum,{force:true});
   if(!a||a.guildId!==guildId||a.type!==ChannelType.GuildText||!b||b.guildId!==guildId||b.type!==ChannelType.GuildForum)throw new ResourceImportError('CHANNELS');
   if(!a.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.ReadMessageHistory])||!b.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.SendMessages,PermissionFlagsBits.SendMessagesInThreads,PermissionFlagsBits.EmbedLinks,PermissionFlagsBits.AttachFiles,PermissionFlagsBits.ManageThreads]))throw new ResourceImportError('PERMISSIONS');
   return {sourceName:a.name,forumName:b.name,tags:b.availableTags.map(t=>({id:t.id,name:t.name,moderated:t.moderated})),requiresTag:b.flags.has(16)};
  },
  active:async forum=>{
   const r=await get(Routes.guildActiveThreads(guildId)) as {threads:APIChannel[]};if(!r||!Array.isArray(r.threads))throw new Error('INVALID_THREADS');
   return r.threads.filter(t=>'parent_id'in t&&t.parent_id===forum).map(t=>checkThread(t,forum).id);
  },
  archived:async(forum,before)=>{
   const query=new URLSearchParams({limit:'100'});if(before)query.set('before',before);
   const r=await get(Routes.channelThreads(forum,'public'),query) as {threads:APIChannel[];has_more:boolean};
   if(!r||!Array.isArray(r.threads)||r.threads.length>100||typeof r.has_more!=='boolean')throw new Error('INVALID_THREADS');
   const threads=r.threads.map(t=>checkThread(t,forum)),times=threads.map(t=>'thread_metadata'in t?t.thread_metadata?.archive_timestamp:undefined);
   if(times.some(t=>!t||!Number.isFinite(Date.parse(t))))throw new Error('INVALID_ARCHIVE_CURSOR');
   return {ids:threads.map(t=>t.id),next:times.length?times.reduce((a,b)=>Date.parse(a!)<Date.parse(b!)?a:b)!:null,more:r.has_more};
  },
  messages:async(channel,before,parent)=>{
   let c:APIChannel;try{c=await get(Routes.channel(channel)) as APIChannel;}catch(err){if(parent&&err&&typeof err==='object'&&'code'in err&&Number(err.code)===10003)return [];throw err;}
   if(parent)checkThread(c,parent);else if(!c||c.id!==channel||c.type!==ChannelType.GuildText||c.guild_id!==guildId)throw new ResourceImportError('CHANNELS');
   const query=new URLSearchParams({limit:'100'});if(before)query.set('before',before);
   return await get(Routes.channelMessages(channel),query) as APIMessage[];
  },
  removeImported:async(run,item,isCurrent,allowDelete=true)=>{
   if(run.guild_id!==guildId||item.guild_id!==guildId||item.import_id!==run.id||!postId(item.thread_id??'')||!postId(run.forum_id))throw new ResourceImportError('THREAD_SCOPE');
   const route=Routes.channel(item.thread_id!);
   let channel:APIChannel;
   try{channel=await get(route) as APIChannel;}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10003)return 'missing';throw error;}
   const t=checkThread(channel,run.forum_id);
   if(!('owner_id'in t)||t.owner_id!==client.user?.id)throw new ResourceImportError('CLEANUP_OWNERSHIP');
   const starter=await get(Routes.channelMessage(t.id,t.id)) as APIMessage;
   if(starter?.id!==t.id||starter.channel_id!==t.id||starter.author?.id!==client.user?.id||starter.webhook_id||starter.content!==item.url||!starter.embeds?.some(e=>e.footer?.text===importMarker(item.id)))throw new ResourceImportError('CLEANUP_OWNERSHIP');
   // Do not delete an imported post that has since become a conversation.
   const latest=await get(Routes.channelMessages(t.id),new URLSearchParams({limit:'2'})) as APIMessage[];
   if(!Array.isArray(latest)||latest.length!==1||latest[0]?.id!==starter.id)throw new ResourceImportError('CLEANUP_REPLIES');
   if(!allowDelete)return 'kept';
   if(!rest.delete)throw new ResourceImportError('CLEANUP_UNAVAILABLE');
   if(!await isCurrent())throw new ResourceImportError('PAUSED');
   try{await rest.delete(route,{reason:'Resource import: off-source redirect cleanup',signal:AbortSignal.timeout(15000)});}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10003)return 'missing';throw error;}
   return 'removed';
  },
  removeModoImported:async(run,item,isCurrent)=>{
   if(run.guild_id!==guildId||item.guild_id!==guildId||item.import_id!==run.id||item.status!=='sent'||!postId(item.thread_id??'')||!isModoResource(item.title,item.url))throw new ResourceImportError('THREAD_SCOPE');
   const route=Routes.channel(item.thread_id!);let channel:APIChannel;
   try{channel=await get(route) as APIChannel;}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10003)return 'missing';throw error;}
   const t=checkThread(channel,run.forum_id);
   if(t.id!==item.thread_id||!('owner_id'in t)||t.owner_id!==client.user?.id)throw new ResourceImportError('MODO_OWNERSHIP');
   let starter:APIMessage;try{starter=await get(Routes.channelMessage(t.id,t.id)) as APIMessage;}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10008)throw new ResourceImportError('MODO_OWNERSHIP');throw error;}
   if(starter?.id!==t.id||starter.channel_id!==t.id||starter.author?.id!==client.user?.id||starter.webhook_id||starter.content!==item.url||!starter.embeds?.some(e=>e.footer?.text===importMarker(item.id)))throw new ResourceImportError('MODO_OWNERSHIP');
   if(!isModoResource(t.name??'',item.url))return 'kept';
   if(!rest.delete)throw new ResourceImportError('MODO_UNAVAILABLE');
   if(!await isCurrent())throw new ResourceImportError('PAUSED');
   // Explicit Modo removal includes replies; only this verified imported thread.
   try{await rest.delete(route,{reason:'Resource import: remove excluded Modo resource',signal:AbortSignal.timeout(15000)});}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10003)return 'missing';throw error;}return 'removed';
  },
  archiveImported:async(run,item,isCurrent)=>{
   if(run.guild_id!==guildId||item.guild_id!==guildId||item.import_id!==run.id||item.status!=='sent'||!postId(item.thread_id??''))throw new ResourceImportError('THREAD_SCOPE');
   const age=resourceArchiveAge(item.source_date);if(age==='invalid')throw new ResourceImportError('ARCHIVE_DATE');if(age==='recent')return 'recent';
   const route=Routes.channel(item.thread_id!);let channel:APIChannel;
   try{channel=await get(route) as APIChannel;}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10003)return 'missing';throw error;}
   const t=checkThread(channel,run.forum_id);
   if(t.id!==item.thread_id||!('owner_id'in t)||t.owner_id!==client.user?.id)throw new ResourceImportError('ARCHIVE_OWNERSHIP');
   let starter:APIMessage;try{starter=await get(Routes.channelMessage(t.id,t.id)) as APIMessage;}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10008)throw new ResourceImportError('ARCHIVE_OWNERSHIP');throw error;}
   if(starter?.id!==t.id||starter.channel_id!==t.id||starter.author?.id!==client.user?.id||starter.webhook_id||starter.content!==item.url||!starter.embeds?.some(e=>e.footer?.text===importMarker(item.id)))throw new ResourceImportError('ARCHIVE_OWNERSHIP');
   if(t.thread_metadata?.archived===true)return 'archived';
   if(!rest.patch)throw new ResourceImportError('ARCHIVE_UNAVAILABLE');
   if(!await isCurrent())throw new ResourceImportError('PAUSED');
   // Archive only: preserve lock state, title, tags, content and all replies.
   const changed=checkThread(await rest.patch(route,{body:{archived:true},reason:'Resource import: free active thread capacity',signal:AbortSignal.timeout(15000)}) as APIChannel,run.forum_id);
   if(changed.id!==t.id||changed.thread_metadata?.archived!==true)throw new Error('UNCONFIRMED_ARCHIVE');return 'archived';
  },
  renameImported:async(run,item,title,isCurrent)=>{
   if(run.guild_id!==guildId||item.guild_id!==guildId||item.import_id!==run.id||!postId(item.thread_id??'')||!title.trim()||title.length>100)throw new ResourceImportError('THREAD_SCOPE');
   const route=Routes.channel(item.thread_id!);let channel:APIChannel;
   try{channel=await get(route) as APIChannel;}catch(error){if(error&&typeof error==='object'&&'code'in error&&Number(error.code)===10003)return {state:'missing'};throw error;}
   const t=checkThread(channel,run.forum_id);
   if(!('owner_id'in t)||t.owner_id!==client.user?.id)throw new ResourceImportError('CLEANUP_OWNERSHIP');
   const starter=await get(Routes.channelMessage(t.id,t.id)) as APIMessage;
   if(starter?.id!==t.id||starter.channel_id!==t.id||starter.author?.id!==client.user?.id||starter.webhook_id||starter.content!==item.url||!starter.embeds?.some(e=>e.footer?.text===importMarker(item.id)))throw new ResourceImportError('CLEANUP_OWNERSHIP');
   if(t.name===title)return {state:'unchanged'};
   if(t.name!==item.title)return {state:'manual',title:t.name??undefined};
   if(!rest.patch)throw new ResourceImportError('TITLE_UNAVAILABLE');
   if(!await isCurrent())throw new ResourceImportError('PAUSED');
   const changed=checkThread(await rest.patch(route,{body:{name:title},reason:'Resource import: correct resource page title',signal:AbortSignal.timeout(15000)}) as APIChannel,run.forum_id);
   if(changed.id!==t.id||changed.name!==title)throw Error('UNCONFIRMED_TITLE');return {state:'updated'};
  },
  create:async(run,item)=>{
   const {body,files}=resourcePost(item,run.source_id);
   let result:APIChannel&{message?:APIMessage};
   try{result=await rest.post(Routes.threads(run.forum_id),{body,files,reason:'One-time resource channel import',signal:AbortSignal.timeout(15000)}) as typeof result;}catch(err){if(err instanceof RateLimitError)throw new ResourceImportError('RATE_LIMIT');throw err;}
   const thread=checkThread(result,run.forum_id),m=result.message;
   if(!m||m.author?.id!==client.user?.id||m.webhook_id||m.channel_id!==thread.id||m.content!==item.url||!m.embeds?.some(e=>e.footer?.text===importMarker(item.id)))throw new Error('UNCONFIRMED_THREAD');
   return thread.id;
  },
 };
}
