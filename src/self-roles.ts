import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import type {RESTPostAPIChannelMessageJSONBody} from 'discord.js';
import {postTx,postLock,postAudit,postId,postUuid} from './announcements.js';
import type {PostStaff} from './announcements.js';
import {authorizeCommunity,CommunityError} from './community-settings.js';
import {getStaffAccess} from './staff-access.js';
import {digest} from './web-security.js';
export type SelfRoleOption={roleId:string;label:string};
export type RoleSnapshot={revision:number;jobId:string;title:string;description:string;options:SelfRoleOption[]};
export type RolePanel={id:string;title:string;description:string;options:SelfRoleOption[];channel_id:string;revision:number;enabled:boolean;deleted:boolean;live:RoleSnapshot|null;message_id:string|null;posted_channel_id:string|null;updated_by:string};
export type RolePublication={id:string;guild_id:string;panel_id:string;revision:number;snapshot:RoleSnapshot;channel_id:string;target_id:string|null;actor_id:string;status:string;message_id:string|null};
export type SelfRoleResources={roles:{id:string;name:string;usable:boolean}[];channels:{id:string;name:string;usable:boolean}[]};
export type SelfRoleDependencies={botId:()=>string;resources:()=>Promise<SelfRoleResources>;readRoles:(id:string)=>Promise<string[]|null>;member:(id:string)=>Promise<{roles:string[];bot:boolean}|null>;matches:(channel:string,message:string,panel:string,snapshot:RoleSnapshot)=>Promise<boolean>;publish:(job:RolePublication)=>Promise<string>;recover:(job:RolePublication)=>Promise<string|null>;setRole:(user:string,role:string,add:boolean,guard:()=>Promise<void>)=>Promise<void>};
export class SelfRoleError extends Error{constructor(public readonly code:string){super(code);}}
export function roleButtonId(panel:string,revision:number,role:string){return `maru:selfrole:${panel}:${revision}:${role}`;}
export function parseRoleButton(value:string){const m=/^maru:selfrole:([0-9a-f-]{36}):([1-9]\d{0,9}):(\d{17,20})$/.exec(value);return m&&postUuid(m[1]!)&&Number(m[2])<2147483647?{panel:m[1]!,revision:Number(m[2]),role:m[3]!}:null;}
export function selfRolePost(panel:string,s:RoleSnapshot):RESTPostAPIChannelMessageJSONBody{
 const rows=[];for(let n=0;n<s.options.length;n+=5)rows.push({type:1 as const,components:s.options.slice(n,n+5).map(o=>({type:2 as const,style:2 as const,label:o.label,custom_id:roleButtonId(panel,s.revision,o.roleId)}))});
 return {embeds:[{title:s.title,description:s.description||'Click a button to add or remove that role.',color:0xe6ad73,footer:{text:`Maru self roles · ${panel} · ${s.jobId}`}}],components:rows,allowed_mentions:{parse:[],replied_user:false},nonce:digest('selfrole:'+s.jobId).slice(0,25),enforce_nonce:true};
}
export async function roleIsProtected(db:Pick<Pool,'query'>,guild:string,role:string){
 return !!(await db.query(`SELECT 1 FROM staff_roles WHERE guild_id=$1 AND role_id=$2
 UNION ALL SELECT 1 FROM community_settings WHERE guild_id=$1 AND (nomad_role_id=$2 OR community_role_id=$2) LIMIT 1`,[guild,role])).rowCount;
}
async function validateOptions(db:Pick<Pool,'query'>,guild:string,options:SelfRoleOption[],r:SelfRoleResources){
 if(!Array.isArray(options)||options.length<1||options.length>25||options.some(o=>!postId(o.roleId)||typeof o.label!=='string'||!o.label.trim()||o.label.length>80||o.label.includes('\0'))||new Set(options.map(o=>o.roleId)).size!==options.length)throw new SelfRoleError('OPTIONS');
 for(const option of options)if(!r.roles.some(role=>role.id===option.roleId&&role.usable)||await roleIsProtected(db,guild,option.roleId))throw new SelfRoleError('ROLE');
}
export async function saveRolePanel(pool:Pick<Pool,'connect'>,i:PostStaff&{id:string;revision:number;requestId:string;action:'save'|'publish'|'publish_new'|'pause'|'delete'|'recover';title:string;description:string;channel:string;options:SelfRoleOption[];confirmation?:string;deps:SelfRoleDependencies}){
 if(!postUuid(i.id)||!postUuid(i.requestId)||!Number.isInteger(i.revision)||i.revision<0||i.revision>=2147483647||!['save','publish','publish_new','pause','delete','recover'].includes(i.action))throw new SelfRoleError('INPUT');
 await postTx(pool,async db=>{
  await authorizeCommunity(db,i);
  const replay=(await db.query<{panel_id:string}>('SELECT panel_id FROM self_role_publications WHERE guild_id=$1 AND id=$2',[i.guildId,i.requestId])).rows[0];if(replay){if(replay.panel_id!==i.id)throw new SelfRoleError('STALE');return;}
  const old=(await db.query<RolePanel>('SELECT * FROM self_role_panels WHERE guild_id=$1 AND id=$2',[i.guildId,i.id])).rows[0];
  if((old?.revision??0)!==i.revision||old?.deleted)throw new SelfRoleError('STALE');
  if((await db.query("SELECT 1 FROM self_role_publications WHERE guild_id=$1 AND panel_id=$2 AND status='sending'",[i.guildId,i.id])).rowCount)throw new SelfRoleError('BUSY');
  if(i.action==='recover'){
   if(!old)throw new SelfRoleError('NOT_FOUND');await db.query("UPDATE self_role_publications SET available_at=NOW() WHERE guild_id=$1 AND panel_id=$2 AND revision=$3 AND status='unknown'",[i.guildId,i.id,old.revision]);return;
  }
  if(i.action==='pause'||i.action==='delete'){
   if(!old)throw new SelfRoleError('NOT_FOUND');if(i.action==='delete'&&i.confirmation!=='DELETE')throw new SelfRoleError('CONFIRM');
   await db.query('UPDATE self_role_panels SET enabled=FALSE,deleted=$3,revision=revision+1,updated_by=$4,updated_at=NOW() WHERE guild_id=$1 AND id=$2',[i.guildId,i.id,i.action==='delete',i.actorId]);
  }else{
   if(typeof i.title!=='string'||!i.title.trim()||i.title.length>100||typeof i.description!=='string'||i.description.length>2000||[i.title,i.description].some(s=>s.includes('\0'))||!postId(i.channel))throw new SelfRoleError('INPUT');
   const r=await i.deps.resources();await validateOptions(db,i.guildId,i.options,r);if(!r.channels.some(c=>c.id===i.channel&&c.usable))throw new SelfRoleError('CHANNEL');
   if(!old&&((await db.query('SELECT 1 FROM self_role_panels WHERE guild_id=$1 AND NOT deleted LIMIT 50',[i.guildId])).rowCount??0)>=50)throw new SelfRoleError('LIMIT');
   await db.query(`INSERT INTO self_role_panels(guild_id,id,title,description,options,channel_id,revision,updated_by) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
    ON CONFLICT(guild_id,id) DO UPDATE SET title=$3,description=$4,options=$5::jsonb,channel_id=$6,revision=$7,updated_by=$8,updated_at=NOW()`,[i.guildId,i.id,i.title.trim(),i.description,JSON.stringify(i.options),i.channel,i.revision+1,i.actorId]);
  }
  await db.query("UPDATE self_role_publications SET status='cancelled' WHERE guild_id=$1 AND panel_id=$2 AND status IN ('pending','unknown')",[i.guildId,i.id]);
  if(i.action==='publish'||i.action==='publish_new'){
   const snapshot:RoleSnapshot={revision:i.revision+1,jobId:i.requestId,title:i.title.trim(),description:i.description,options:i.options};
   await db.query('UPDATE self_role_panels SET enabled=FALSE WHERE guild_id=$1 AND id=$2',[i.guildId,i.id]);
   await db.query('INSERT INTO self_role_publications(guild_id,id,panel_id,revision,snapshot,channel_id,target_id,actor_id) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8)',[i.guildId,i.requestId,i.id,i.revision+1,JSON.stringify(snapshot),i.channel,i.action!=='publish_new'&&old?.posted_channel_id===i.channel?old.message_id:null,i.actorId]);
  }
  await postAudit(db,i.guildId,i.actorId,'SELF_ROLE_PANEL_CHANGED',{panel_id:i.id,action:i.action,revision:i.revision+1,role_ids:i.options.map(o=>o.roleId)});
 });
}
async function finishPublication(pool:Pick<Pool,'connect'>,job:RolePublication,status:string,message:string|null){
 await postTx(pool,async db=>{
  await postLock(db,job.guild_id);const panel=(await db.query<RolePanel>('SELECT * FROM self_role_panels WHERE guild_id=$1 AND id=$2',[job.guild_id,job.panel_id])).rows[0];
  if(!panel||panel.deleted||panel.revision!==job.revision)status='cancelled';
  const changed=await db.query("UPDATE self_role_publications SET status=$3,message_id=$4,available_at=NOW()+INTERVAL '5 minutes' WHERE guild_id=$1 AND id=$2 AND status IN ('sending','unknown')",[job.guild_id,job.id,status,message]);
  if(changed.rowCount&&status==='sent')await db.query('UPDATE self_role_panels SET enabled=TRUE,live=$3::jsonb,message_id=$4,posted_channel_id=$5 WHERE guild_id=$1 AND id=$2',[job.guild_id,job.panel_id,JSON.stringify(job.snapshot),message,job.channel_id]);
  if(changed.rowCount)await postAudit(db,job.guild_id,job.actor_id,'SELF_ROLE_POST_RESULT',{panel_id:job.panel_id,request_id:job.id,status,message_id:message});
 });
}
export async function publishRolePanel(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:SelfRoleDependencies){
 await pool.query("UPDATE self_role_publications SET status='unknown',available_at=NOW() WHERE guild_id=$1 AND status='sending' AND started_at<NOW()-INTERVAL '2 minutes'",[guild]);
 const job=await postTx(pool,async db=>{
  await postLock(db,guild);const job=(await db.query<RolePublication>(`UPDATE self_role_publications SET status='sending',started_at=NOW() WHERE guild_id=$1 AND id=(SELECT id FROM self_role_publications WHERE guild_id=$1 AND status IN ('pending','unknown') AND available_at<=NOW() ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,[guild])).rows[0];
  return job;
 });if(!job)return;
 // A durable prior attempt must only be reconciled. Never send it again.
 const recovering=(await pool.query('SELECT 1 FROM audit_events WHERE guild_id=$1 AND event_type=$2 AND details->>\'request_id\'=$3',[guild,'SELF_ROLE_POST_REQUESTED',job.id])).rowCount;
 let status='cancelled',message:string|null=null,dispatched=false;
 try{
  const roles=await deps.readRoles(job.actor_id),panel=(await pool.query<RolePanel>('SELECT * FROM self_role_panels WHERE guild_id=$1 AND id=$2',[guild,job.panel_id])).rows[0];
  if(panel&&!panel.deleted&&panel.revision===job.revision&&roles&&await getStaffAccess(pool,guild,job.actor_id,roles)==='admin'){
   const r=await deps.resources();await validateOptions(pool,guild,job.snapshot.options,r);if(!r.channels.some(c=>c.id===job.channel_id&&c.usable))throw new SelfRoleError('CHANNEL');
   if(recovering){message=await deps.recover(job);status=message?'sent':'unknown';}
   else{
    await postTx(pool,async db=>{await postLock(db,guild);await postAudit(db,guild,job.actor_id,'SELF_ROLE_POST_REQUESTED',{panel_id:job.panel_id,request_id:job.id});});
    dispatched=true;status='unknown';message=await deps.publish(job);if(!postId(message))throw new Error('INVALID_MESSAGE');status='sent';
   }
  }
 }catch(err){const code=err&&typeof err==='object'&&'code'in err?String(err.code):'';status=['ROLE','CHANNEL','10003','10008','50001','50013','50035'].includes(code)?'failed':dispatched||recovering?'unknown':'failed';}
 await finishPublication(pool,job,status,message);
}
export function startSelfRoleWorker(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:SelfRoleDependencies,ready:()=>boolean){let stopping=false,work:Promise<unknown>|undefined;const timer=setInterval(()=>{if(stopping||work||!ready())return;work=publishRolePanel(pool,guild,deps).catch(()=>console.error('Self-role publication is waiting for Discord or the database.')).finally(()=>{work=undefined;});},2000);timer.unref();return {stop:async()=>{stopping=true;clearInterval(timer);await work;}};}

type RoleAction={user_id:string;role_id:string;desired:boolean;status:string};
export async function toggleSelfRole(pool:Pick<Pool,'connect'>,i:{guildId:string;userId:string;interactionId:string;panelId:string;revision:number;roleId:string;channelId:string;messageId:string;deps:SelfRoleDependencies}):Promise<{status:string;added:boolean}>{
 if(![i.guildId,i.userId,i.interactionId,i.roleId,i.channelId,i.messageId].every(postId)||!postUuid(i.panelId))throw new SelfRoleError('UNAVAILABLE');
 const db=await pool.connect();let locked=false,tx=false,discard=false;
 try{
  const previous=(await db.query<RoleAction>('SELECT * FROM self_role_actions WHERE guild_id=$1 AND interaction_id=$2',[i.guildId,i.interactionId])).rows[0];
  if(previous){if(previous.user_id!==i.userId||previous.role_id!==i.roleId)throw new SelfRoleError('UNAVAILABLE');return {status:previous.status,added:previous.desired};}
  locked=(await db.query<{locked:boolean}>('SELECT pg_try_advisory_lock(hashtext($1),hashtext($2)) AS locked',[i.guildId,i.userId])).rows[0]?.locked===true;if(!locked)throw new SelfRoleError('BUSY');
  await db.query("UPDATE self_role_actions SET status='unknown' WHERE guild_id=$1 AND user_id=$2 AND status='sending' AND created_at<NOW()-INTERVAL '2 minutes'",[i.guildId,i.userId]);
  if((await db.query("SELECT 1 FROM self_role_actions WHERE guild_id=$1 AND user_id=$2 AND (status='sending' OR created_at>NOW()-INTERVAL '2 seconds')",[i.guildId,i.userId])).rowCount)throw new SelfRoleError('BUSY');
  const panel=(await db.query<RolePanel>('SELECT * FROM self_role_panels WHERE guild_id=$1 AND id=$2',[i.guildId,i.panelId])).rows[0];
  const available=(p:RolePanel|undefined)=>p&&!p.deleted&&p.enabled&&p.live?.revision===i.revision&&p.message_id===i.messageId&&p.posted_channel_id===i.channelId&&p.live.options.some(o=>o.roleId===i.roleId);
  if(!available(panel))throw new SelfRoleError('UNAVAILABLE');
  if(!await i.deps.matches(i.channelId,i.messageId,i.panelId,panel!.live!))throw new SelfRoleError('UNAVAILABLE');
  const r=await i.deps.resources(),member=await i.deps.member(i.userId);
  if(!member||member.bot)throw new SelfRoleError('MEMBER');
  if(!r.roles.some(role=>role.id===i.roleId&&role.usable))throw new SelfRoleError('ROLE');
  await db.query('BEGIN');tx=true;await db.query("SET LOCAL lock_timeout='5s'");await postLock(db,i.guildId);
  const current=(await db.query<RolePanel>('SELECT * FROM self_role_panels WHERE guild_id=$1 AND id=$2',[i.guildId,i.panelId])).rows[0];if(!available(current))throw new SelfRoleError('UNAVAILABLE');
  if(await roleIsProtected(db,i.guildId,i.roleId))throw new SelfRoleError('ROLE');const desired=!member.roles.includes(i.roleId);
  await db.query("INSERT INTO self_role_actions(guild_id,interaction_id,panel_id,user_id,role_id,desired,status) VALUES($1,$2,$3,$4,$5,$6,'sending')",[i.guildId,i.interactionId,i.panelId,i.userId,i.roleId,desired]);
  await postAudit(db,i.guildId,i.userId,'SELF_ROLE_REQUESTED',{panel_id:i.panelId,interaction_id:i.interactionId,role_id:i.roleId,add:desired});await db.query('COMMIT');tx=false;
  let status='unknown';
  const guard=async()=>{const latest=(await db.query<RolePanel>('SELECT * FROM self_role_panels WHERE guild_id=$1 AND id=$2',[i.guildId,i.panelId])).rows[0];if(!available(latest))throw new SelfRoleError('UNAVAILABLE');if(await roleIsProtected(db,i.guildId,i.roleId))throw new SelfRoleError('ROLE');};
  try{await guard();await i.deps.setRole(i.userId,i.roleId,desired,guard);status='succeeded';}
  catch(err){const code=err&&typeof err==='object'&&'code'in err?Number(err.code):0;if(err instanceof SelfRoleError||[10007,10011,50001,50013,50035].includes(code))status='failed';else{try{const actual=await i.deps.member(i.userId);if(actual&&actual.roles.includes(i.roleId)===desired)status='succeeded';}catch{}}}
  await db.query('BEGIN');tx=true;await db.query('UPDATE self_role_actions SET status=$3 WHERE guild_id=$1 AND interaction_id=$2',[i.guildId,i.interactionId,status]);
  await postAudit(db,i.guildId,i.userId,'SELF_ROLE_RESULT',{panel_id:i.panelId,interaction_id:i.interactionId,role_id:i.roleId,add:desired,status});await db.query('COMMIT');tx=false;
  return {status,added:desired};
 }catch(err){if(tx)try{await db.query('ROLLBACK');}catch{discard=true;}throw err;}
 finally{if(locked)try{const unlocked=await db.query<{unlocked:boolean}>('SELECT pg_advisory_unlock(hashtext($1),hashtext($2)) AS unlocked',[i.guildId,i.userId]);if(!unlocked.rows[0]?.unlocked)discard=true;}catch{discard=true;}db.release(discard?new Error('Self-role lock unavailable'):undefined);}
}
