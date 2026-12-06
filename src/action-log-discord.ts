import {ChannelType,PermissionFlagsBits,REST,Routes} from 'discord.js';
import type {Client,APIMessage} from 'discord.js';
import type {ActionLogDependencies} from './action-log.js';
export function actionLogDependencies(client:Client,guildId:string,token:string,memberEventsReady:boolean,override?:Pick<REST,'post'>):ActionLogDependencies{
 const rest=override??new REST({version:'10',retries:0,timeout:15000}).setToken(token);
 return {
  botId:()=>client.user?.id??'',
  parent:id=>{const c=client.channels.cache.get(id);return c?.isThread()?c.parentId:null;},
  warmMembers:async()=>{if(!memberEventsReady)throw new Error('MEMBERS_DISABLED');const guild=await client.guilds.fetch(guildId);await guild.members.fetch({time:30000});},
  resources:async()=>{
   const guild=await client.guilds.fetch(guildId),me=await guild.members.fetchMe({force:true}),channels=await guild.channels.fetch();
   return {memberEventsReady,channels:[...channels.values()].flatMap(c=>{
    if(!c||c.guildId!==guildId||![ChannelType.GuildText,ChannelType.GuildAnnouncement,ChannelType.GuildForum,ChannelType.GuildMedia].includes(c.type))return [];
    const p=c.permissionsFor(me);return [{id:c.id,name:c.name,usable:[ChannelType.GuildText,ChannelType.GuildAnnouncement].includes(c.type)&&!!p?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.EmbedLinks,PermissionFlagsBits.AttachFiles])}];
   }).sort((a,b)=>a.name.localeCompare(b.name))};
  },
  send:async(job,message)=>{
   const response=await rest.post(Routes.channelMessages(job.channel_id),{body:message.body,files:message.file?[{data:message.file,name:'action-log-text.txt',contentType:'text/plain'}]:undefined,signal:AbortSignal.timeout(15000)}) as APIMessage;
   if(response.channel_id!==job.channel_id||response.author?.id!==client.user?.id||!/^\d{17,20}$/.test(response.id))throw new Error('INVALID_MESSAGE');return response.id;
  },
 };
}
