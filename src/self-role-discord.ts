import {ChannelType,PermissionFlagsBits,REST,Routes,MessageFlags} from 'discord.js';
import type {APIMessage,Client,Interaction,RESTGetAPIGuildMemberResult} from 'discord.js';
import type {Pool} from 'pg';
import {memberRoleDangerousPermissions} from './community-discord.js';
import {selfRolePost,parseRoleButton,SelfRoleError,toggleSelfRole} from './self-roles.js';
import type {RoleSnapshot,SelfRoleDependencies} from './self-roles.js';
import {postId} from './announcements.js';
export function matchingRolePost(m:APIMessage,bot:string,channel:string,panel:string,s:RoleSnapshot){
 if(m.author?.id!==bot||m.channel_id!==channel||m.webhook_id||!postId(m.id)||m.content||m.embeds?.length!==1)return false;
 const expected=selfRolePost(panel,s),embed=expected.embeds![0]!,actual=m.embeds[0]!;
 if(actual.title!==embed.title||actual.description!==embed.description||actual.footer?.text!==embed.footer?.text)return false;
 const normalize=(rows:any[])=>rows.map(row=>({type:row.type,components:row.components?.map((b:any)=>({type:b.type,style:b.style,label:b.label,custom_id:b.custom_id,disabled:!!b.disabled}))}));
 return JSON.stringify(normalize(m.components??[]))===JSON.stringify(normalize(expected.components??[]));
}
export function selfRoleDependencies(client:Client,guildId:string,token:string,override?:Pick<REST,'get'|'post'|'patch'|'put'|'delete'>):SelfRoleDependencies{
 const rest=override??new REST({version:'10',retries:0,timeout:15000}).setToken(token);
 const resources=async()=>{
  const guild=await client.guilds.fetch(guildId),roles=await guild.roles.fetch(),me=await guild.members.fetchMe({force:true}),channels=await guild.channels.fetch();
  return {roles:[...roles.values()].filter(r=>r.id!==guildId).map(r=>({id:r.id,name:r.name,usable:!r.managed&&me.permissions.has(PermissionFlagsBits.ManageRoles)&&me.roles.highest.comparePositionTo(r)>0&&!memberRoleDangerousPermissions.some(p=>r.permissions.has(p))})),
   channels:[...channels.values()].flatMap(c=>{if(!c||c.guildId!==guildId||![ChannelType.GuildText,ChannelType.GuildAnnouncement].includes(c.type))return [];return [{id:c.id,name:c.name,usable:!!c.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.EmbedLinks,PermissionFlagsBits.ReadMessageHistory])}];})};
 };
 const member=async(id:string)=>{
  try{const m=await rest.get(Routes.guildMember(guildId,id),{signal:AbortSignal.timeout(15000)}) as RESTGetAPIGuildMemberResult;if(m.user?.id!==id||!Array.isArray(m.roles)||m.roles.some(id=>!postId(id)))throw new Error('INVALID_MEMBER');return {roles:m.roles,bot:!!m.user.bot};}
  catch(err){if(err&&typeof err==='object'&&'code'in err&&Number(err.code)===10007)return null;throw err;}
 };
 return {resources,botId:()=>client.user?.id??'',member,readRoles:async id=>(await member(id))?.roles??null,
  matches:async(channel,message,panel,s)=>{const m=await rest.get(Routes.channelMessage(channel,message),{signal:AbortSignal.timeout(15000)}) as APIMessage;return m.id===message&&matchingRolePost(m,client.user?.id??'',channel,panel,s);},
  publish:async job=>{
   if(job.target_id){const old=await rest.get(Routes.channelMessage(job.channel_id,job.target_id),{signal:AbortSignal.timeout(15000)}) as APIMessage;if(old.id!==job.target_id||old.channel_id!==job.channel_id||old.author?.id!==client.user?.id||old.webhook_id)throw new SelfRoleError('CHANNEL');}
   const body=selfRolePost(job.panel_id,job.snapshot),m=await(job.target_id?rest.patch(Routes.channelMessage(job.channel_id,job.target_id),{body,signal:AbortSignal.timeout(15000)}):rest.post(Routes.channelMessages(job.channel_id),{body,signal:AbortSignal.timeout(15000)})) as APIMessage;
   if(job.target_id&&m.id!==job.target_id||!matchingRolePost(m,client.user?.id??'',job.channel_id,job.panel_id,job.snapshot))throw new Error('INVALID_MESSAGE');return m.id;
  },
  recover:async job=>{
   const response=await rest.get(job.target_id?Routes.channelMessage(job.channel_id,job.target_id):Routes.channelMessages(job.channel_id),{...(job.target_id?{}:{query:new URLSearchParams({limit:'100'})}),signal:AbortSignal.timeout(15000)});
   const messages=job.target_id?[response]:response;if(!Array.isArray(messages))throw new Error('INVALID_RESPONSE');
   const candidates=messages.filter((m:APIMessage)=>matchingRolePost(m,client.user?.id??'',job.channel_id,job.panel_id,job.snapshot));if(candidates.length>1)throw new Error('AMBIGUOUS_MESSAGE');return candidates[0]?.id??null;
  },
  setRole:async(user,role,add,guard)=>{
   if(!(await resources()).roles.some(r=>r.id===role&&r.usable))throw new SelfRoleError('ROLE');
   await guard();
   const result=await(add?rest.put(Routes.guildMemberRole(guildId,user,role),{reason:'Member selected a Maru self-assign role button',signal:AbortSignal.timeout(15000)}):rest.delete(Routes.guildMemberRole(guildId,user,role),{reason:'Member toggled off a Maru self-assign role button',signal:AbortSignal.timeout(15000)}));
   if(result!==undefined&&result!==null&&!(result instanceof ArrayBuffer&&!result.byteLength))throw new Error('ROLE_RESPONSE_UNCONFIRMED');
  },
 };
}
export async function handleSelfRoleButton(interaction:Interaction,pool:Pick<Pool,'connect'>,guild:string,deps:SelfRoleDependencies):Promise<boolean>{
 if(!interaction.isButton()||!interaction.customId.startsWith('maru:selfrole:'))return false;
 await interaction.deferReply({flags:MessageFlags.Ephemeral});
 try{
  const selected=parseRoleButton(interaction.customId);
  if(!selected||interaction.guildId!==guild||interaction.message.author.id!==deps.botId()||interaction.message.webhookId)throw new SelfRoleError('UNAVAILABLE');
  const result=await toggleSelfRole(pool,{guildId:guild,userId:interaction.user.id,interactionId:interaction.id,panelId:selected.panel,revision:selected.revision,roleId:selected.role,channelId:interaction.channelId!,messageId:interaction.message.id,deps});
  await interaction.editReply({content:result.status==='succeeded'?`Role ${result.added?'added':'removed'}.`:result.status==='failed'?'That role change was not applied. Ask staff to check the role post and Maru’s permissions.':'That request is still pending or unconfirmed. Check your roles before clicking again.',allowedMentions:{parse:[]}});
 }catch(err){const code=err instanceof SelfRoleError?err.code:'';const content=({UNAVAILABLE:'This role post is inactive, changed, or no longer available. Use the current post or ask staff to republish it.',ROLE:'That role is no longer available for self-assignment. Ask staff to check its permissions and position.',MEMBER:'This button is only available to current human server members.',BUSY:'A role change is already in progress, or you clicked too quickly. Wait a moment and try again.'} as Record<string,string>)[code]??'Maru could not confirm that role change. Check your roles before clicking again.';await interaction.editReply({content,allowedMentions:{parse:[]}});}
 return true;
}
