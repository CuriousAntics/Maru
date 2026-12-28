import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {postTx,postAudit,postId,postUuid} from './announcements.js';
import type {PostStaff} from './announcements.js';
import {getStaffAccess} from './staff-access.js';
import {digest} from './web-security.js';
export type MailPool=Pick<Pool,'query'|'connect'>;
export class ModmailError extends Error {constructor(public readonly code:string){super(code);}}
export type MailSettings={guild_id:string;enabled:boolean;staff_channel:string|null;log_channel:string|null;panel_channel:string|null;revision:number};
export type MailTicket={id:string;guild_id:string;user_id:string;staff_channel:string;log_channel:string;thread_id:string|null;state:'opening'|'open'|'closing'|'closed';close_reason:string|null;closed_by:string|null;transcript_id:string|null;created_at:Date;closed_at:Date|null};
export type MailEntry={seq:string;ticket_id:string;source_id:string;actor_id:string;kind:'member'|'reply'|'note'|'close';body:string;created_at:Date;delivery_state?:string|null};
export type MailJob={seq:string;id:string;guild_id:string;ticket_id:string|null;entry_seq:string|null;kind:'open'|'member'|'reply'|'transcript'|'archive'|'panel'|'receipt'|'closed_notice';actor_id:string;target_channel:string|null;state:string;result_id:string|null};
export type MailChannel={id:string;name:string;staff:boolean;log:boolean;panel:boolean};
export type MailDeps={
 resources:(guild:string)=>Promise<MailChannel[]>;
 member:(guild:string,user:string)=>Promise<{roles:string[];bot:boolean}|null>;
 deliver:(job:MailJob,ticket:MailTicket|null,entry:MailEntry|null,entries:MailEntry[])=>Promise<string>;
};
export const mailText=(text:string,max=4000)=>{if(typeof text!=='string'||!text.trim()||text.length>max||text.includes('\0'))throw new ModmailError('TEXT');return text.trim();};
export const mailMarker=(job:Pick<MailJob,'id'>)=>`Maru Modmail · ${job.id}`;
export async function mailLock(db:PoolClient,key:string){await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['maru-modmail:'+key]);}
export async function mailSettings(db:Pick<Pool,'query'>,guild:string):Promise<MailSettings>{return (await db.query<MailSettings>('SELECT * FROM modmail_settings WHERE guild_id=$1',[guild])).rows[0]??{guild_id:guild,enabled:false,staff_channel:null,log_channel:null,panel_channel:null,revision:0};}
export async function mailStaff(db:Pick<Pool,'query'>,deps:Pick<MailDeps,'member'>,guild:string,user:string,admin=false){const member=await deps.member(guild,user);const access=member&&!member.bot?await getStaffAccess(db,guild,user,member.roles):'none';if(access==='none'||admin&&access!=='admin')throw new ModmailError('STAFF');}
export async function mailSession(db:Pick<Pool,'query'>,i:PostStaff){if(!(await db.query('SELECT 1 FROM dashboard_sessions WHERE guild_id=$1 AND user_id=$2 AND token_hash=$3 AND expires_at>NOW()',[i.guildId,i.actorId,digest(i.token)])).rowCount)throw new ModmailError('SESSION');}
async function enqueue(db:PoolClient,guild:string,ticket:string|null,kind:MailJob['kind'],actor:string,entry:string|null=null,target:string|null=null){const id=randomUUID();await db.query('INSERT INTO modmail_jobs(id,guild_id,ticket_id,kind,actor_id,entry_seq,target_channel) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,guild,ticket,kind,actor,entry,target]);return id;}
export async function saveMailSettings(pool:MailPool,i:PostStaff&{revision:number;enabled:boolean;staff:string;log:string;panel:string;deps:MailDeps}){
 if(!Number.isSafeInteger(i.revision)||i.revision<0||typeof i.enabled!=='boolean')throw new ModmailError('INPUT');
 return postTx(pool,async db=>{await mailLock(db,i.guildId);await mailSession(db,i);await mailStaff(db,i.deps,i.guildId,i.actorId,true);const old=await mailSettings(db,i.guildId);if(old.revision!==i.revision)throw new ModmailError('STALE');
  if([i.staff,i.log,i.panel].some(v=>v&&!postId(v)))throw new ModmailError('INPUT');
  if(i.enabled){const r=await i.deps.resources(i.guildId);if(!postId(i.staff)||!postId(i.log)||!postId(i.panel)||i.staff===i.log||!r.some(c=>c.id===i.staff&&c.staff)||!r.some(c=>c.id===i.log&&c.log)||!r.some(c=>c.id===i.panel&&c.panel))throw new ModmailError('CHANNEL');}
  await db.query(`INSERT INTO modmail_settings(guild_id,enabled,staff_channel,log_channel,panel_channel,revision,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(guild_id) DO UPDATE SET enabled=$2,staff_channel=$3,log_channel=$4,panel_channel=$5,revision=$6,updated_by=$7,updated_at=NOW()`,[i.guildId,i.enabled,i.staff||null,i.log||null,i.panel||null,i.revision+1,i.actorId]);
  await postAudit(db,i.guildId,i.actorId,'MODMAIL_SETTINGS',{revision:i.revision+1,enabled:i.enabled,staff:i.staff,log:i.log,panel:i.panel});
 });
}
export async function publishMailPanel(pool:MailPool,i:PostStaff&{revision:number;deps:MailDeps}){return postTx(pool,async db=>{await mailLock(db,i.guildId);await mailSession(db,i);await mailStaff(db,i.deps,i.guildId,i.actorId,true);const s=await mailSettings(db,i.guildId);if(s.revision!==i.revision)throw new ModmailError('STALE');if(!s.enabled||!s.panel_channel)throw new ModmailError('DISABLED');if((await db.query("SELECT 1 FROM modmail_jobs WHERE guild_id=$1 AND kind='panel' AND state IN ('pending','sending','unknown')",[i.guildId])).rowCount)throw new ModmailError('BUSY');const id=await enqueue(db,i.guildId,null,'panel',i.actorId,null,s.panel_channel);await postAudit(db,i.guildId,i.actorId,'MODMAIL_PANEL_QUEUED',{job:id});});}
export async function stageMail(pool:MailPool,user:string,source:string,body:string){
 if(!postId(user)||!postId(source))throw new ModmailError('INPUT');const text=mailText(body,16000);
 // Bounded, durable unselected messages. No DM content is written to application logs.
 return postTx(pool,async db=>{await mailLock(db,'dm:'+user);await db.query("DELETE FROM modmail_inbox WHERE created_at<NOW()-INTERVAL '1 day'");const rate=await db.query("SELECT 1 FROM modmail_inbox WHERE user_id=$1 AND created_at>NOW()-INTERVAL '5 minutes' LIMIT 30",[user]);if((rate.rowCount??0)>=30)throw new ModmailError('RATE');const old=(await db.query('SELECT 1 FROM modmail_inbox WHERE id=$1 AND user_id=$2',[source,user])).rowCount;if(old)return false;const n=await db.query('SELECT 1 FROM modmail_inbox WHERE user_id=$1 AND selected_guild IS NULL LIMIT 20',[user]);if((n.rowCount??0)>=20)throw new ModmailError('LIMIT');await db.query('INSERT INTO modmail_inbox(id,user_id,body) VALUES($1,$2,$3)',[source,user,text]);return true;});
}
export async function acceptMail(pool:MailPool,i:{guild:string;user:string;source:string;deps:MailDeps}){
 return postTx(pool,async db=>{await mailLock(db,'dm:'+i.user);await mailLock(db,i.guild);const inbox=(await db.query<{body:string;selected_guild:string|null}>('SELECT body,selected_guild FROM modmail_inbox WHERE id=$1 AND user_id=$2 AND created_at>NOW()-INTERVAL \'1 day\' FOR UPDATE',[i.source,i.user])).rows[0];if(!inbox)throw new ModmailError('EXPIRED');if(inbox.selected_guild){if(inbox.selected_guild!==i.guild)throw new ModmailError('ROUTED');return;}
 const s=await mailSettings(db,i.guild);if(!s.enabled||!s.staff_channel||!s.log_channel)throw new ModmailError('DISABLED');const member=await i.deps.member(i.guild,i.user);if(!member||member.bot)throw new ModmailError('MEMBER');
 let t=(await db.query<MailTicket>("SELECT * FROM modmail_tickets WHERE guild_id=$1 AND user_id=$2 AND state<>'closed'",[i.guild,i.user])).rows[0];
 if(t?.state==='closing')throw new ModmailError('CLOSING');if(!t){if((await db.query("SELECT 1 FROM modmail_tickets WHERE guild_id=$1 AND state<>'closed' LIMIT 200",[i.guild])).rowCount===200)throw new ModmailError('CAPACITY');const id=randomUUID();t=(await db.query<MailTicket>('INSERT INTO modmail_tickets(id,guild_id,user_id,staff_channel,log_channel) VALUES($1,$2,$3,$4,$5) RETURNING *',[id,i.guild,i.user,s.staff_channel,s.log_channel])).rows[0]!;await enqueue(db,i.guild,id,'open',i.user);await postAudit(db,i.guild,i.user,'MODMAIL_OPENED',{ticket:id});}
 const e=(await db.query<MailEntry>("INSERT INTO modmail_entries(ticket_id,source_id,actor_id,kind,body) VALUES($1,$2,$3,'member',$4) RETURNING *",[t.id,i.source,i.user,inbox.body])).rows[0]!;await enqueue(db,i.guild,t.id,'member',i.user,e.seq);await db.query(`UPDATE modmail_inbox SET selected_guild=$2,body='' WHERE id=$1`,[i.source,i.guild]);await db.query('INSERT INTO modmail_routes(user_id,guild_id) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET guild_id=$2',[i.user,i.guild]);return t.id;
 });
}
export async function staffMail(pool:MailPool,i:{guild:string;ticket:string;thread:string;actor:string;source:string;kind:'reply'|'close';body:string;deps:MailDeps}){
 if(!postUuid(i.ticket)||!postId(i.source))throw new ModmailError('INPUT');const text=mailText(i.body,i.kind==='reply'?1800:1000);
 return postTx(pool,async db=>{await mailLock(db,i.guild);await mailStaff(db,i.deps,i.guild,i.actor);const t=(await db.query<MailTicket>('SELECT * FROM modmail_tickets WHERE id=$1 AND guild_id=$2 AND thread_id=$3 FOR UPDATE',[i.ticket,i.guild,i.thread])).rows[0];if(!t||t.state!=='open')throw new ModmailError('CLOSED');if((await db.query('SELECT 1 FROM modmail_entries WHERE source_id=$1',[i.source])).rowCount)return;
 if((await db.query("SELECT 1 FROM modmail_jobs WHERE ticket_id=$1 AND state IN ('unknown','failed')",[t.id])).rowCount)throw new ModmailError('BLOCKED');
 const entry=(await db.query<MailEntry>('INSERT INTO modmail_entries(ticket_id,source_id,actor_id,kind,body) VALUES($1,$2,$3,$4,$5) RETURNING *',[t.id,i.source,i.actor,i.kind,text])).rows[0]!;
 if(i.kind==='close'){await db.query("UPDATE modmail_tickets SET state='closing',closed_by=$2,close_reason=$3 WHERE id=$1",[t.id,i.actor,text]);await enqueue(db,i.guild,t.id,'transcript',i.actor);await enqueue(db,i.guild,t.id,'archive',i.actor);await enqueue(db,i.guild,t.id,'closed_notice',i.actor);}else {await enqueue(db,i.guild,t.id,'reply',i.actor,entry.seq);await enqueue(db,i.guild,t.id,'receipt',i.actor,entry.seq);}
 await postAudit(db,i.guild,i.actor,'MODMAIL_'+(i.kind==='close'?'CLOSE_QUEUED':'REPLY_QUEUED'),{ticket:t.id,entry:entry.seq});
 });
}
export async function noteMail(pool:MailPool,guild:string,thread:string,source:string,actor:string,body:string,deps:MailDeps){
 return postTx(pool,async db=>{await mailLock(db,guild);const t=(await db.query<MailTicket>("SELECT * FROM modmail_tickets WHERE guild_id=$1 AND thread_id=$2 AND state='open'",[guild,thread])).rows[0];if(!t)return;await mailStaff(db,deps,guild,actor);await db.query("INSERT INTO modmail_entries(ticket_id,source_id,actor_id,kind,body) VALUES($1,$2,$3,'note',$4) ON CONFLICT(source_id) DO NOTHING",[t.id,source,actor,mailText(body,16000)]);});
}
export type MailTranscriptNames={server?:string;member?:string;closedBy?:string};
export function mailIdentity(name:string|undefined,id:string){const label=typeof name==='string'?name.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g,' ').replace(/\s+/g,' ').trim().slice(0,200):'';return label?`${label} (${id})`:id;}
export function mailTranscript(t:MailTicket,entries:MailEntry[],names:MailTranscriptNames={}){return Buffer.from([`Maru Modmail transcript`, `Ticket: ${t.id}`,`Server: ${mailIdentity(names.server,t.guild_id)}`,`Member: ${mailIdentity(names.member,t.user_id)}`,`Opened: ${new Date(t.created_at).toISOString()}`,`Closed by: ${t.closed_by?mailIdentity(names.closedBy,t.closed_by):'pending'}`,`Reason: ${t.close_reason??''}`,`Staff identities and internal notes below are private.`, `This records messages received by Maru; edits/deletions and offline messages are not backfilled. Attachment URLs are references, not permanent file backups.`, ...entries.map(e=>`\n[${new Date(e.created_at).toISOString()}] ${e.kind.toUpperCase()}${e.delivery_state?' ('+e.delivery_state+')':''} | ${e.actor_id}\n${e.body}`)].join('\n'),'utf8');}
export async function stepMail(pool:MailPool,guild:string,deps:MailDeps){
 const connection=await pool.connect();let locked=false;try{
 await connection.query("DELETE FROM modmail_inbox WHERE created_at<NOW()-INTERVAL '1 day'");
 locked=!!(await connection.query<{locked:boolean}>('SELECT pg_try_advisory_lock(hashtext($1)) AS locked',['maru-modmail-worker:'+guild])).rows[0]?.locked;if(!locked)return;
 // Never automatically repeat a message/thread creation after a crash or an uncertain response.
 await connection.query("UPDATE modmail_jobs SET state='unknown',error='INTERRUPTED' WHERE guild_id=$1 AND state='sending'",[guild]);
 const job=await postTx(pool,async db=>{await mailLock(db,guild);const j=(await db.query<MailJob>(`SELECT j.* FROM modmail_jobs j WHERE j.guild_id=$1 AND j.state='pending' AND NOT EXISTS(SELECT 1 FROM modmail_jobs earlier WHERE earlier.guild_id=j.guild_id AND earlier.ticket_id=j.ticket_id AND earlier.seq<j.seq AND earlier.state NOT IN ('sent','cancelled')) ORDER BY j.seq LIMIT 1 FOR UPDATE`,[guild])).rows[0];if(!j)return;
 await db.query("UPDATE modmail_jobs SET state='sending',started_at=NOW() WHERE id=$1",[j.id]);await postAudit(db,guild,j.actor_id,'MODMAIL_DISPATCH',{job:j.id,kind:j.kind,ticket:j.ticket_id});return j;});if(!job)return;
 let dispatched=false;
 try{
 const t=job.ticket_id?(await pool.query<MailTicket>('SELECT * FROM modmail_tickets WHERE id=$1 AND guild_id=$2',[job.ticket_id,guild])).rows[0]??null:null;
 const entry=job.entry_seq?(await pool.query<MailEntry>('SELECT * FROM modmail_entries WHERE seq=$1 AND ticket_id=$2',[job.entry_seq,job.ticket_id])).rows[0]??null:null;
 if(job.ticket_id&&!t)throw new ModmailError('TICKET');
 if(['reply','transcript','panel'].includes(job.kind))await mailStaff(pool,deps,guild,job.actor_id,job.kind==='panel');
 if(job.kind==='open'&&(!t||t.state!=='opening')||['member','reply'].includes(job.kind)&&(!t?.thread_id||!entry)||job.kind==='archive'&&!t?.transcript_id)throw new ModmailError('STATE');
 const r=await deps.resources(guild);if(t&&(!r.some(c=>c.id===t.staff_channel&&c.staff)||!r.some(c=>c.id===t.log_channel&&c.log)))throw new ModmailError('PRIVACY');
 if(job.kind==='panel'){const s=await mailSettings(pool,guild);if(!s.enabled||s.panel_channel!==job.target_channel||!r.some(c=>c.id===job.target_channel&&c.panel))throw new ModmailError('DISABLED');}
 const entries=job.kind==='transcript'?(await pool.query<MailEntry>("SELECT e.*,(SELECT j.state FROM modmail_jobs j WHERE j.entry_seq=e.seq AND j.kind IN ('member','reply') ORDER BY j.seq LIMIT 1) AS delivery_state FROM modmail_entries e WHERE ticket_id=$1 ORDER BY e.seq",[t!.id])).rows:[];
 dispatched=true;const result=await deps.deliver(job,t,entry,entries);if(!postId(result))throw new Error('INVALID_RESPONSE');
 await postTx(pool,async db=>{await mailLock(db,guild);await db.query("UPDATE modmail_jobs SET state='sent',result_id=$2,error=NULL WHERE id=$1 AND state='sending'",[job.id,result]);
 if(job.kind==='open')await db.query("UPDATE modmail_tickets SET state='open',thread_id=$2 WHERE id=$1 AND state='opening'",[t!.id,result]);
 if(job.kind==='transcript')await db.query('UPDATE modmail_tickets SET transcript_id=$2 WHERE id=$1',[t!.id,result]);
 if(job.kind==='archive')await db.query("UPDATE modmail_tickets SET state='closed',closed_at=NOW() WHERE id=$1",[t!.id]);
 await postAudit(db,guild,job.actor_id,'MODMAIL_DELIVERED',{job:job.id,ticket:job.ticket_id,result});});
 }catch(error){const code=error instanceof ModmailError?error.code:error&&typeof error==='object'&&'code'in error&&[50007,50013,50001,50035,50006,10003,160006,160007].includes(Number(error.code))?'DISCORD_REJECTED':'UNAVAILABLE';const certain=!dispatched||error instanceof ModmailError||code==='DISCORD_REJECTED';await pool.query('UPDATE modmail_jobs SET state=$2,error=$3 WHERE id=$1 AND state=\'sending\'',[job.id,certain?'failed':'unknown',code]);}
 }finally{if(locked)try{await connection.query('SELECT pg_advisory_unlock(hashtext($1))',['maru-modmail-worker:'+guild]);}catch{connection.release(true);return;}connection.release();}
}
export async function resolveMailJob(pool:MailPool,i:PostStaff&{id:string;action:'retry'|'confirm';result:string;deps:MailDeps;verify:(job:MailJob,result:string)=>Promise<void>}){
 if(!postUuid(i.id)||!['retry','confirm'].includes(i.action))throw new ModmailError('INPUT');return postTx(pool,async db=>{await mailLock(db,i.guildId);await mailSession(db,i);await mailStaff(db,i.deps,i.guildId,i.actorId,true);const j=(await db.query<MailJob>('SELECT * FROM modmail_jobs WHERE guild_id=$1 AND id=$2 FOR UPDATE',[i.guildId,i.id])).rows[0];if(!j||!['failed','unknown'].includes(j.state))throw new ModmailError('STATE');
 if(i.action==='retry'){if(j.state!=='failed')throw new ModmailError('UNKNOWN');await db.query("UPDATE modmail_jobs SET state='pending',error=NULL,actor_id=$2 WHERE id=$1",[j.id,i.actorId]);}
 else{if(!postId(i.result))throw new ModmailError('INPUT');await i.verify(j,i.result);await db.query("UPDATE modmail_jobs SET state='sent',result_id=$2,error=NULL WHERE id=$1",[j.id,i.result]);if(j.kind==='open')await db.query("UPDATE modmail_tickets SET state='open',thread_id=$2 WHERE id=$1",[j.ticket_id,i.result]);if(j.kind==='transcript')await db.query('UPDATE modmail_tickets SET transcript_id=$2 WHERE id=$1',[j.ticket_id,i.result]);if(j.kind==='archive')await db.query("UPDATE modmail_tickets SET state='closed',closed_at=NOW() WHERE id=$1",[j.ticket_id]);}
 await postAudit(db,i.guildId,i.actorId,'MODMAIL_RECOVERY',{job:j.id,action:i.action,result:i.result||null});});
}
