import {randomUUID} from 'node:crypto';
import {digest} from './web-security.js';
export const actionTypes=['message_edit','message_delete','member_join','member_leave','nickname_change','role_change'] as const;
export type ActionType=typeof actionTypes[number];
export const actionNames:Record<ActionType,string>={message_edit:'Message edited',message_delete:'Message deleted',member_join:'Member joined',member_leave:'Member left',nickname_change:'Nickname changed',role_change:'Member roles changed'};
export type ActionEvent={key:string;type:ActionType;userId:string|null;name:string;channelId:string|null;parentId:string|null;messageId:string|null;at:number;before?:string|null;after?:string|null;added?:string[];removed?:string[];attachments?:string[];beforeAttachments?:string[];bot:boolean};
export type ActionCapture={events:ActionType[];include_bots:boolean;excluded_channel_ids:string[];logChannel:string|null;botId:string};
export const actionId=(v:unknown):v is string=>typeof v==='string'&&/^\d{17,20}$/.test(v);
type Member={name:string;nick:string|null;roles:string[];joined:string|null;bot:boolean;at:number};
type Message={content:string|null;name:string;userId:string|null;bot:boolean;attachments:string[];attachmentKeys:string[];at:number};
const roles=(v:unknown):v is string[]=>Array.isArray(v)&&v.length<=250&&v.every(actionId)&&new Set(v).size===v.length;
const text=(v:string)=>v.replace(/\0/g,'').slice(0,16000);
const nickname=(v:unknown)=>typeof v==='string'?text(v).slice(0,100):null;
function label(user:any,prior='Unknown user'){return typeof user?.username==='string'?`${typeof user.global_name==='string'?user.global_name+' · ':''}@${user.username}`.replace(/\0/g,'').slice(0,200):prior;}
const attachments=(d:any)=>Array.isArray(d.attachments)?d.attachments.slice(0,10).map((a:any)=>typeof a?.filename==='string'?a.filename.replace(/\0/g,'').slice(0,255):'Attachment'):[];
const joined=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;

