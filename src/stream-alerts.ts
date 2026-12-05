import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {digest} from './web-security.js';
import {getStaffAccess} from './staff-access.js';
import {postTx,postLock,postAudit,postId,postUuid,postContent,checkPostChannel} from './announcements.js';
import type {PostDependencies,PostPayload,PostStaff,AnnouncementRun} from './announcements.js';
import {StreamError,streamAccount} from './stream-providers.js';
import type {StreamProviderName,StreamSource,StreamEvent,StreamProvider} from './stream-providers.js';
export {StreamError} from './stream-providers.js';
export const streamTemplates={twitch:'🔴 {account} is live on Twitch!\n{title}\n{url}',youtube:'📺 New YouTube upload from {account}:\n{title}\n{url}'};
export type StreamAlert={id:string;provider:StreamProviderName;account_input:string;source:StreamSource|null;enabled:boolean;deleted:boolean;channel_id:string|null;role_ids:string[];everyone:boolean;here:boolean;template:string;poll_minutes:number;revision:number;updated_by:string;initialized:boolean;last_poll_at:Date|null;next_poll_at:Date;error_code:string|null};
export type StreamAlertJob={id:string;alert_id:string;revision:number;event_key:string;event:StreamEvent;created_at:Date;status:string;message_id:string|null;channel_id:string};
export type StreamAlertDependencies={providers:Record<StreamProviderName,StreamProvider>;discord:PostDependencies};
function escapeText(text:string){return text.replace(/([\\`*_~|>\[\](){}<>])/g,'\\$1').replace(/@/g,'@\u200b');}
export function validateStreamTemplate(template:string){if(typeof template!=='string'||!template.trim()||template.length>1000||/[{}]/.test(template.replace(/\{(?:account|title|url|game)\}/g,''))||!template.includes('{url}'))throw new StreamError('TEMPLATE');}
export function streamPayload(rule:Pick<StreamAlert,'template'|'role_ids'|'everyone'|'here'>,event:StreamEvent):PostPayload{
 validateStreamTemplate(rule.template);
 const values:Record<string,string>={account:escapeText(event.account.slice(0,100)),title:escapeText(event.title.slice(0,140)),url:event.url,game:escapeText(event.game.slice(0,100))};
 const content=rule.template.replace(/\{(account|title|url|game)\}/g,(_,key:string)=>values[key]!);
 const payload:PostPayload={content,roles:rule.role_ids,everyone:rule.everyone,here:rule.here,embeds:[],files:[],retained:[]};if(postContent(payload).length>2000)throw new StreamError('TEMPLATE');return payload;
}
export async function saveStreamAlert(pool:Pick<Pool,'connect'>,i:PostStaff&{id:string;revision:number;action:'save'|'delete';provider:StreamProviderName;account:string;enabled:boolean;channel:string|null;roles:string[];everyone:boolean;here:boolean;template:string;minutes:number;confirmation?:string;deps:StreamAlertDependencies}){
 if(!postUuid(i.id)||!Number.isInteger(i.revision)||i.revision<0||i.revision>=2147483647||!['save','delete'].includes(i.action)||!['twitch','youtube'].includes(i.provider))throw new StreamError('INPUT');
 if(i.action==='save'){
  validateStreamTemplate(i.template);streamAccount(i.provider,i.account);
  if(typeof i.enabled!=='boolean'||typeof i.everyone!=='boolean'||typeof i.here!=='boolean'||i.channel!==null&&!postId(i.channel)||!Array.isArray(i.roles)||i.roles.length>20||i.roles.some(v=>!postId(v))||new Set(i.roles).size!==i.roles.length||!Number.isInteger(i.minutes)||i.minutes<(i.provider==='youtube'?5:1)||i.minutes>60)throw new StreamError('INPUT');
  streamPayload({template:i.template,role_ids:i.roles,everyone:i.everyone,here:i.here},{key:'example',id:'example',account:'*'.repeat(100),title:'*'.repeat(140),url:'https://www.twitch.tv/'+'x'.repeat(25),publishedAt:new Date().toISOString(),game:i.provider==='twitch'?'*'.repeat(100):''});
 }
 await postTx(pool,async db=>{
  await postLock(db,i.guildId);
  if(!(await db.query('SELECT 1 FROM dashboard_sessions WHERE guild_id=$1 AND user_id=$2 AND token_hash=$3 AND expires_at>NOW()',[i.guildId,i.actorId,digest(i.token)])).rowCount)throw new StreamError('SESSION_EXPIRED');
  const roles=await i.readRoles(i.actorId);if(!roles||await getStaffAccess(db,i.guildId,i.actorId,roles)!=='admin')throw new StreamError('STAFF_REQUIRED');
  const old=(await db.query<StreamAlert>('SELECT * FROM stream_alerts WHERE guild_id=$1 AND id=$2',[i.guildId,i.id])).rows[0];
  if(old?.deleted||(old?.revision??0)!==i.revision)throw new StreamError('STALE');
  if((await db.query("SELECT 1 FROM stream_alert_jobs WHERE guild_id=$1 AND alert_id=$2 AND status='sending'",[i.guildId,i.id])).rowCount)throw new StreamError('BUSY');
  if(i.action==='delete'){
   if(!old)throw new StreamError('NOT_FOUND');if(i.confirmation!=='DELETE')throw new StreamError('CONFIRM');
   await db.query('UPDATE stream_alerts SET enabled=FALSE,deleted=TRUE,revision=revision+1,updated_by=$3,updated_at=NOW() WHERE guild_id=$1 AND id=$2',[i.guildId,i.id,i.actorId]);
  }else{
   if(!old&&Number((await db.query<{count:string}>('SELECT count(*) FROM stream_alerts WHERE guild_id=$1 AND NOT deleted',[i.guildId])).rows[0]!.count)>=50)throw new StreamError('LIMIT');
   const account=streamAccount(i.provider,i.account),same=old?.provider===i.provider&&old.account_input===account;
   let source=same?old!.source:null;
   if(i.enabled){const provider=i.deps.providers[i.provider];if(!provider.ready)throw new StreamError('NOT_READY');source=await provider.resolve(account);checkPostChannel(await i.deps.discord.resources(i.channel??''),i.channel??'',streamPayload({template:i.template,role_ids:i.roles,everyone:i.everyone,here:i.here},{key:'example',id:'example',account:source.name,title:'Example stream or upload',url:source.url,publishedAt:new Date().toISOString(),game:''}));}
   const unchanged=old&&old.enabled===i.enabled&&same&&JSON.stringify(old.source&&[old.source.id,old.source.name,old.source.url,old.source.playlist??null])===JSON.stringify(source&&[source.id,source.name,source.url,source.playlist??null])&&old.channel_id===i.channel&&JSON.stringify([...old.role_ids].sort())===JSON.stringify([...i.roles].sort())&&old.everyone===i.everyone&&old.here===i.here&&old.template===i.template&&old.poll_minutes===i.minutes;
   if(unchanged)return;
   const initialized=!!(old?.enabled&&i.enabled&&same&&old.source?.id===source?.id&&old.initialized);
   await db.query(`INSERT INTO stream_alerts(guild_id,id,provider,account_input,source,enabled,channel_id,role_ids,everyone,here,template,poll_minutes,revision,updated_by,initialized)
    VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
    ON CONFLICT(guild_id,id) DO UPDATE SET provider=$3,account_input=$4,source=$5::jsonb,enabled=$6,channel_id=$7,role_ids=$8,everyone=$9,here=$10,template=$11,poll_minutes=$12,revision=$13,updated_by=$14,initialized=$15,updated_at=NOW(),next_poll_at=NOW(),error_code=NULL`,[i.guildId,i.id,i.provider,account,source?JSON.stringify(source):null,i.enabled,i.channel,i.roles,i.everyone,i.here,i.template,i.minutes,i.revision+1,i.actorId,initialized]);
  }
  await db.query("UPDATE stream_alert_jobs SET status='cancelled' WHERE guild_id=$1 AND alert_id=$2 AND status='pending'",[i.guildId,i.id]);
  await postAudit(db,i.guildId,i.actorId,'STREAM_ALERT_CHANGED',{alert_id:i.id,revision:i.revision+1,action:i.action,enabled:i.action==='save'&&i.enabled,provider:i.provider,channel_id:i.channel});
 });
}
export async function pollStreamAlert(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:StreamAlertDependencies,now=Date.now()){
 const rule=await postTx(pool,async db=>{
  await postLock(db,guild);const r=(await db.query<StreamAlert>('SELECT * FROM stream_alerts WHERE guild_id=$1 AND enabled AND NOT deleted AND next_poll_at<=$2 ORDER BY next_poll_at,id LIMIT 1 FOR UPDATE',[guild,new Date(now)])).rows[0];
  if(r)await db.query("UPDATE stream_alerts SET next_poll_at=$3::timestamptz+$4::integer*INTERVAL '1 minute' WHERE guild_id=$1 AND id=$2",[guild,r.id,new Date(now),r.poll_minutes]);return r;
 });if(!rule)return;
 let events:StreamEvent[];
 try{const provider=deps.providers[rule.provider];if(!provider.ready)throw new StreamError('NOT_READY');if(!rule.source)throw new StreamError('PROVIDER_DATA');events=await provider.poll(rule.source);
  if(events.length>50||events.some(e=>typeof e.key!=='string'||e.key.length>200||!e.key.startsWith(rule.provider+':'+rule.source!.id+':')||!Number.isFinite(Date.parse(e.publishedAt))))throw new StreamError('PROVIDER_DATA');
 }catch(err){const code=err instanceof StreamError?err.code:'PROVIDER_UNAVAILABLE';await pool.query("UPDATE stream_alerts SET error_code=$4,last_poll_at=$5,next_poll_at=$5::timestamptz+INTERVAL '30 minutes' WHERE guild_id=$1 AND id=$2 AND revision=$3 AND enabled",[guild,rule.id,rule.revision,code,new Date(now)]);return;}
 await postTx(pool,async db=>{
  await postLock(db,guild);const current=(await db.query<StreamAlert>('SELECT * FROM stream_alerts WHERE guild_id=$1 AND id=$2',[guild,rule.id])).rows[0];if(!current?.enabled||current.deleted||current.revision!==rule.revision)return;
  for(const event of events){const inserted=await db.query('INSERT INTO stream_alert_seen(guild_id,alert_id,event_key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_key',[guild,rule.id,event.key]);
   const age=now-Date.parse(event.publishedAt);if(!inserted.rowCount||!current.initialized||age<0||age>86400000)continue;
   await db.query('INSERT INTO stream_alert_jobs(guild_id,id,alert_id,revision,event_key,event,channel_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7) ON CONFLICT DO NOTHING',[guild,randomUUID(),rule.id,rule.revision,event.key,JSON.stringify(event),rule.channel_id]);
   await postAudit(db,guild,rule.updated_by,'STREAM_ALERT_QUEUED',{alert_id:rule.id,event_key:event.key,provider:rule.provider});
  }
  await db.query('UPDATE stream_alerts SET initialized=TRUE,last_poll_at=$4,error_code=NULL WHERE guild_id=$1 AND id=$2 AND revision=$3',[guild,rule.id,rule.revision,new Date(now)]);
 });
}
export async function deliverStreamAlert(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:StreamAlertDependencies,now=Date.now()){
 await pool.query("UPDATE stream_alert_jobs SET status='unknown' WHERE guild_id=$1 AND status='sending' AND started_at<NOW()-INTERVAL '2 minutes'",[guild]);
 const job=await postTx(pool,async db=>{
  await postLock(db,guild);const j=(await db.query<StreamAlertJob>(`UPDATE stream_alert_jobs SET status='sending',started_at=NOW() WHERE guild_id=$1 AND id=(SELECT id FROM stream_alert_jobs WHERE guild_id=$1 AND status='pending' AND available_at<=$2 ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) AND status='pending' RETURNING *`,[guild,new Date(now)])).rows[0];
  if(j)await postAudit(db,guild,'system','STREAM_ALERT_DISPATCH',{alert_id:j.alert_id,job_id:j.id,event_key:j.event_key});return j;
 });if(!job)return;
 let status='cancelled',messageId:string|null=null,dispatched=false;
 try{const r=(await pool.query<StreamAlert>('SELECT * FROM stream_alerts WHERE guild_id=$1 AND id=$2',[guild,job.alert_id])).rows[0];
  const roles=r?await deps.discord.readRoles(r.updated_by):null;
  if(r?.enabled&&!r.deleted&&r.revision===job.revision&&r.source&&roles&&await getStaffAccess(pool,guild,r.updated_by,roles)==='admin'&&now-Date.parse(job.event.publishedAt)<=86400000){
   const payload=streamPayload(r,job.event);checkPostChannel(await deps.discord.resources(r.channel_id??''),r.channel_id??'',payload);
   if(await deps.providers[r.provider].current(r.source,job.event)){
    // Re-read after external checks so a concurrent setting change cannot quietly use an older revision.
    const check=(await pool.query<StreamAlert>('SELECT * FROM stream_alerts WHERE guild_id=$1 AND id=$2',[guild,r.id])).rows[0];
    if(check?.enabled&&!check.deleted&&check.revision===r.revision){status='unknown';dispatched=true;messageId=await deps.discord.send({id:job.id,post_id:job.alert_id,actor_id:r.updated_by,revision:r.revision,channel_id:job.channel_id,payload,kind:'send',target_id:null,expected_hash:null,due_at:job.created_at,status:'sending',message_id:null} satisfies AnnouncementRun,[]);if(!postId(messageId))throw new Error('INVALID_MESSAGE');status='sent';}
   }
  }
 }catch(err){const code=err&&typeof err==='object'&&'code'in err?String(err.code):'';status=['10003','10008','50001','50013','50035','CHANNEL','TEMPLATE'].includes(code)?'failed':dispatched?'unknown':'pending';}
 await postTx(pool,async db=>{const changed=await db.query("UPDATE stream_alert_jobs SET status=$3,message_id=$4,available_at=$5,started_at=CASE WHEN $3='pending' THEN NULL ELSE started_at END WHERE guild_id=$1 AND id=$2 AND status='sending'",[guild,job.id,status,messageId,new Date(now+(status==='pending'?300000:0))]);if(changed.rowCount)await postAudit(db,guild,'system','STREAM_ALERT_RESULT',{alert_id:job.alert_id,job_id:job.id,event_key:job.event_key,status,message_id:messageId});});
}
export function startStreamAlertWorker(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:StreamAlertDependencies,ready:()=>boolean){let stopping=false,work:Promise<unknown>|undefined;const timer=setInterval(()=>{if(stopping||work||!ready())return;work=(async()=>{await pollStreamAlert(pool,guild,deps);await deliverStreamAlert(pool,guild,deps);})().catch(()=>console.error('Stream alerts are waiting for Discord or the database.')).finally(()=>{work=undefined;});},5000);timer.unref();return {stop:async()=>{stopping=true;clearInterval(timer);await work;}};}
