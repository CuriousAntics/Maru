import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import type {RESTPostAPIChannelMessageJSONBody} from 'discord.js';
import {postLock,postTx,postAudit} from './announcements.js';
import type {PostStaff} from './announcements.js';
import {digest} from './web-security.js';
import {getStaffAccess} from './staff-access.js';
import {logChannelId} from './server-settings.js';
import {actionTypes,actionNames,actionId,createActionCapture} from './action-log-events.js';
import type {ActionType,ActionEvent} from './action-log-events.js';
export type ActionSettings={enabled:boolean;events:ActionType[];include_bots:boolean;excluded_channel_ids:string[];revision:number};
export type ActionResources={memberEventsReady:boolean;channels:{id:string;name:string;usable:boolean}[]};
export type ActionJob={id:string;guild_id:string;event_type:ActionType;payload:ActionEvent;revision:number;channel_id:string;status:string;created_at:Date};
export type ActionLogDependencies={botId:()=>string;resources:()=>Promise<ActionResources>;warmMembers:()=>Promise<void>;parent:(id:string)=>string|null;send:(job:ActionJob,message:ActionMessage)=>Promise<string>};
export type ActionMessage={body:RESTPostAPIChannelMessageJSONBody;file?:Buffer};
export class ActionLogError extends Error{constructor(public readonly code:string){super(code);}}
const memberTypes:ActionType[]=['member_join','member_leave','nickname_change','role_change'];
export async function readActionSettings(pool:Pick<Pool,'query'>,guild:string):Promise<ActionSettings>{return (await pool.query<ActionSettings>('SELECT enabled,events,include_bots,excluded_channel_ids,revision FROM action_log_settings WHERE guild_id=$1',[guild])).rows[0]??{enabled:false,events:[...actionTypes],include_bots:false,excluded_channel_ids:[],revision:0};}
export async function actionDestination(pool:Pick<Pool,'query'>,guild:string){return logChannelId((await pool.query<{settings:Record<string,unknown>}>('SELECT settings FROM guild_settings WHERE guild_id=$1',[guild])).rows[0]?.settings??{});}
export async function saveActionSettings(pool:Pick<Pool,'connect'>,i:PostStaff&{revision:number;enabled:boolean;events:ActionType[];includeBots:boolean;excluded:string[];resources:()=>Promise<ActionResources>}){
 if(!Number.isInteger(i.revision)||i.revision<0||i.revision>=2147483647||typeof i.enabled!=='boolean'||typeof i.includeBots!=='boolean'||!Array.isArray(i.events)||i.events.some(t=>!actionTypes.includes(t))||new Set(i.events).size!==i.events.length||i.enabled&&!i.events.length||!Array.isArray(i.excluded)||i.excluded.length>500||i.excluded.some(id=>!actionId(id))||new Set(i.excluded).size!==i.excluded.length)throw new ActionLogError('INPUT');
 await postTx(pool,async db=>{
  await postLock(db,i.guildId);
  if(!(await db.query('SELECT 1 FROM dashboard_sessions WHERE guild_id=$1 AND user_id=$2 AND token_hash=$3 AND expires_at>NOW()',[i.guildId,i.actorId,digest(i.token)])).rowCount)throw new ActionLogError('SESSION_EXPIRED');
  const roles=await i.readRoles(i.actorId);if(!roles||await getStaffAccess(db,i.guildId,i.actorId,roles)!=='admin')throw new ActionLogError('STAFF_REQUIRED');
  const before=await readActionSettings(db,i.guildId);if(before.revision!==i.revision)throw new ActionLogError('STALE');
  if(i.enabled){const channel=await actionDestination(db,i.guildId),r=await i.resources();if(!channel||!r.channels.some(c=>c.id===channel&&c.usable))throw new ActionLogError('CHANNEL');if(i.events.some(t=>memberTypes.includes(t))&&!r.memberEventsReady)throw new ActionLogError('MEMBERS_DISABLED');}
  const events=actionTypes.filter(t=>i.events.includes(t)),excluded=[...i.excluded].sort();
  if(before.enabled===i.enabled&&before.include_bots===i.includeBots&&JSON.stringify([...before.events].sort())===JSON.stringify([...events].sort())&&JSON.stringify([...before.excluded_channel_ids].sort())===JSON.stringify(excluded))return;
  await db.query(`INSERT INTO action_log_settings(guild_id,enabled,events,include_bots,excluded_channel_ids,revision,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7)
   ON CONFLICT(guild_id) DO UPDATE SET enabled=$2,events=$3,include_bots=$4,excluded_channel_ids=$5,revision=$6,updated_by=$7,updated_at=NOW()`,[i.guildId,i.enabled,events,i.includeBots,excluded,i.revision+1,i.actorId]);
  await db.query("UPDATE action_log_jobs SET status='cancelled',payload='{}'::jsonb,finished_at=NOW() WHERE guild_id=$1 AND status='pending'",[i.guildId]);
  await postAudit(db,i.guildId,i.actorId,'ACTION_LOG_SETTINGS_CHANGED',{enabled:i.enabled,events,include_bots:i.includeBots,excluded_channel_ids:excluded,revision:i.revision+1});
 });
}

