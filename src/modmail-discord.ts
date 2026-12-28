import {ChannelType,PermissionFlagsBits as P,REST,Routes,MessageFlags,ActionRowBuilder,ModalBuilder,TextInputBuilder,TextInputStyle,StringSelectMenuBuilder} from 'discord.js';
import type {Client,Interaction,Message,APIMessage,APIChannel,APIUser,RESTGetAPIGuildMemberResult} from 'discord.js';
import type {MailPool,MailDeps,MailTicket,MailJob,MailEntry,MailTranscriptNames} from './modmail.js';
import {ModmailError,mailSettings,mailStaff,mailMarker,mailTranscript,mailIdentity,stageMail,acceptMail,staffMail,noteMail,stepMail} from './modmail.js';
import {getStaffAccess} from './staff-access.js';
import {postId,postUuid} from './announcements.js';
const mentions={parse:[] as never[],replied_user:false};
export const mailControls=(id:string)=>[{type:1 as const,components:[{type:2 as const,style:1 as const,label:'Reply to member',custom_id:`mm:reply:${id}`},{type:2 as const,style:2 as const,label:'Close conversation',custom_id:`mm:close:${id}`}]}];
export function parseMailControl(value:string){const m=/^mm:(reply|close|reply-submit|close-submit):([0-9a-f-]{36})$/.exec(value);return m&&postUuid(m[2]!)?{action:m[1]!,ticket:m[2]!}:null;}
export function mailBody(message:Pick<Message,'content'|'attachments'>){return [message.content,...[...message.attachments.values()].slice(0,10).map(a=>`Attachment: ${a.name??'file'}\n${a.url}`)].filter(Boolean).join('\n\n');}
export function createModmail(client:Client,pool:MailPool,guilds:string[],token:string,ready:()=>boolean,override?:Pick<REST,'get'|'post'|'patch'>){
 const rest=override??new REST({version:'10',retries:0,timeout:15000}).setToken(token);
 const call={signal:AbortSignal.timeout};
 const member:MailDeps['member']=async(guild,user)=>{if(!guilds.includes(guild)||!postId(user))return null;try{const m=await rest.get(Routes.guildMember(guild,user),{signal:call.signal(15000)}) as RESTGetAPIGuildMemberResult;if(m.user?.id!==user||!Array.isArray(m.roles))throw new ModmailError('MEMBER');return {roles:m.roles,bot:!!m.user.bot};}catch(e){if(e&&typeof e==='object'&&'code'in e&&[10007,10004,50001].includes(Number(e.code)))return null;throw e;}};
 const resources:MailDeps['resources']=async guildId=>{
 if(!guilds.includes(guildId))throw new ModmailError('GUILD');const guild=await client.guilds.fetch(guildId),roles=await guild.roles.fetch(),me=await guild.members.fetchMe({force:true}),channels=await guild.channels.fetch();
 const staffIds=new Set((await pool.query<{role_id:string}>('SELECT role_id FROM staff_roles WHERE guild_id=$1',[guildId])).rows.map(r=>r.role_id));
 const out=[];for(const c of channels.values()){
 if(!c||c.type!==ChannelType.GuildText||c.guildId!==guildId)continue;
 let privateChannel=!c.permissionsFor(guild.roles.everyone).has(P.ViewChannel);
 for(const role of roles.values())if(role.id!==guildId&&!staffIds.has(role.id)&&!role.permissions.has(P.Administrator)&&c.permissionsFor(role).has(P.ViewChannel)){
  // Maru's own integration role is allowed; other visible roles must be configured staff.
  if(role.tags?.botId!==client.user?.id)privateChannel=false;
 }
 for(const overwrite of c.permissionOverwrites.cache.values())if(overwrite.type===1&&overwrite.id!==client.user?.id&&overwrite.allow.has(P.ViewChannel)){
  try{await mailStaff(pool,{member},guildId,overwrite.id);}catch{privateChannel=false;}
 }
 const p=c.permissionsFor(me),base=p.has([P.ViewChannel,P.SendMessages,P.ReadMessageHistory,P.EmbedLinks]);
 out.push({id:c.id,name:c.name,staff:privateChannel&&base&&p.has([P.CreatePrivateThreads,P.SendMessagesInThreads,P.ManageThreads,P.AttachFiles]),log:privateChannel&&base&&p.has(P.AttachFiles),panel:base});
 }return out;
 };
 const readThread=async(id:string)=>{try{return await rest.get(Routes.channel(id),{signal:call.signal(15000)}) as APIChannel;}catch{throw new ModmailError('THREAD_READ');}};
 const reopenThread=async(id:string)=>{try{await rest.patch(Routes.channel(id),{body:{archived:false},signal:call.signal(15000)});}catch{throw new ModmailError('THREAD_OPEN');}};
 const rawThread=async(t:MailTicket)=>{if(!t.thread_id)throw new ModmailError('THREAD');const c=await readThread(t.thread_id);
 if(c.id!==t.thread_id||c.type!==ChannelType.PrivateThread||c.guild_id!==t.guild_id||c.parent_id!==t.staff_channel||c.owner_id!==client.user?.id||c.name!==`modmail-${t.id}`||c.thread_metadata?.invitable!==false)throw new ModmailError('THREAD');return c;};
 const send=async(channel:string,job:MailJob,body:object,files?:{name:string;data:Buffer}[])=>{
 const m=await rest.post(Routes.channelMessages(channel),{body:{...body,allowed_mentions:mentions,nonce:job.id.replaceAll('-','').slice(0,25),enforce_nonce:true},...(files?{files}:{}),signal:call.signal(15000)}) as APIMessage;
 if(!postId(m.id)||m.channel_id!==channel||m.author?.id!==client.user?.id||m.webhook_id||!m.embeds?.some(e=>e.footer?.text===mailMarker(job)))throw new Error('UNCONFIRMED');if(files?.some(f=>!m.attachments?.some(a=>a.filename===f.name&&a.size===f.data.length)))throw new Error('UNCONFIRMED_ATTACHMENT');return m.id;};
 const dm=async(user:string)=>{let c:APIChannel;try{c=await rest.post(Routes.userChannels(),{body:{recipient_id:user},signal:call.signal(15000)}) as APIChannel;}catch(err){if(err&&typeof err==='object'&&'code'in err&&Number(err.code)===50007)throw err;throw new ModmailError('DM_UNAVAILABLE');}if(c.type!==ChannelType.DM||!c.recipients?.some(u=>u.id===user))throw new ModmailError('DM');return c.id;};
 const transcriptNames=async(t:MailTicket):Promise<MailTranscriptNames>=>{
  const names=new Map<string,string>();
  await Promise.all([...new Set([t.user_id,...(t.closed_by?[t.closed_by]:[])])].map(async id=>{try{
   const user=await rest.get(Routes.user(id),{signal:call.signal(5000)}) as APIUser;
   if(user.id!==id||typeof user.username!=='string'||!user.username.trim())return;
   const tag=user.discriminator&&/^[0-9]{4}$/.test(user.discriminator)&&user.discriminator!=='0000'?`${user.username}#${user.discriminator}`:`@${user.username}`;
   names.set(id,typeof user.global_name==='string'&&user.global_name.trim()?`${user.global_name} (${tag})`:tag);
  }catch{/* Optional labels must not prevent the transcript from being saved. */}}));
  return {server:client.guilds.cache.get(t.guild_id)?.name,member:names.get(t.user_id),closedBy:t.closed_by?names.get(t.closed_by):undefined};
 };
 const deps:MailDeps={member,resources,deliver:async(job,t,entry,entries)=>{
 const footer={text:mailMarker(job)},guildName=(client.guilds.cache.get(job.guild_id)?.name??job.guild_id).slice(0,100);
 if(job.kind==='panel')return send(job.target_channel!,job,{embeds:[{title:'Contact the Mod Team',description:'Click below to contact this server’s moderators privately. Maru will send you a DM. Your conversation is visible to the staff team and is saved in a staff transcript when closed. Please enable direct messages from server members.',footer}],components:[{type:1,components:[{type:2,style:1,label:'Contact Mod Team',custom_id:`mm:start:${job.guild_id}`}]}]});
 if(!t)throw new ModmailError('TICKET');
 if(job.kind==='open'){const c=await rest.post(Routes.threads(t.staff_channel),{body:{name:`modmail-${t.id}`,type:ChannelType.PrivateThread,invitable:false,auto_archive_duration:10080},signal:call.signal(15000)}) as APIChannel;
 if(c.type!==ChannelType.PrivateThread||c.guild_id!==t.guild_id||c.parent_id!==t.staff_channel||c.owner_id!==client.user?.id||c.name!==`modmail-${t.id}`||c.thread_metadata?.invitable!==false)throw new Error('UNCONFIRMED');return c.id;}
 const thread=await rawThread(t);
 if(job.kind==='archive'){if(thread.thread_metadata!.archived!==true||thread.thread_metadata!.locked!==true){const c=await rest.patch(Routes.channel(t.thread_id!),{body:{archived:true,locked:true},signal:call.signal(15000)}) as APIChannel;if(c.id!==t.thread_id||!('thread_metadata'in c)||!c.thread_metadata?.archived||!c.thread_metadata!.locked)throw new Error('UNCONFIRMED');}return t.thread_id!;}
 if(job.kind==='transcript'){
 const names=await transcriptNames(t),data=mailTranscript(t,entries,names);if(data.length>7_500_000)throw new ModmailError('TRANSCRIPT_SIZE');return send(t.log_channel,job,{embeds:[{title:`Modmail transcript · ${mailIdentity(names.member,t.user_id)}`.slice(0,256),description:`Ticket ${t.id}\nReason: ${t.close_reason??''}\nStaff thread: https://discord.com/channels/${t.guild_id}/${t.thread_id}`,footer}],attachments:[{id:'0',filename:`modmail-${t.id}.txt`}]},[{name:`modmail-${t.id}.txt`,data}]);
 }
 if(job.kind==='closed_notice')return send(await dm(t.user_id),job,{embeds:[{title:`Mod Team · ${guildName}`,description:'This Modmail conversation has been closed. Send another message if you need further help.',footer}]});
 if(job.kind==='receipt'){if(!entry)throw new ModmailError('ENTRY');if(thread.thread_metadata!.archived&&!thread.thread_metadata!.locked)await reopenThread(t.thread_id!);return send(t.thread_id!,job,{embeds:[{title:'Mod Team reply delivered',description:entry.body,footer}],components:mailControls(t.id)});}
 if(job.kind==='reply'){if(!entry||entry.kind!=='reply')throw new ModmailError('ENTRY');return send(await dm(t.user_id),job,{embeds:[{title:`Mod Team · ${guildName}`,description:entry.body,footer}]});}
 if(!entry||entry.kind!=='member')throw new ModmailError('ENTRY');
 if(thread.thread_metadata!.archived){if(thread.thread_metadata!.locked)throw new ModmailError('THREAD_LOCKED');await reopenThread(t.thread_id!);}
 const long=entry.body.length>3500;return send(t.thread_id!,job,{embeds:[{title:`Member message · ${t.user_id}`,description:(long?'Full message attached.':entry.body)+'\n\nStaff notes in this thread stay internal. Use Reply to member to send a DM.',footer}],components:mailControls(t.id),...(long?{attachments:[{id:'0',filename:'member-message.txt'}]}:{})},long?[{name:'member-message.txt',data:Buffer.from(entry.body)}]:undefined);
 }};
 const verify=async(job:MailJob,result:string)=>{
 const t=job.ticket_id?(await pool.query<MailTicket>('SELECT * FROM modmail_tickets WHERE id=$1 AND guild_id=$2',[job.ticket_id,job.guild_id])).rows[0]:undefined;
 const r=await resources(job.guild_id);if(t&&(!r.some(c=>c.id===t.staff_channel&&c.staff)||!r.some(c=>c.id===t.log_channel&&c.log)))throw new ModmailError('PRIVACY');
 if(job.kind==='open'){if(!t)throw new ModmailError('TICKET');await rawThread({...t,thread_id:result});return;}
 if(job.kind==='archive'){if(!t||result!==t.thread_id)throw new ModmailError('THREAD');const c=await rawThread(t);if(!c.thread_metadata!.archived||!c.thread_metadata!.locked)throw new ModmailError('STATE');return;}
 const channel=job.kind==='panel'?job.target_channel:job.kind==='transcript'?t?.log_channel:['member','receipt'].includes(job.kind)?t?.thread_id:t?await dm(t.user_id):null;if(!channel)throw new ModmailError('STATE');
 const m=await rest.get(Routes.channelMessage(channel,result),{signal:call.signal(15000)}) as APIMessage;if(m.id!==result||m.channel_id!==channel||m.author?.id!==client.user?.id||m.webhook_id||!m.embeds?.some(e=>e.footer?.text===mailMarker(job)))throw new ModmailError('VERIFY');
 if(job.kind==='transcript'&&!m.attachments?.some(a=>a.filename===`modmail-${t!.id}.txt`&&a.size>0))throw new ModmailError('VERIFY');
 };
 const explanation=(err:unknown)=>{if(err&&typeof err==='object'&&'code'in err&&Number(err.code)===50007)return 'Maru could not send you a DM. Enable direct messages from server members and check whether you have blocked Maru, then try again.';const code=err instanceof ModmailError?err.code:'';return ({DISABLED:'Modmail is disabled for that server.',CAPACITY:'The Mod Team has too many open conversations right now. Please try again later.',MEMBER:'You must be a member of that server to contact its Mod Team.',CLOSING:'That conversation is closing. Please wait for staff to finish, then send a new DM.',ROUTED:'This message was already sent to a different server.',EXPIRED:'This selection expired. Send your message again.',STAFF:'You need a configured Maru staff role to use this control.',CLOSED:'This conversation is not open.',BLOCKED:'A delivery needs attention on the Modmail website page before continuing.',RATE:'Please wait a few minutes before sending more Modmail messages.',LIMIT:'Too many messages are waiting for server selection. Choose a server for your earlier messages first.'} as Record<string,string>)[code]??'Maru could not complete this request. Check the Modmail page for saved delivery status before retrying.';};
 const notify=async(user:string,content:string,components?:unknown[])=>{await rest.post(Routes.channelMessages(await dm(user)),{body:{content,allowed_mentions:mentions,components:components??[]},signal:call.signal(15000)});};
 const eligible=async(user:string)=>{const matches=[];for(const guild of guilds){const s=await mailSettings(pool,guild);if(s.enabled&&(await member(guild,user))?.bot===false)matches.push({id:guild,name:(client.guilds.cache.get(guild)?.name??guild).slice(0,100)});}return matches;};
 const message=async(m:Message)=>{
 if(m.author.bot||m.webhookId||!ready())return;
 if(m.guildId){if(guilds.includes(m.guildId)&&m.channel.type===ChannelType.PrivateThread){const body=mailBody(m);if(body.trim())await noteMail(pool,m.guildId,m.channelId,m.id,m.author.id,body,deps);}return;}
 if(m.channel.type!==ChannelType.DM)return;const body=mailBody(m);if(!body.trim())return;
 try{
 const options=await eligible(m.author.id);if(!options.length){await notify(m.author.id,'Modmail is not available in a server you share with Maru.');return;}
 if(!await stageMail(pool,m.author.id,m.id,body))return;
 const route=(await pool.query<{guild_id:string}>('SELECT guild_id FROM modmail_routes WHERE user_id=$1',[m.author.id])).rows[0];const target=options.find(o=>o.id===route?.guild_id)??(!route&&options.length===1?options[0]:undefined);
 if(target){await acceptMail(pool,{guild:target.id,user:m.author.id,source:m.id,deps});await notify(m.author.id,`Your message has been queued for the Mod Team in ${target.name}. Staff can read this conversation and save a transcript. To contact another server, use its Contact Mod Team button.`);}
 else {const menu=new StringSelectMenuBuilder().setCustomId(`mm:select:${m.id}`).setPlaceholder('Choose the server to contact').addOptions(options.slice(0,25).map(o=>({label:o.name,value:o.id})));await notify(m.author.id,'Choose which server should receive this message. Only that server’s staff will receive it. Each message awaiting selection has its own menu.',[new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu).toJSON()]);}
 }catch(err){await notify(m.author.id,explanation(err));}
 };
 const interaction=async(i:Interaction):Promise<boolean>=>{
 if(!('customId'in i)||!i.customId.startsWith('mm:'))return false;
 if(!ready()){if(i.isRepliable())await i.reply({content:'Modmail is temporarily unavailable.',flags:MessageFlags.Ephemeral});return true;}
 try{
 if(i.isButton()&&i.customId.startsWith('mm:start:')){
 const guild=i.customId.slice('mm:start:'.length);if(!guilds.includes(guild)||guild!==i.guildId||i.message.author.id!==client.user?.id||i.message.webhookId)throw new ModmailError('GUILD');await i.deferReply({flags:MessageFlags.Ephemeral});
 const s=await mailSettings(pool,guild);if(!s.enabled||!s.panel_channel||i.channelId!==s.panel_channel)throw new ModmailError('DISABLED');
 // Do not create an empty conversation or bind a route unless the opening DM succeeds.
 if(!(await member(guild,i.user.id)))throw new ModmailError('MEMBER');await notify(i.user.id,`You are contacting the Mod Team in ${client.guilds.cache.get(guild)?.name??guild}. Reply here with your message. Staff can read and retain this conversation; a transcript is saved when it closes. Attachment links may expire.`);
 await pool.query('INSERT INTO modmail_routes(user_id,guild_id) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET guild_id=$2',[i.user.id,guild]);await i.editReply('Check your DMs and send Maru your message.');return true;
 }
 if(i.isStringSelectMenu()&&i.customId.startsWith('mm:select:')){
 if(i.guildId||i.message.author.id!==client.user?.id||i.message.webhookId||i.values.length!==1||!guilds.includes(i.values[0]!))throw new ModmailError('GUILD');await i.deferReply();const source=i.customId.slice('mm:select:'.length);if(!postId(source))throw new ModmailError('INPUT');const accepted=await acceptMail(pool,{guild:i.values[0]!,user:i.user.id,source,deps});if(!accepted){await i.editReply('This message was already queued. No second copy was sent.');return true;}await i.editReply(`Your message has been queued for the Mod Team in ${client.guilds.cache.get(i.values[0]!)?.name??i.values[0]}. Following DMs go to this server until you use another server’s button.`);return true;
 }
 const control=parseMailControl(i.customId);if(!control||!i.guildId||!guilds.includes(i.guildId))throw new ModmailError('INPUT');
 if(i.isModalSubmit())await i.deferReply({flags:MessageFlags.Ephemeral});
 if(i.isButton()){const roleIds=Array.isArray(i.member?.roles)?i.member.roles:[...(i.member?.roles.cache.keys()??[])];if(await getStaffAccess(pool,i.guildId,i.user.id,roleIds)==='none')throw new ModmailError('STAFF');}else await mailStaff(pool,deps,i.guildId,i.user.id);
 const t=(await pool.query<MailTicket>("SELECT * FROM modmail_tickets WHERE id=$1 AND guild_id=$2 AND thread_id=$3 AND state='open'",[control.ticket,i.guildId,i.channelId])).rows[0];if(!t)throw new ModmailError('CLOSED');if(i.isModalSubmit())await rawThread(t);
 if(i.isButton()&&(control.action==='reply'||control.action==='close')){
 if(i.message.author.id!==client.user?.id||i.message.webhookId)throw new ModmailError('STAFF');const close=control.action==='close';const input=new TextInputBuilder().setCustomId('body').setLabel(close?'Close reason (staff transcript only)':'Message to member (sent as Mod Team)').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(close?1000:1800);const modal=new ModalBuilder().setCustomId(`mm:${close?'close-submit':'reply-submit'}:${t.id}`).setTitle(close?'Close Modmail conversation':'Reply as Mod Team').addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));await i.showModal(modal);return true;
 }
 if(i.isModalSubmit()&&(control.action==='reply-submit'||control.action==='close-submit')){const close=control.action==='close-submit';await staffMail(pool,{guild:i.guildId,ticket:t.id,thread:t.thread_id!,actor:i.user.id,source:i.id,kind:close?'close':'reply',body:i.fields.getTextInputValue('body'),deps});await i.editReply(close?'Closing queued. Maru will save the transcript before locking and archiving this thread.':'Reply queued as Mod Team. Check delivery status on the Modmail page.');return true;}
 throw new ModmailError('INPUT');
 }catch(err){if(i.isRepliable()){const content=explanation(err);if(i.deferred||i.replied)await i.editReply({content});else await i.reply({content,flags:MessageFlags.Ephemeral});}return true;}
 };
 let working:Promise<unknown>|undefined,stopping=false;const timer=setInterval(()=>{if(stopping||working||!ready())return;working=(async()=>{for(const guild of guilds){if(stopping)return;await stepMail(pool,guild,deps);}})().catch(()=>console.error('Modmail work is waiting for Discord or the database.')).finally(()=>{working=undefined;});},3000);timer.unref();
 return {deps,verify,message,interaction,stop:async()=>{stopping=true;clearInterval(timer);await working;}};
}