// Snapshots exist only in memory while enabled. Chunk/create payloads establish
// baselines, never join notifications. Never invent an old value for an unseen user.
export function createActionCapture(guildId:string,parent:(id:string)=>string|null=()=>null){
 const members=new Map<string,Member>(),messages=new Map<string,Message>();let session=randomUUID();
 const bound=<T>(map:Map<string,T>,id:string,value:T,max:number)=>{map.delete(id);map.set(id,value);while(map.size>max)map.delete(map.keys().next().value!);};
 const seed=(d:any,now:number)=>{
  const uid=d?.user?.id;if(!actionId(uid)||!roles(d.roles))return;
  if(!members.has(uid))bound(members,uid,{name:label(d.user),nick:nickname(d.nick),roles:d.roles,joined:joined(d.joined_at),bot:!!d.user.bot,at:now},20000);
 };
 const accept=(packet:unknown,c:ActionCapture,now=Date.now()):ActionEvent[]=>{
  if(!packet||typeof packet!=='object')return [];const p=packet as {t?:string;d?:any;s?:number},d=p.d;
  if(typeof p.t!=='string')return [];
  if(p.t==='READY'&&typeof d?.session_id==='string'){session=d.session_id;return [];}
  if(!d||d.guild_id!==guildId&&!(p.t==='GUILD_CREATE'&&d.id===guildId))return [];
  if(p.t?.startsWith('MESSAGE_')&&!c.events.some(type=>type==='message_edit'||type==='message_delete'))return [];
  if(p.t==='GUILD_CREATE'||p.t==='GUILD_MEMBERS_CHUNK'){
   if(Array.isArray(d.members))for(const m of d.members.slice(0,20000))seed(m,now);return [];
  }
  const base=(type:ActionType,userId:string|null,name:string,bot:boolean,channelId:string|null=null,messageId:string|null=null):ActionEvent=>({key:digest(`${session}:${p.s??randomUUID()}:${type}:${userId}:${messageId}`),type,userId,name,bot,channelId,parentId:channelId?parent(channelId):null,messageId,at:now});
  const out:ActionEvent[]=[];
  if(p.t==='MESSAGE_CREATE'||p.t==='MESSAGE_UPDATE'){
   if(!actionId(d.id)||!actionId(d.channel_id))return [];
   const old=messages.get(d.id),author=actionId(d.author?.id)?d.author.id:old?.userId??null;
   const current:Message={content:typeof d.content==='string'?text(d.content):old?.content??null,name:label(d.author,old?.name),userId:author,bot:typeof d.author?.bot==='boolean'?d.author.bot:old?.bot??false,attachments:Array.isArray(d.attachments)?attachments(d):old?.attachments??[],attachmentKeys:Array.isArray(d.attachments)?d.attachments.slice(0,10).map((a:any)=>actionId(a?.id)?a.id:String(a?.filename??'').slice(0,255)):old?.attachmentKeys??[],at:now};
   bound(messages,d.id,current,10000);
   const previous=old&&now-old.at<=7200000?old:undefined;
   const changed=previous?(typeof d.content==='string'&&previous.content!==current.content||Array.isArray(d.attachments)&&JSON.stringify(previous.attachmentKeys)!==JSON.stringify(current.attachmentKeys)):!!joined(d.edited_timestamp)&&(typeof d.content==='string'||Array.isArray(d.attachments));
   if(p.t==='MESSAGE_UPDATE'&&changed){
    const event=base('message_edit',author,current.name,current.bot,d.channel_id,d.id);
    event.key=digest(`edit:${d.id}:${typeof d.edited_timestamp==='string'?d.edited_timestamp:session+':'+p.s}:${current.content}:${JSON.stringify(current.attachmentKeys)}`);
    event.before=previous?.content??null;event.after=current.content;event.attachments=current.attachments;event.beforeAttachments=previous?.attachments;out.push(event);
   }
  }else if(p.t==='MESSAGE_DELETE'||p.t==='MESSAGE_DELETE_BULK'){
   if(!actionId(d.channel_id))return [];
   const ids=p.t==='MESSAGE_DELETE'?[d.id]:Array.isArray(d.ids)?d.ids.slice(0,100):[];
   for(const id of ids){if(!actionId(id))continue;const old=messages.get(id);messages.delete(id);
    const cached=old&&now-old.at<=7200000?old:undefined;
    const event=base('message_delete',cached?.userId??null,cached?.name??'Unknown user',cached?.bot??false,d.channel_id,id);
    event.key=digest('delete:'+id);event.before=cached?.content??null;event.attachments=cached?.attachments??[];out.push(event);
   }
  }else if(p.t==='GUILD_MEMBER_ADD'){
   if(!actionId(d.user?.id)||!joined(d.joined_at))return [];members.delete(d.user.id);seed(d,now);
   const event=base('member_join',d.user.id,label(d.user),!!d.user.bot);event.key=digest(`join:${d.user.id}:${joined(d.joined_at)}`);out.push(event);
  }else if(p.t==='GUILD_MEMBER_REMOVE'){
   if(!actionId(d.user?.id))return [];const old=members.get(d.user.id);members.delete(d.user.id);
   const event=base('member_leave',d.user.id,label(d.user,old?.name),!!d.user.bot||!!old?.bot);
   if(old?.joined)event.key=digest(`leave:${d.user.id}:${old.joined}`);out.push(event);
  }else if(p.t==='GUILD_MEMBER_UPDATE'){
   if(!actionId(d.user?.id)||!roles(d.roles))return [];const uid=d.user.id,old=members.get(uid);
   const current:Member={name:label(d.user,old?.name),nick:'nick'in d?nickname(d.nick):old?.nick??null,roles:d.roles,joined:joined(d.joined_at)??old?.joined??null,bot:typeof d.user.bot==='boolean'?d.user.bot:old?.bot??false,at:now};
   bound(members,uid,current,20000);
   if(old){
    if('nick'in d&&old.nick!==current.nick)out.push({...base('nickname_change',uid,current.name,current.bot),before:old.nick,after:current.nick});
    const added=current.roles.filter(id=>!old.roles.includes(id)),removed=old.roles.filter(id=>!current.roles.includes(id));
    if(added.length||removed.length)out.push({...base('role_change',uid,current.name,current.bot),added,removed});
   }
  }
  // Ignored channels retain no snapshot. Bot identity alone lets later deletes
  // respect bot exclusions without retaining the excluded message text.
  if(actionId(d.channel_id)&&(c.excluded_channel_ids.includes(d.channel_id)||c.excluded_channel_ids.includes(parent(d.channel_id)??'')||d.channel_id===c.logChannel)){
   if(actionId(d.id))messages.delete(d.id);return [];
  }
  if(actionId(d.id)){const m=messages.get(d.id);if(m&&(m.bot&&!c.include_bots||m.userId===c.botId)){m.content=null;m.attachments=[];}}
  return out.filter(event=>c.events.includes(event.type)&&event.userId!==c.botId&&(!event.bot||c.include_bots));
 };
 return {accept,reset:()=>{members.clear();messages.clear();},prune:(now=Date.now())=>{for(const [id,m] of messages)if(now-m.at>7200000)messages.delete(id);},sizes:()=>({members:members.size,messages:messages.size})};
}
