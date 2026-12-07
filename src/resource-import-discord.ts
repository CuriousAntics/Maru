import {ChannelType,GatewayIntentBits,PermissionFlagsBits,REST,Routes,RateLimitError} from 'discord.js';
import type {APIChannel,APIMessage,Client,RESTGetAPIGuildMemberResult} from 'discord.js';
import {postId} from './announcements.js';
import {ResourceImportError} from './resource-import.js';
import type {ResourceDependencies} from './resource-import.js';
import {checkResourceLink} from './resource-link-check.js';
import {resourcePost,importMarker} from './resource-links.js';
export function resourceImportDependencies(client:Client,guildId:string,token:string,override?:Pick<REST,'get'|'post'>):ResourceDependencies{
 const rest=override??new REST({version:'10',retries:0,timeout:15000,rejectOnRateLimit:()=>true}).setToken(token);
 const get=(route:`/${string}`,query?:URLSearchParams)=>rest.get(route,{query,signal:AbortSignal.timeout(15000)});
 const checkThread=(t:APIChannel,forum:string)=>{if(!t||t.type!==ChannelType.PublicThread||t.guild_id!==guildId||t.parent_id!==forum||!postId(t.id))throw new ResourceImportError('THREAD_SCOPE');return t;};
 return {
  checkLink:checkResourceLink,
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