export async function enqueueActionLog(pool:Pick<Pool,'connect'>,guild:string,event:ActionEvent,revision:number,expectedChannel:string){
 if(!actionTypes.includes(event.type)||!/^[a-f0-9]{64}$/.test(event.key)||event.userId!==null&&!actionId(event.userId)||event.channelId!==null&&!actionId(event.channelId)||event.messageId!==null&&!actionId(event.messageId)||!Number.isFinite(event.at)||Date.now()-event.at>86400000||event.at>Date.now()+30000||JSON.stringify(event).length>100000)throw new ActionLogError('INPUT');
 return postTx(pool,async db=>{
  await postLock(db,guild);const s=await readActionSettings(db,guild),channel=await actionDestination(db,guild);
  if(!s.enabled||s.revision!==revision||!s.events.includes(event.type)||event.bot&&!s.include_bots||!channel||channel!==expectedChannel||event.channelId===channel||s.excluded_channel_ids.includes(event.channelId??'')||s.excluded_channel_ids.includes(event.parentId??''))return true;
  if((await db.query('SELECT 1 FROM action_log_jobs WHERE guild_id=$1 AND event_key=$2',[guild,event.key])).rowCount)return true;
  if(((await db.query("SELECT 1 FROM action_log_jobs WHERE guild_id=$1 AND status IN ('pending','sending') LIMIT 2000",[guild])).rowCount??0)>=2000)return false;
  await db.query('INSERT INTO action_log_jobs(guild_id,id,event_key,event_type,payload,revision,channel_id) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7) ON CONFLICT DO NOTHING',[guild,randomUUID(),event.key,event.type,JSON.stringify(event),revision,channel]);return true;
 });
}
const escaped=(value:string)=>value.replace(/([\\`*_~|>\[\](){}<>])/g,'\\$1').replace(/@/g,'@\u200b');
const clipped=(s:string,max=950)=>s.length>max?s.slice(0,max)+'… (full text attached)':s;
export function actionLogMessage(job:ActionJob):ActionMessage{
 const p=job.payload,fields:{name:string;value:string}[]=[];
 fields.push({name:'Member / author',value:escaped(p.name)+(p.userId?'\nID: '+p.userId:'\nIdentity unavailable')});
 if(p.channelId)fields.push({name:'Channel',value:`<#${p.channelId}>\nID: ${p.channelId}`});
 if(p.messageId)fields.push({name:'Message ID',value:p.messageId});
 const notes:string[]=[];let file:Buffer|undefined;
 if(p.type==='message_edit'||p.type==='message_delete'){
  const display=(v:string|null|undefined)=>v===null||v===undefined?'Unavailable — Maru did not have this text.':v===''?'(No text)':escaped(clipped(v,400));
  fields.push({name:p.type==='message_edit'?'Before edit':'Deleted text',value:display(p.before)});
  if(p.type==='message_edit')fields.push({name:'After edit',value:display(p.after)});
  if((p.before?.length??0)>400||(p.after?.length??0)>400)file=Buffer.from(`Maru action log\nMessage: ${p.messageId}\nChannel: ${p.channelId}\nAuthor: ${p.name} (${p.userId??'unknown'})\n\n${p.type==='message_edit'?'BEFORE EDIT':'DELETED TEXT'}\n${p.before??'[Unavailable]'}${p.type==='message_edit'?'\n\nAFTER EDIT\n'+(p.after??'[Unavailable]'):''}`,'utf8');
  if(p.attachments?.length)notes.push('Attachment filenames: '+escaped(p.attachments.map(s=>s.slice(0,80)).join(', ')).slice(0,900)+'. Files are not archived.');
  if(p.type==='message_edit'&&p.beforeAttachments&&JSON.stringify(p.beforeAttachments)!==JSON.stringify(p.attachments??[]))notes.push('Previous attachment filenames: '+escaped(p.beforeAttachments.map(s=>s.slice(0,80)).join(', ')).slice(0,900)+'. Files are not archived.');
  if(p.type==='message_delete')notes.push('Deleted by: unknown.');
 }else if(p.type==='nickname_change'){
  fields.push({name:'Before',value:escaped(p.before??'(No server nickname)')||'(Empty nickname)'},{name:'After',value:escaped(p.after??'(No server nickname)')||'(Empty nickname)'});
  notes.push('Changed by: unknown.');
 }else if(p.type==='role_change'){
  const list=(ids:string[]|undefined)=>ids?.length?ids.slice(0,15).map(id=>`<@&${id}> (${id})`).join('\n')+(ids.length>15?'\nFull list attached.':''):'None';
  fields.push({name:'Roles added',value:list(p.added).slice(0,1000)},{name:'Roles removed',value:list(p.removed).slice(0,1000)});
  if((p.added?.length??0)>15||(p.removed?.length??0)>15)file=Buffer.from(`Roles added:\n${(p.added??[]).join('\n')}\n\nRoles removed:\n${(p.removed??[]).join('\n')}`);
  notes.push('Changed by: unknown.');
 }else if(p.type==='member_leave')notes.push('This event does not identify whether the member left voluntarily, was kicked, or was banned.');
 if(p.type==='message_edit'&&p.channelId&&p.messageId)notes.push(`Message: https://discord.com/channels/${job.guild_id}/${p.channelId}/${p.messageId}`);
 return {body:{allowed_mentions:{parse:[],replied_user:false},nonce:digest('action-log:'+job.guild_id+':'+job.id).slice(0,25),enforce_nonce:true,embeds:[{title:actionNames[p.type],color:0xe6ad73,fields,description:notes.join('\n')||undefined,timestamp:new Date(p.at).toISOString(),footer:{text:'Maru action log · '+job.id}}]},file};
}

export async function deliverActionLog(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:ActionLogDependencies){
 await pool.query("UPDATE action_log_jobs SET status='unknown',payload='{}'::jsonb,finished_at=NOW() WHERE guild_id=$1 AND status='sending' AND started_at<NOW()-INTERVAL '2 minutes'",[guild]);
 await pool.query("UPDATE action_log_jobs SET status='cancelled',payload='{}'::jsonb,finished_at=NOW() WHERE guild_id=$1 AND status='pending' AND created_at<NOW()-INTERVAL '24 hours'",[guild]);
 const job=await postTx(pool,async db=>{
  await postLock(db,guild);const s=await readActionSettings(db,guild),channel=await actionDestination(db,guild);
  await db.query("UPDATE action_log_jobs SET status='cancelled',payload='{}'::jsonb,finished_at=NOW() WHERE guild_id=$1 AND status='pending' AND (revision<>$2 OR channel_id IS DISTINCT FROM $3 OR NOT $4)",[guild,s.revision,channel,s.enabled]);
  return (await db.query<ActionJob>(`UPDATE action_log_jobs SET status='sending',started_at=NOW() WHERE guild_id=$1 AND id=(SELECT id FROM action_log_jobs WHERE guild_id=$1 AND status='pending' AND available_at<=NOW() ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) AND status='pending' RETURNING *`,[guild])).rows[0];
 });if(!job)return;
 let status='cancelled',message:string|null=null,dispatched=false;
 try{
  const r=await deps.resources();
  if(!r.channels.some(c=>c.id===job.channel_id&&c.usable))throw new ActionLogError('CHANNEL');
  const s=await readActionSettings(pool,guild),channel=await actionDestination(pool,guild);
  if(s.enabled&&s.revision===job.revision&&channel===job.channel_id){
   const rendered=actionLogMessage(job);dispatched=true;status='unknown';message=await deps.send(job,rendered);if(!actionId(message))throw new Error('INVALID_RESPONSE');status='sent';
  }
 }catch(err){
  const code=err&&typeof err==='object'&&'code'in err?String(err.code):'';
  if(!dispatched&&!['CHANNEL'].includes(code)){
   await pool.query("UPDATE action_log_jobs SET status='pending',started_at=NULL,available_at=NOW()+INTERVAL '5 minutes' WHERE guild_id=$1 AND id=$2 AND status='sending'",[guild,job.id]);return;
  }
  status=['CHANNEL','10003','50001','50013','50035'].includes(code)?'failed':'unknown';
 }
 await pool.query("UPDATE action_log_jobs SET status=$3,message_id=$4,payload='{}'::jsonb,finished_at=NOW() WHERE guild_id=$1 AND id=$2 AND status='sending'",[guild,job.id,status,message]);
 if(status==='failed')console.error('Action log delivery was rejected. Check log channel access and permissions.');
 if(status==='unknown')console.error('Action log delivery is unconfirmed. Inspect the Discord log channel before posting manually.');
}

export function startActionLogWorker(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:ActionLogDependencies,ready:()=>boolean){
 const capture=createActionCapture(guild,deps.parent),queue=new Map<string,{event:ActionEvent;revision:number;destination:string}>();
 let stopping=false,healthy=false,epoch=0,work:Promise<unknown>|undefined,settings:ActionSettings|undefined,channel:string|null=null,warmed=false,warm:Promise<void>|undefined,lastWarm=0,lastPrune=0;
 const reset=()=>{capture.reset();warmed=false;epoch++;lastWarm=0;};
 const tick=async()=>{
  const next=await readActionSettings(pool,guild),destination=await actionDestination(pool,guild);
  if(!next.enabled||!destination){reset();queue.clear();}else if(!settings?.enabled||settings.revision!==next.revision||channel!==destination){reset();queue.clear();}
  settings=next;channel=destination;healthy=true;
  if(next.enabled&&destination&&next.events.some(t=>memberTypes.includes(t))&&!warmed&&!warm&&Date.now()-lastWarm>30000){
   lastWarm=Date.now();const generation=epoch;warm=deps.warmMembers().then(()=>{if(generation===epoch)warmed=true;}).catch(()=>console.error('Action log member baseline is unavailable; uncached old values cannot be reconstructed.')).finally(()=>{warm=undefined;});
  }
  for(const [key,item] of [...queue].slice(0,20)){
   if(Date.now()-item.event.at>86400000){queue.delete(key);continue;}
   if(!await enqueueActionLog(pool,guild,item.event,item.revision,item.destination))break;queue.delete(key);
  }
  await deliverActionLog(pool,guild,deps);
  if(Date.now()-lastPrune>60000){capture.prune();await pool.query("DELETE FROM action_log_jobs WHERE guild_id=$1 AND finished_at<NOW()-INTERVAL '7 days'",[guild]);lastPrune=Date.now();}
 };
 const timer=setInterval(()=>{if(stopping||work||!ready())return;work=tick().catch(()=>{healthy=false;reset();console.error('Action log work is waiting for Discord or the database.');}).finally(()=>{work=undefined;});},2000);timer.unref();
 return {reset,accept:(packet:unknown)=>{
  if(stopping||!healthy||!ready()||!settings?.enabled||!channel)return;
  for(const event of capture.accept(packet,{...settings,logChannel:channel,botId:deps.botId()})){
   if(queue.has(event.key))continue;
   if(queue.size<1000)queue.set(event.key,{event,revision:settings.revision,destination:channel});else console.error('Action log intake is full; an event was dropped.');
  }
 },stop:async()=>{stopping=true;clearInterval(timer);await work;capture.reset();for(const [key,item] of queue){await enqueueActionLog(pool,guild,item.event,item.revision,item.destination);queue.delete(key);}},pending:()=>queue.size};
}
