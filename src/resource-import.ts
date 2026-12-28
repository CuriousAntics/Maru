import {stepOriginalLinks,restoreOriginalArchive} from './resource-original-links.js';
import type {Pool,PoolClient} from 'pg';
import {titleText} from './resource-page-title.js';
import type {ResourceLinkCheck} from './resource-link-check.js';
import {RateLimitError} from 'discord.js';
import type {APIMessage} from 'discord.js';
import {AnnouncementError,postId,postUuid,postTx,postLock,postAudit} from './announcements.js';
import type {PostStaff} from './announcements.js';
import {authorizeCommunity} from './community-settings.js';
import {getStaffAccess} from './staff-access.js';
import {digest} from './web-security.js';
import {resourceUrls,resourceCandidate,excludedResourceReason,isModoResource,resourceArchiveAge} from './resource-links.js';
import type {ResourceItem,ResourceTag} from './resource-links.js';
export type ResourceImport={guild_id:string;id:string;source_id:string;forum_id:string;actor_id:string;phase:string;paused:boolean;publishing:boolean;source_done:boolean;active_listed:boolean;archive_before:string|null;source_before:string|null;revision:number;scanned:string;error:string|null;cleanup_active:boolean;recovery_active:boolean;title_refresh_active:boolean;archive_active:boolean;modo_active:boolean;originals_active:boolean;resume_task:'titles'|'cleanup'|'recovery'|'archive'|'modo'|'originals'|null;retry_attempts:number};
export type ImportResources={sourceName:string;forumName:string;tags:ResourceTag[];requiresTag:boolean};
export type ResourceDependencies={inspectOriginalForum?:(forum:string)=>Promise<void>;removeOriginalLink?:(run:ResourceImport,item:ResourceItem,isCurrent:()=>Promise<boolean>,archiveIntent:()=>Promise<boolean>)=>Promise<'updated'|'unchanged'|'missing'>;restoreOriginalArchive?:(run:ResourceImport,item:ResourceItem)=>Promise<'archived'|'missing'>;removeModoImported?:(run:ResourceImport,item:ResourceItem,isCurrent:()=>Promise<boolean>)=>Promise<'removed'|'missing'|'kept'>;archiveImported?:(run:ResourceImport,item:ResourceItem,isCurrent:()=>Promise<boolean>)=>Promise<'archived'|'missing'|'recent'>;readTitle?:(url:string)=>Promise<ResourceLinkCheck>;renameImported?:(run:ResourceImport,item:ResourceItem,title:string,isCurrent:()=>Promise<boolean>)=>Promise<{state:'updated'|'unchanged'|'manual'|'missing';title?:string}>;removeImported?:(run:ResourceImport,item:ResourceItem,isCurrent:()=>Promise<boolean>,allowDelete?:boolean)=>Promise<'removed'|'missing'|'kept'>;checkLink:(url:string)=>Promise<ResourceLinkCheck>;botId:()=>string;readRoles:(id:string)=>Promise<string[]|null>;inspect:(source:string,forum:string)=>Promise<ImportResources>;active:(forum:string)=>Promise<string[]>;archived:(forum:string,before:string|null)=>Promise<{ids:string[];next:string|null;more:boolean}>;messages:(channel:string,before:string|null,parent?:string)=>Promise<APIMessage[]>;create:(run:ResourceImport,item:ResourceItem)=>Promise<string>};
export class ResourceImportError extends Error{constructor(public readonly code:string){super(code);}}
export function resourceFailure(error:unknown):{code:string;retryable:boolean;delay:number}{
 if(error instanceof ResourceImportError)return {code:/^[A-Z0-9_]{1,40}$/.test(error.code)?error.code:'WORKER_ERROR',retryable:error.code==='RATE_LIMIT',delay:30};
 if(error instanceof RateLimitError){const ms=Math.max(error.retryAfter||0,error.timeToReset||0,error.sublimitTimeout||0);return {code:'DISCORD_RATE_LIMIT',retryable:true,delay:Number.isFinite(ms)?Math.max(30,Math.ceil(ms/1000)):30};}
 const data=error&&typeof error==='object'?error as {code?:unknown;status?:unknown;name?:unknown;message?:unknown;retry_after?:unknown;rawError?:{retry_after?:unknown}}:{};
 const code=typeof data.code==='string'||typeof data.code==='number'?String(data.code):'';
 if(code==='429'||data.status===429){const seconds=data.rawError?.retry_after??data.retry_after;return {code:'DISCORD_RATE_LIMIT',retryable:true,delay:typeof seconds==='number'&&Number.isFinite(seconds)&&seconds>0?Math.min(2147483647,Math.max(30,Math.ceil(seconds))):30};}
 if(['50001','50013'].includes(code))return {code:'PERMISSIONS',retryable:false,delay:0};
 if(['42703','42P01','42883','42601'].includes(code))return {code:'DATABASE_SCHEMA',retryable:false,delay:0};
 if(code==='160006'||code==='160007')return {code:'THREAD_CAPACITY',retryable:false,delay:0};
 if(code==='50035')return {code:'DISCORD_INVALID_REQUEST',retryable:false,delay:0};
 if(code==='10003')return {code:'DISCORD_CHANNEL_UNAVAILABLE',retryable:false,delay:0};
 if(['55P03','40P01','40001'].includes(code)||error instanceof AnnouncementError&&code==='BUSY')return {code:'DATABASE_BUSY',retryable:true,delay:30};
 if(code==='57014'||typeof data.message==='string'&&/^Query read timeout$/.test(data.message))return {code:'DATABASE_TIMEOUT',retryable:true,delay:30};
 if(/^(?:08[A-Z0-9]{3}|53300|57P01|57P02|57P03)$/.test(code)||typeof data.message==='string'&&/^(?:Connection terminated unexpectedly|Connection terminated|timeout exceeded when trying to connect|Connection terminated due to connection timeout)$/.test(data.message))return {code:'DATABASE_CONNECTION',retryable:true,delay:30};
 if(['ETIMEDOUT','ECONNRESET','ECONNREFUSED','EAI_AGAIN','ENOTFOUND','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(code)||data.name==='AbortError'||data.name==='TimeoutError'||typeof data.status==='number'&&data.status>=500)return {code:'SERVICE_TEMPORARY',retryable:true,delay:30};
 return {code:'WORKER_ERROR',retryable:false,delay:0};
}
export const defaultResourceSource='208859247453143040',defaultResourceForum='1562145750744432700';
export function validResourceTags(tags:string[],r:ImportResources){return Array.isArray(tags)&&tags.length<=5&&new Set(tags).size===tags.length&&tags.every(t=>postId(t)&&r.tags.some(tag=>tag.id===t))&&(!r.requiresTag||tags.length>0);}
async function refresh(db:PoolClient,guild:string,id:string,publishing:boolean){
 await db.query('DELETE FROM resource_import_links WHERE guild_id=$1 AND import_id=$2',[guild,id]);
 await db.query('UPDATE resource_import_threads SET done=FALSE,before_id=NULL WHERE guild_id=$1 AND import_id=$2',[guild,id]);
 await db.query("UPDATE resource_imports SET phase='forum-list',publishing=$3,paused=FALSE,resume_task=NULL,retry_attempts=0,active_listed=FALSE,archive_before=NULL,error=NULL,next_at=NOW(),revision=revision+1 WHERE guild_id=$1 AND id=$2",[guild,id,publishing]);
}
export async function changeResourceImport(pool:Pick<Pool,'connect'>,i:PostStaff&{id:string;revision:number;action:'start'|'pause'|'resume'|'refresh'|'publish'|'publish_all'|'edit'|'skip'|'cleanup'|'recover'|'titles'|'archive'|'modo'|'approve_reviews'|'originals';source?:string;forum?:string;itemId?:string;itemRevision?:number;title?:string;tags?:string[];confirmation?:string;deps:ResourceDependencies}){
 if(!postUuid(i.id)||!Number.isInteger(i.revision)||i.revision<0||!['start','pause','resume','refresh','publish','publish_all','edit','skip','cleanup','recover','titles','archive','modo','approve_reviews','originals'].includes(i.action))throw new ResourceImportError('INPUT');
 return postTx(pool,async db=>{
  await authorizeCommunity(db,i);
  const run=(await db.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[i.guildId,i.id])).rows[0];
  if(i.action==='start'){
   if(!postId(i.source??'')||!postId(i.forum??'')||i.source===i.forum)throw new ResourceImportError('CHANNELS');
   if(run)return run.id;if(i.revision!==0)throw new ResourceImportError('STALE');
   const existing=(await db.query<{id:string}>('SELECT id FROM resource_imports WHERE guild_id=$1 AND source_id=$2 AND forum_id=$3',[i.guildId,i.source,i.forum])).rows[0];if(existing)return existing.id;
   if((await db.query("SELECT 1 FROM resource_imports WHERE guild_id=$1 AND phase NOT IN ('review','completed') AND NOT paused",[i.guildId])).rowCount)throw new ResourceImportError('BUSY');
   await i.deps.inspect(i.source!,i.forum!);
   await db.query('INSERT INTO resource_imports(guild_id,id,source_id,forum_id,actor_id) VALUES($1,$2,$3,$4,$5)',[i.guildId,i.id,i.source,i.forum,i.actorId]);
  }else{
   if(!run)throw new ResourceImportError('NOT_FOUND');if(i.action!=='pause'&&run.revision!==i.revision)throw new ResourceImportError('STALE');
   if((run.originals_active||run.modo_active||run.archive_active||run.cleanup_active||run.recovery_active||run.title_refresh_active)&&i.action!=='pause')throw new ResourceImportError('BUSY');
   if(i.action==='pause')await db.query(`UPDATE resource_imports SET paused=TRUE,originals_active=FALSE,modo_active=FALSE,archive_active=FALSE,cleanup_active=FALSE,recovery_active=FALSE,title_refresh_active=FALSE,resume_task=CASE WHEN originals_active THEN 'originals' WHEN modo_active THEN 'modo' WHEN archive_active THEN 'archive' WHEN title_refresh_active THEN 'titles' WHEN cleanup_active THEN 'cleanup' WHEN recovery_active THEN 'recovery' ELSE resume_task END,retry_attempts=0,revision=revision+1 WHERE guild_id=$1 AND id=$2`,[i.guildId,i.id]);
   else if(i.action==='originals'){
    if(!run.source_done||run.phase!=='completed'||run.publishing||(await db.query("SELECT 1 FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status IN ('pending','approved','sending','unknown')",[i.guildId,i.id])).rowCount)throw new ResourceImportError('ORIGINAL_NOT_FINISHED');
    if(!i.deps.inspectOriginalForum||!i.deps.removeOriginalLink||!i.deps.restoreOriginalArchive)throw new ResourceImportError('ORIGINAL_UNAVAILABLE');
    await i.deps.inspectOriginalForum(run.forum_id);
    await db.query("UPDATE resource_import_items SET original_link_state=CASE WHEN original_link_state='editing' THEN 'editing' ELSE 'pending' END,original_link_reason=NULL WHERE guild_id=$1 AND import_id=$2 AND status='sent' AND thread_id IS NOT NULL",[i.guildId,i.id]);
    await db.query("UPDATE resource_imports SET originals_active=TRUE,paused=TRUE,resume_task='originals',actor_id=$3,retry_attempts=0,error=NULL,next_at=NOW(),revision=revision+1 WHERE guild_id=$1 AND id=$2",[i.guildId,i.id,i.actorId]);
   }else if(i.action==='approve_reviews'){
    if(!run.source_done)throw new ResourceImportError('SCANNING');
    // Share the guild lock with dispatch; never invalidate an external create
    // already in flight. Read-only scans may safely retry their current page.
    if((await db.query("SELECT 1 FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='sending'",[i.guildId,i.id])).rowCount)throw new ResourceImportError('APPROVAL_BUSY');
    await db.query("UPDATE resource_import_items SET status='approved',error=NULL,revision=revision+1 WHERE guild_id=$1 AND import_id=$2 AND (status='pending' OR status='failed' AND error='LINK_REVIEW')",[i.guildId,i.id]);
    await db.query('UPDATE resource_imports SET revision=revision+1 WHERE guild_id=$1 AND id=$2',[i.guildId,i.id]);
   }else if(i.action==='modo'){
    if(!run.paused||!run.source_done)throw new ResourceImportError('CLEANUP_PAUSE');
    if(!i.deps.removeModoImported)throw new ResourceImportError('MODO_UNAVAILABLE');
    const candidates=(await db.query<ResourceItem>("SELECT * FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='sent' AND thread_id IS NOT NULL",[i.guildId,i.id])).rows.filter(item=>isModoResource(item.title,item.url));
    await db.query("UPDATE resource_import_items SET modo_state=CASE WHEN modo_state='removing' THEN 'removing' ELSE 'pending' END,modo_reason=NULL WHERE guild_id=$1 AND import_id=$2 AND id=ANY($3::uuid[]) AND status='sent'",[i.guildId,i.id,candidates.map(item=>item.id)]);
    await db.query("UPDATE resource_imports SET modo_active=TRUE,resume_task='modo',retry_attempts=0,actor_id=$3,error=NULL,next_at=NOW(),revision=revision+1 WHERE guild_id=$1 AND id=$2",[i.guildId,i.id,i.actorId]);
   }else if(i.action==='archive'){
    if(!run.paused||!run.source_done)throw new ResourceImportError('CLEANUP_PAUSE');
    if(!i.deps.archiveImported)throw new ResourceImportError('ARCHIVE_UNAVAILABLE');
    await db.query("UPDATE resource_import_items SET archive_state=CASE WHEN archive_state='archiving' THEN 'archiving' ELSE 'pending' END,archive_reason=NULL WHERE guild_id=$1 AND import_id=$2 AND status='sent' AND thread_id IS NOT NULL",[i.guildId,i.id]);
    await db.query("UPDATE resource_imports SET archive_active=TRUE,resume_task='archive',retry_attempts=0,actor_id=$3,error=NULL,next_at=NOW(),revision=revision+1 WHERE guild_id=$1 AND id=$2",[i.guildId,i.id,i.actorId]);
   }else if(i.action==='titles'){
    if(!run.paused||!run.source_done)throw new ResourceImportError('CLEANUP_PAUSE');
    await db.query("UPDATE resource_import_items SET title_job_state=CASE WHEN title_job_state='sending' THEN 'sending' ELSE 'pending' END,title_job_reason=NULL WHERE guild_id=$1 AND import_id=$2 AND NOT title_manual AND status IN ('pending','approved','failed','sent')",[i.guildId,i.id]);
    await db.query(`UPDATE resource_imports SET title_refresh_active=TRUE,resume_task='titles',retry_attempts=0,actor_id=$3,error=NULL,next_at=NOW(),revision=revision+1 WHERE guild_id=$1 AND id=$2`,[i.guildId,i.id,i.actorId]);
   }else if(i.action==='recover'){
    if(!run.paused||!run.source_done)throw new ResourceImportError('CLEANUP_PAUSE');
    await db.query("UPDATE resource_import_items SET recovery_state='pending',recovery_reason=NULL WHERE guild_id=$1 AND import_id=$2 AND ((status='skipped' AND error='LINK_SOURCE') OR (status='sent' AND cleanup_state IN ('failed','held')))",[i.guildId,i.id]);
    await db.query(`UPDATE resource_imports SET recovery_active=TRUE,resume_task='recovery',retry_attempts=0,actor_id=$3,error=NULL,next_at=NOW(),revision=revision+1 WHERE guild_id=$1 AND id=$2`,[i.guildId,i.id,i.actorId]);
   }else if(i.action==='cleanup'){
    if(!run.paused||!run.source_done)throw new ResourceImportError('CLEANUP_PAUSE');
    if(!i.deps.removeImported)throw new ResourceImportError('CLEANUP_UNAVAILABLE');
    await db.query("UPDATE resource_import_items SET cleanup_state=CASE WHEN cleanup_state='removing' THEN 'removing' ELSE 'pending' END,cleanup_reason=CASE WHEN cleanup_state='removing' THEN cleanup_reason ELSE NULL END WHERE guild_id=$1 AND import_id=$2 AND status='sent'",[i.guildId,i.id]);
    await db.query(`UPDATE resource_imports SET cleanup_active=TRUE,resume_task='cleanup',retry_attempts=0,actor_id=$3,error=NULL,next_at=NOW(),revision=revision+1 WHERE guild_id=$1 AND id=$2`,[i.guildId,i.id,i.actorId]);
   }else if(i.action==='edit'||i.action==='skip'){
    if(!run.source_done||!['review','completed'].includes(run.phase)&&!run.paused)throw new ResourceImportError('BUSY');
    if(!postUuid(i.itemId??'')||!Number.isInteger(i.itemRevision))throw new ResourceImportError('INPUT');
    if(i.action==='edit'){
     const r=await i.deps.inspect(run.source_id,run.forum_id);
     if(typeof i.title!=='string'||!i.title.trim()||i.title.length>100||/[\r\n\0]/.test(i.title)||!validResourceTags(i.tags??[],r))throw new ResourceImportError('ITEM');
    }
    const changed=await db.query(`UPDATE resource_import_items SET status=$5,title=COALESCE($6,title),tags=COALESCE($7,tags),title_manual=title_manual OR ($6::text IS NOT NULL AND title IS DISTINCT FROM $6),revision=revision+1,error=NULL WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND revision=$4 AND status IN ('pending','approved','failed'${i.action==='skip'?",'unknown'":''})`,[i.guildId,i.id,i.itemId,i.itemRevision,i.action==='edit'?'approved':'skipped',i.action==='edit'?i.title!.trim():null,i.action==='edit'?i.tags:null]);
    if(!changed.rowCount)throw new ResourceImportError('STALE');
   }else if(i.action==='resume'){
    if((await db.query("SELECT 1 FROM resource_imports WHERE guild_id=$1 AND id<>$2 AND NOT paused AND phase NOT IN ('review','completed')",[i.guildId,i.id])).rowCount)throw new ResourceImportError('BUSY');
    if(run.resume_task){
     await db.query('UPDATE resource_imports SET paused=TRUE,title_refresh_active=$4,cleanup_active=$5,recovery_active=$6,archive_active=$7,modo_active=$8,originals_active=$9,retry_attempts=0,error=NULL,next_at=NOW(),actor_id=$3,revision=revision+1 WHERE guild_id=$1 AND id=$2',[i.guildId,i.id,i.actorId,run.resume_task==='titles',run.resume_task==='cleanup',run.resume_task==='recovery',run.resume_task==='archive',run.resume_task==='modo',run.resume_task==='originals']);
    }else{
     if((await db.query("SELECT 1 FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status IN ('sending','unknown')",[i.guildId,i.id])).rowCount)throw new ResourceImportError('UNKNOWN');
     await db.query('UPDATE resource_imports SET paused=FALSE,retry_attempts=0,error=NULL,next_at=NOW(),actor_id=$3,revision=revision+1 WHERE guild_id=$1 AND id=$2',[i.guildId,i.id,i.actorId]);
    }
   }else{
    if((await db.query("SELECT 1 FROM resource_imports WHERE guild_id=$1 AND id<>$2 AND NOT paused AND phase NOT IN ('review','completed')",[i.guildId,i.id])).rowCount)throw new ResourceImportError('BUSY');
    if(!run.source_done)throw new ResourceImportError('SCANNING');
    if((await db.query("SELECT 1 FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='sending'",[i.guildId,i.id])).rowCount)throw new ResourceImportError('BUSY');
    if(i.action!=='refresh'&&i.confirmation!=='IMPORT')throw new ResourceImportError('CONFIRM');
    if(i.action==='publish_all')await db.query("UPDATE resource_import_items SET status='approved',revision=revision+1 WHERE guild_id=$1 AND import_id=$2 AND status='pending'",[i.guildId,i.id]);
    await refresh(db,i.guildId,i.id,i.action!=='refresh');
    await db.query('UPDATE resource_imports SET actor_id=$3 WHERE guild_id=$1 AND id=$2',[i.guildId,i.id,i.actorId]);
   }
  }
  await postAudit(db,i.guildId,i.actorId,'RESOURCE_IMPORT_CHANGED',{import_id:i.id,action:i.action,item_id:i.itemId??null});return i.id;
 });
}
const isHuman=(m:APIMessage)=>!!m.author&&!m.author.bot&&!m.webhook_id&&[0,19].includes(m.type);
function validatePage(messages:APIMessage[],channel:string,before:string|null){
 if(!Array.isArray(messages)||messages.length>100||messages.some(m=>!postId(m.id)||m.channel_id!==channel||typeof m.content!=='string'||m.content.length>20000||!m.author||!postId(m.author.id)||typeof m.author.username!=='string'||typeof m.timestamp!=='string'||!Number.isFinite(Date.parse(m.timestamp))||before&&BigInt(m.id)>=BigInt(before))||new Set(messages.map(m=>m.id)).size!==messages.length)throw new ResourceImportError('BAD_PAGE');
 return messages.length?messages.reduce((a,m)=>BigInt(m.id)<BigInt(a)?m.id:a,messages[0]!.id):null;
}
async function recordForumPage(db:PoolClient,run:ResourceImport,messages:APIMessage[],bot:string){
 for(const m of messages){
  const marker=m.author.id===bot?m.embeds?.map(e=>e.footer?.text).find(t=>t?.startsWith('Maru resource import · '))?.slice('Maru resource import · '.length):null;
  const own=marker&&postUuid(marker)?marker:null;
  const text=own?m.content:[m.content,...(m.embeds??[]).flatMap(e=>[e.url??'',e.description??'',...(e.fields??[]).map(f=>f.value)])].join('\n');
  for(const link of resourceUrls(text))await db.query(`INSERT INTO resource_import_links(guild_id,import_id,url_key,thread_id,marker) VALUES($1,$2,$3,$4,$5) ON CONFLICT(guild_id,import_id,url_key) DO UPDATE SET marker=COALESCE(EXCLUDED.marker,resource_import_links.marker),thread_id=CASE WHEN EXCLUDED.marker IS NOT NULL THEN EXCLUDED.thread_id ELSE resource_import_links.thread_id END`,[run.guild_id,run.id,digest(link.key),m.channel_id,own]);
 }
}
async function reconcile(db:PoolClient,run:ResourceImport){
 await db.query(`UPDATE resource_import_items item SET status=CASE WHEN link.marker=item.id THEN 'sent' ELSE 'duplicate' END,thread_id=link.thread_id,error=NULL FROM resource_import_links link WHERE item.guild_id=$1 AND item.import_id=$2 AND link.guild_id=item.guild_id AND link.import_id=item.import_id AND link.url_key=item.url_key AND item.status IN ('pending','approved','unknown','failed')`,[run.guild_id,run.id]);
 const unknown=(await db.query("SELECT 1 FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='unknown'",[run.guild_id,run.id])).rowCount;
 await db.query('UPDATE resource_imports SET phase=$3,paused=$4,error=$5,retry_attempts=0,next_at=NOW(),revision=revision+1 WHERE guild_id=$1 AND id=$2',[run.guild_id,run.id,!run.source_done?'source':run.publishing&&!unknown?'publishing':'review',!!unknown,unknown?'UNCONFIRMED':null]);
}
async function scanIsCurrent(db:PoolClient,run:ResourceImport){
 await postLock(db,run.guild_id);const current=(await db.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[run.guild_id,run.id])).rows[0];return !!current&&!current.paused&&current.revision===run.revision&&current.phase===run.phase;
}
export async function stepResourceImport(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:ResourceDependencies){
 const lock=await pool.connect();let held=false,discard=false;
 try{
  held=(await lock.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtext($1),hashtext('resource-import')) AS locked",[guild])).rows[0]?.locked===true;if(!held)return;
  if(await restoreOriginalArchive(pool,guild,deps))return;
  // With the session lock held there is no other importer dispatch in flight.
  await postTx(pool,async db=>{
   await postLock(db,guild);
   const stranded=(await db.query<{import_id:string}>("UPDATE resource_import_items SET status='unknown',error='UNCONFIRMED' WHERE guild_id=$1 AND status='sending' RETURNING import_id",[guild])).rows;
   for(const item of stranded)await db.query("UPDATE resource_imports SET paused=TRUE,error='UNCONFIRMED',revision=revision+1 WHERE guild_id=$1 AND id=$2",[guild,item.import_id]);
  });
  const run=(await pool.query<ResourceImport>("SELECT * FROM resource_imports WHERE guild_id=$1 AND (originals_active OR modo_active OR archive_active OR cleanup_active OR recovery_active OR title_refresh_active OR NOT paused AND phase NOT IN ('review','completed')) AND next_at<=NOW() ORDER BY created_at,id LIMIT 1",[guild])).rows[0];if(!run)return;
  let failed=false,stage='staff-access';
  try{
   const roles=await deps.readRoles(run.actor_id);if(!roles||await getStaffAccess(pool,guild,run.actor_id,roles)!=='admin')throw new ResourceImportError('STAFF_REQUIRED');
   if(run.originals_active){stage='originals';if(!deps.inspectOriginalForum)throw new ResourceImportError('ORIGINAL_UNAVAILABLE');await deps.inspectOriginalForum(run.forum_id);await stepOriginalLinks(pool,run,deps);return;}
   stage='channel-inspection';const r=await deps.inspect(run.source_id,run.forum_id);stage=run.modo_active?'modo':run.archive_active?'archive':run.title_refresh_active?'titles':run.recovery_active?'recovery':run.cleanup_active?'cleanup':run.phase;
   if(run.modo_active){await stepResourcePostTask(pool,run,deps,true);return;}
   if(run.archive_active){await stepResourcePostTask(pool,run,deps);return;}
   // Drain confirmed imported posts before any new forum creation. A failed
   // archive retries the same saved thread; it never repeats a create request.
   if(!run.paused&&run.publishing&&(await pool.query("SELECT 1 FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='sent' AND archive_state IN ('unchecked','pending','archiving') LIMIT 1",[guild,run.id])).rowCount){stage='archive';await stepResourcePostTask(pool,run,deps);return;}
   if(run.title_refresh_active){await stepResourceTitles(pool,run,deps);return;}
   if(run.recovery_active){await stepResourceRecovery(pool,run,deps);return;}
   if(run.cleanup_active){await stepResourceCleanup(pool,run,deps);return;}
   if(run.phase==='forum-list'){
    const page=run.active_listed?await deps.archived(run.forum_id,run.archive_before):{ids:await deps.active(run.forum_id),next:null,more:true};
    if(!Array.isArray(page.ids)||page.ids.some(id=>!postId(id))||run.active_listed&&page.more&&(!page.next||!Number.isFinite(Date.parse(page.next))||run.archive_before&&Date.parse(page.next)>=Date.parse(run.archive_before)))throw new ResourceImportError('BAD_PAGE');
    await postTx(pool,async db=>{
     if(!await scanIsCurrent(db,run))return;
     for(const id of page.ids)await db.query('INSERT INTO resource_import_threads(guild_id,import_id,thread_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[guild,run.id,id]);
     await db.query(`UPDATE resource_imports SET active_listed=TRUE,archive_before=$3,phase=$4,heartbeat=NOW(),error=NULL,retry_attempts=0,next_at=NOW()+INTERVAL '5 seconds' WHERE guild_id=$1 AND id=$2`,[guild,run.id,page.next,run.active_listed&&!page.more?'forum-messages':'forum-list']);
    });return;
   }
   if(run.phase==='forum-messages'){
    const t=(await pool.query<{thread_id:string;before_id:string|null}>('SELECT thread_id,before_id FROM resource_import_threads WHERE guild_id=$1 AND import_id=$2 AND NOT done ORDER BY thread_id LIMIT 1',[guild,run.id])).rows[0];
    if(!t){await postTx(pool,async db=>{if(await scanIsCurrent(db,run))await reconcile(db,run);});return;}
    const messages=await deps.messages(t.thread_id,t.before_id,run.forum_id),before=validatePage(messages,t.thread_id,t.before_id);
    await postTx(pool,async db=>{if(!await scanIsCurrent(db,run))return;await recordForumPage(db,run,messages,deps.botId());await db.query('UPDATE resource_import_threads SET before_id=$4,done=$5 WHERE guild_id=$1 AND import_id=$2 AND thread_id=$3',[guild,run.id,t.thread_id,before,!messages.length]);await db.query("UPDATE resource_imports SET heartbeat=NOW(),error=NULL,retry_attempts=0,next_at=NOW()+INTERVAL '5 seconds' WHERE guild_id=$1 AND id=$2",[guild,run.id]);});return;
   }
   if(run.phase==='source'){
    const messages=await deps.messages(run.source_id,run.source_before),before=validatePage(messages,run.source_id,run.source_before);
    await postTx(pool,async db=>{
     if(!await scanIsCurrent(db,run))return;
     for(const m of messages.filter(isHuman))for(const link of resourceUrls(m.content)){
      const c=resourceCandidate(m,link,r.tags);
      await db.query(`INSERT INTO resource_import_items(guild_id,import_id,id,url_key,url,source_message,author_name,author_username,author_id,source_text,source_date,title,tags,status,error) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT(guild_id,import_id,url_key) DO UPDATE SET source_message=EXCLUDED.source_message,author_name=EXCLUDED.author_name,author_username=EXCLUDED.author_username,author_id=EXCLUDED.author_id,source_text=EXCLUDED.source_text,source_date=EXCLUDED.source_date,title=EXCLUDED.title,tags=EXCLUDED.tags,status=EXCLUDED.status,error=EXCLUDED.error WHERE resource_import_items.status='pending' AND resource_import_items.source_message::numeric>EXCLUDED.source_message::numeric`,[guild,run.id,c.id,c.url_key,c.url,c.source_message,c.author_name,c.author_username,c.author_id,c.source_text,c.source_date,c.title,c.tags,excludedResourceReason(c.title,c.url)?'skipped':'pending',excludedResourceReason(c.title,c.url)]);
     }
     await db.query(`UPDATE resource_imports SET source_before=$3,scanned=scanned+$4,source_done=$5,phase=$6,heartbeat=NOW(),error=NULL,retry_attempts=0,next_at=NOW()+INTERVAL '5 seconds',revision=revision+1 WHERE guild_id=$1 AND id=$2`,[guild,run.id,before,messages.length,!messages.length,messages.length?'source':'review']);
     if(!messages.length)await reconcile(db,{...run,source_done:true});
    });return;
   }
   if(run.phase==='publishing'){
    const unknown=(await pool.query("SELECT 1 FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='unknown'",[guild,run.id])).rowCount;if(unknown)throw new ResourceImportError('UNCONFIRMED');
    const item=(await pool.query<ResourceItem>("SELECT * FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='approved' ORDER BY source_message::numeric,id LIMIT 1",[guild,run.id])).rows[0];
    if(!item){await pool.query("UPDATE resource_imports SET phase='completed',publishing=FALSE,revision=revision+1 WHERE guild_id=$1 AND id=$2 AND revision=$3 AND NOT paused AND phase='publishing'",[guild,run.id,run.revision]);return;}
    const exclusion=excludedResourceReason(item.title,item.url);
    if(exclusion){
     await postTx(pool,async db=>{if(!await scanIsCurrent(db,run))return;
      await db.query("UPDATE resource_import_items SET status='skipped',error=$5,revision=revision+1 WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND status='approved' AND revision=$4",[guild,run.id,item.id,item.revision,exclusion]);
      await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_PLATFORM_SKIPPED',{import_id:run.id,item_id:item.id});
     });return;
    }
    if(!validResourceTags(item.tags,r)){await pool.query("UPDATE resource_import_items SET status='failed',error='TAGS_CHANGED' WHERE guild_id=$1 AND id=$2",[guild,item.id]);throw new ResourceImportError('TAGS_CHANGED');}
    // Existing approvals (including an import resumed after deployment) must pass
    // a fresh check. Network work stays outside the transaction and sending claim.
    let check:ResourceLinkCheck;
    try{check=await deps.checkLink(item.url);}catch{check={state:'review',reason:'NETWORK_OR_TLS',httpStatus:null};}
    if(!check||!['working','broken','review'].includes(check.state)||check.state==='working'&&!(Number.isInteger(check.httpStatus)&&Number(check.httpStatus)>=200&&Number(check.httpStatus)<300))check={state:'review',reason:'INVALID_CHECK',httpStatus:null};
    const pageTitle=!item.title_manual&&typeof check.title==='string'?titleText(check.title):'';
    const checkedExclusion=excludedResourceReason(pageTitle||item.title,item.url);
    const allowed=await postTx(pool,async db=>{
     if(!await scanIsCurrent(db,run))return false;
     const updated=await db.query(`UPDATE resource_import_items SET link_state=$5,link_reason=$6,link_http_status=$7,link_checked_at=NOW(),title=CASE WHEN NOT title_manual AND $10::text IS NOT NULL THEN $10 ELSE title END,status=$8,error=$9,revision=revision+1 WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND revision=$4 AND status='approved'`,[guild,run.id,item.id,item.revision,check.state,/^[A-Z0-9_]{1,40}$/.test(check.reason)?check.reason:'INVALID_CHECK',Number.isInteger(check.httpStatus)&&Number(check.httpStatus)>=100&&Number(check.httpStatus)<=599?check.httpStatus:null,checkedExclusion?'skipped':check.state==='working'?'approved':check.state==='broken'?'skipped':'failed',checkedExclusion|| (check.state==='working'?null:check.state==='broken'?(check.reason==='OFF_SOURCE_REDIRECT'?'LINK_SOURCE':'LINK_BROKEN'):'LINK_REVIEW'),pageTitle||null]);
     if(!updated.rowCount)return false;
     if(pageTitle)item.title=pageTitle;
     await db.query("UPDATE resource_imports SET next_at=NOW()+INTERVAL '5 seconds' WHERE guild_id=$1 AND id=$2",[guild,run.id]);
     await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_LINK_CHECK',{import_id:run.id,item_id:item.id,state:check.state});
     return check.state==='working'&&!checkedExclusion;
    });if(!allowed)return;
    let claimed=false;
    await postTx(pool,async db=>{await postLock(db,guild);const current=(await db.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,run.id])).rows[0];if(!current||current.paused||current.revision!==run.revision||current.phase!=='publishing')return;
     const freshRoles=await deps.readRoles(run.actor_id);if(!freshRoles||await getStaffAccess(db,guild,run.actor_id,freshRoles)!=='admin')throw new ResourceImportError('STAFF_REQUIRED');
     const known=(await db.query('SELECT 1 FROM resource_import_links WHERE guild_id=$1 AND import_id=$2 AND url_key=$3',[guild,run.id,item.url_key])).rowCount;
     if(known){await db.query("UPDATE resource_import_items SET status='duplicate' WHERE guild_id=$1 AND id=$2",[guild,item.id]);return;}
     claimed=!!(await db.query("UPDATE resource_import_items SET status='sending',started_at=NOW() WHERE guild_id=$1 AND id=$2 AND status='approved'",[guild,item.id])).rowCount;
     if(claimed)await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_DISPATCH',{import_id:run.id,item_id:item.id});
    });if(!claimed)return;
    let status='unknown',thread:string|null=null,dispatched=false,failure='DELIVERY_FAILED';
    try{
     // Recheck pause and tags immediately before the one external create call.
     const live=await deps.inspect(run.source_id,run.forum_id);if(!validResourceTags(item.tags,live))throw new ResourceImportError('TAGS_CHANGED');
     const roles=await deps.readRoles(run.actor_id);if(!roles||await getStaffAccess(pool,guild,run.actor_id,roles)!=='admin')throw new ResourceImportError('STAFF_REQUIRED');
     const current=(await pool.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,run.id])).rows[0];if(current?.paused||current?.revision!==run.revision)throw new ResourceImportError('PAUSED');
     dispatched=true;thread=await deps.create(run,item);if(!postId(thread))throw new Error('INVALID_THREAD');status='sent';
    }catch(err){const code=err instanceof ResourceImportError?err.code:err&&typeof err==='object'&&'code'in err?String(err.code):'';if(err instanceof ResourceImportError)failure=err.code;if(code==='160006'||code==='160007'){status='approved';failure='THREAD_CAPACITY';}else if(!dispatched||err instanceof ResourceImportError||['10003','50001','50013','50035','40058'].includes(code))status='failed';}
    await postTx(pool,async db=>{
     await db.query(`UPDATE resource_import_items SET status=$3,thread_id=$4,error=$5,archive_state=CASE WHEN $3='sent' THEN 'pending' ELSE archive_state END WHERE guild_id=$1 AND id=$2`,[guild,item.id,status,thread,status==='sent'?null:status==='unknown'?'UNCONFIRMED':failure]);
     if(status==='sent')await db.query('INSERT INTO resource_import_links(guild_id,import_id,url_key,thread_id,marker) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[guild,run.id,item.url_key,thread,item.id]);
     await db.query('UPDATE resource_imports SET paused=paused OR $3,error=$4,next_at=NOW()+INTERVAL \'5 seconds\' WHERE guild_id=$1 AND id=$2',[guild,run.id,status!=='sent',status==='sent'?null:status==='unknown'?'UNCONFIRMED':failure]);
     await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_RESULT',{import_id:run.id,item_id:item.id,status,thread_id:thread});
    });
   }
  }catch(err){
   failed=true;const failure=resourceFailure(err),task=run.originals_active?'originals':stage==='modo'||run.modo_active?'modo':stage==='archive'||run.archive_active?'archive':run.title_refresh_active?'titles':run.recovery_active?'recovery':run.cleanup_active?'cleanup':run.resume_task;
   // Scan stages only read Discord. Retrying them preserves their committed
   // cursors and cannot repeat a forum create, even when publishing is requested.
   const scanning=!task&&['forum-list','forum-messages','source'].includes(run.phase);
   const rateLimited=failure.code==='DISCORD_RATE_LIMIT'||failure.code==='RATE_LIMIT';
   const attempts=(run.retry_attempts??0)+1,retry=failure.retryable&&(scanning&&(rateLimited||attempts<=3)||!!task&&attempts<=3),delay=Math.max(failure.delay,30*Math.min(attempts,3));
   let changed=false;
   if(retry&&scanning)changed=!!(await pool.query("UPDATE resource_imports SET error=$3,retry_attempts=$5,next_at=NOW()+$6::int*INTERVAL '1 second' WHERE guild_id=$1 AND id=$2 AND revision=$4 AND NOT paused",[guild,run.id,failure.code,run.revision,Math.min(attempts,4),delay])).rowCount;
   else if(retry)changed=!!(await pool.query("UPDATE resource_imports SET paused=TRUE,archive_active=archive_active OR $5='archive',modo_active=modo_active OR $5='modo',originals_active=originals_active OR $5='originals',resume_task=$5,error=$3,retry_attempts=$6,next_at=NOW()+$7::int*INTERVAL '1 second' WHERE guild_id=$1 AND id=$2 AND revision=$4",[guild,run.id,failure.code,run.revision,task,attempts,delay])).rowCount;
   else changed=!!(await pool.query('UPDATE resource_imports SET paused=TRUE,originals_active=FALSE,modo_active=FALSE,archive_active=FALSE,cleanup_active=FALSE,recovery_active=FALSE,title_refresh_active=FALSE,resume_task=$5,retry_attempts=$6,error=$3,revision=revision+1 WHERE guild_id=$1 AND id=$2 AND revision=$4',[guild,run.id,failure.code,run.revision,task,Math.min(attempts,4)])).rowCount;
   if(changed)console.error(`Resource import ${retry?'retry scheduled':'paused'}; guild=${guild}; import=${run.id}; task=${task??run.phase}; stage=${stage}; code=${failure.code}.`);
  }finally{if(!failed&&(run.retry_attempts??0)>0)await pool.query('UPDATE resource_imports SET retry_attempts=0,error=NULL WHERE guild_id=$1 AND id=$2 AND revision=$3',[guild,run.id,run.revision]);}
 }finally{if(held)try{const r=await lock.query<{unlocked:boolean}>("SELECT pg_advisory_unlock(hashtext($1),hashtext('resource-import')) AS unlocked",[guild]);if(!r.rows[0]?.unlocked)discard=true;}catch{discard=true;}lock.release(discard?new Error('Resource import lock unavailable'):undefined);}
}
export function startResourceImportWorker(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:ResourceDependencies,ready:()=>boolean){let work:Promise<unknown>|undefined,stopping=false;const timer=setInterval(()=>{if(stopping||work||!ready())return;work=stepResourceImport(pool,guild,deps).catch(error=>console.error(`Resource import worker unavailable; guild=${guild}; code=${resourceFailure(error).code}.`)).finally(()=>{work=undefined;});},2000);timer.unref();return {stop:async()=>{stopping=true;clearInterval(timer);await work;}};}

async function stepResourceCleanup(pool:Pick<Pool,'query'|'connect'>,run:ResourceImport,deps:ResourceDependencies){
 const guild=run.guild_id;
 const item=(await pool.query<ResourceItem>("SELECT * FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='sent' AND cleanup_state IN ('pending','removing') ORDER BY source_message::numeric,id LIMIT 1",[guild,run.id])).rows[0];
 if(!item){await pool.query('UPDATE resource_imports SET cleanup_active=FALSE,resume_task=NULL,retry_attempts=0,error=NULL,revision=revision+1 WHERE guild_id=$1 AND id=$2 AND revision=$3',[guild,run.id,run.revision]);return;}
 let check:ResourceLinkCheck;try{check=await deps.checkLink(item.url);}catch{check={state:'review',reason:'NETWORK_OR_TLS',httpStatus:null};}
 // Only a confirmed off-source redirect authorizes deletion. A timeout, 404,
 // login page or checker failure never authorizes deletion of an existing post.
 const removing=item.cleanup_state==='removing';
 const offSource=check?.state==='broken'&&check.reason==='OFF_SOURCE_REDIRECT';
 const live=async(db:Pick<Pool,'query'>)=>{const row=(await db.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,run.id])).rows[0];return !!row&&row.paused&&row.cleanup_active&&row.revision===run.revision;};
 const claimed=await postTx(pool,async db=>{
  await postLock(db,guild);if(!await live(db))return false;
  const state=offSource||removing?'removing':check?.state==='working'?'kept':'held';
  const updated=await db.query("UPDATE resource_import_items SET cleanup_state=$4,cleanup_reason=$5,cleanup_checked_at=NOW() WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND status='sent' AND cleanup_state IN ('pending','removing')",[guild,run.id,item.id,state,offSource||removing?'OFF_SOURCE_REDIRECT':/^[A-Z0-9_]{1,40}$/.test(check?.reason??'')?check.reason:'INVALID_CHECK']);
  if(!updated.rowCount)return false;
  await db.query("UPDATE resource_imports SET next_at=NOW()+INTERVAL '5 seconds' WHERE guild_id=$1 AND id=$2",[guild,run.id]);
  await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_CLEANUP_CHECK',{import_id:run.id,item_id:item.id,state});return state==='removing';
 });if(!claimed)return;
 let state='removed',reason='OFF_SOURCE_REDIRECT';
 try{
  const roles=await deps.readRoles(run.actor_id);if(!roles||await getStaffAccess(pool,guild,run.actor_id,roles)!=='admin')throw new ResourceImportError('STAFF_REQUIRED');
  await deps.inspect(run.source_id,run.forum_id);if(!await live(pool))return;
  if(!deps.removeImported)throw new ResourceImportError('CLEANUP_UNAVAILABLE');
  const removed=await deps.removeImported(run,item,async()=>{const roles=await deps.readRoles(run.actor_id);return !!roles&&await getStaffAccess(pool,guild,run.actor_id,roles)==='admin'&&await live(pool);},offSource);if(removed==='kept'){state=check?.state==='working'?'kept':'held';reason=check?.reason??'INVALID_CHECK';}else if(removed!=='removed'&&removed!=='missing')throw Error('UNCONFIRMED_DELETE');
 }catch(error){if(resourceFailure(error).retryable)throw error;state='failed';reason=error instanceof ResourceImportError?error.code:'CLEANUP_FAILED';}
 await postTx(pool,async db=>{
  await db.query("UPDATE resource_import_items SET cleanup_state=$4,cleanup_reason=$5,cleanup_checked_at=NOW(),status=CASE WHEN $4='removed' THEN 'skipped' ELSE status END,error=CASE WHEN $4='removed' THEN 'LINK_SOURCE' ELSE error END,revision=revision+1 WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND cleanup_state='removing'",[guild,run.id,item.id,state,reason]);
  if(state==='removed')await db.query('DELETE FROM resource_import_links WHERE guild_id=$1 AND import_id=$2 AND marker=$3 AND thread_id=$4',[guild,run.id,item.id,item.thread_id]);
  await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_CLEANUP_RESULT',{import_id:run.id,item_id:item.id,state,thread_id:item.thread_id});
 });
}

async function stepResourceRecovery(pool:Pick<Pool,'query'|'connect'>,run:ResourceImport,deps:ResourceDependencies){
 const guild=run.guild_id;
 const item=(await pool.query<ResourceItem>("SELECT * FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND recovery_state='pending' ORDER BY source_message::numeric,id LIMIT 1",[guild,run.id])).rows[0];
 if(!item){await pool.query('UPDATE resource_imports SET recovery_active=FALSE,resume_task=NULL,retry_attempts=0,error=NULL,revision=revision+1 WHERE guild_id=$1 AND id=$2 AND revision=$3',[guild,run.id,run.revision]);return;}
 let check:ResourceLinkCheck;try{check=await deps.checkLink(item.url);}catch{check={state:'review',reason:'NETWORK_OR_TLS',httpStatus:null};}
 if(!check||!['working','broken','review'].includes(check.state))check={state:'review',reason:'INVALID_CHECK',httpStatus:null};
 let present:'kept'|'missing'|'unverified'='unverified';
 if(item.status==='sent'&&check.state==='working'&&deps.removeImported)try{
  // Verification only: disable deletion and deny the last mutation gate too.
  const found=await deps.removeImported(run,item,async()=>false,false);
  if(found==='kept'||found==='missing')present=found;
 }catch{}
 const working=check?.state==='working'&&Number.isInteger(check.httpStatus)&&Number(check.httpStatus)>=200&&Number(check.httpStatus)<300;
 await postTx(pool,async db=>{
  await postLock(db,guild);const live=(await db.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,run.id])).rows[0];
  if(!live?.paused||!live.recovery_active||live.revision!==run.revision)return;
  const roles=await deps.readRoles(run.actor_id);if(!roles||await getStaffAccess(db,guild,run.actor_id,roles)!=='admin')throw new ResourceImportError('STAFF_REQUIRED');
  const sent=item.status==='sent',eligible=item.status==='skipped'&&item.error==='LINK_SOURCE'||sent&&present==='missing';
  const keep=working&&sent&&present==='kept',ready=working&&eligible,state=ready?'ready':keep?'kept':'held';
  const updated=await db.query(`UPDATE resource_import_items SET recovery_state=$5,recovery_reason=$6,recovery_checked_at=NOW(),link_state=$10,link_reason=$6,link_http_status=$11,link_checked_at=NOW(),status=CASE WHEN $7 THEN 'approved' ELSE status END,thread_id=CASE WHEN $7 THEN NULL ELSE thread_id END,cleanup_state=CASE WHEN $8 THEN 'kept' WHEN $7 THEN 'unchecked' ELSE cleanup_state END,cleanup_reason=CASE WHEN $9 THEN NULL ELSE cleanup_reason END,error=CASE WHEN $9 THEN NULL ELSE error END,revision=revision+1 WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND revision=$4 AND recovery_state='pending'`,[guild,run.id,item.id,item.revision,state,/^[A-Z0-9_]{1,40}$/.test(check?.reason??'')?check.reason:'INVALID_CHECK',ready,keep,ready||keep,check.state,Number.isInteger(check.httpStatus)&&Number(check.httpStatus)>=100&&Number(check.httpStatus)<=599?check.httpStatus:null]);
  if(updated.rowCount)await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_SOURCE_RECOVERY',{import_id:run.id,item_id:item.id,state});
  await db.query("UPDATE resource_imports SET next_at=NOW()+INTERVAL '5 seconds' WHERE guild_id=$1 AND id=$2",[guild,run.id]);
 });
}

async function stepResourceTitles(pool:Pick<Pool,'query'|'connect'>,run:ResourceImport,deps:ResourceDependencies){
 const guild=run.guild_id;
 const item=(await pool.query<ResourceItem>("SELECT * FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND NOT title_manual AND status IN ('pending','approved','failed','sent') AND title_job_state IN ('pending','sending') ORDER BY source_message::numeric,id LIMIT 1",[guild,run.id])).rows[0];
 if(!item){await pool.query('UPDATE resource_imports SET title_refresh_active=FALSE,resume_task=NULL,retry_attempts=0,error=NULL,revision=revision+1 WHERE guild_id=$1 AND id=$2 AND revision=$3',[guild,run.id,run.revision]);return;}
 const live=async(db:Pick<Pool,'query'>)=>{const row=(await db.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,run.id])).rows[0];return !!row?.paused&&row.title_refresh_active&&row.revision===run.revision;};
 let proposed=item.title_job_state==='sending'?item.title_job_title??'':'';
 if(item.title_job_state!=='sending'){
  let check:ResourceLinkCheck|undefined;try{check=await (deps.readTitle??deps.checkLink)(item.url);}catch{}
  proposed=check?.state==='working'&&Number.isInteger(check.httpStatus)&&Number(check.httpStatus)>=200&&Number(check.httpStatus)<300&&typeof check.title==='string'?titleText(check.title):'';
 }
 const previous=item.title_job_state==='sending'?item.title_job_previous??item.title:item.title;
 const claimed=await postTx(pool,async db=>{
  await postLock(db,guild);if(!await live(db))return false;
  const roles=await deps.readRoles(run.actor_id);if(!roles||await getStaffAccess(db,guild,run.actor_id,roles)!=='admin')throw new ResourceImportError('STAFF_REQUIRED');
  const state=!proposed?'unavailable':item.status==='sent'?'sending':proposed===item.title?'unchanged':'updated';
  const updated=await db.query(`UPDATE resource_import_items SET title_job_state=$5,title_job_previous=$6,title_job_title=$7,title_job_reason=$8,title_checked_at=NOW(),title=CASE WHEN $9 THEN $7 ELSE title END,revision=revision+1 WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND revision=$4 AND NOT title_manual AND title_job_state IN ('pending','sending')`,[guild,run.id,item.id,item.revision,state,previous,proposed||null,proposed?null:'TITLE_UNAVAILABLE',!!proposed&&item.status!=='sent']);
  if(updated.rowCount)await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_TITLE_CHECK',{import_id:run.id,item_id:item.id,state});
  await db.query("UPDATE resource_imports SET next_at=NOW()+INTERVAL '2 seconds' WHERE guild_id=$1 AND id=$2",[guild,run.id]);return !!updated.rowCount&&state==='sending';
 });if(!claimed)return;
 let state='failed',reason:string|null='TITLE_FAILED',actual=item.title;
 try{
  const roles=await deps.readRoles(run.actor_id);if(!roles||await getStaffAccess(pool,guild,run.actor_id,roles)!=='admin')throw new ResourceImportError('STAFF_REQUIRED');
  await deps.inspect(run.source_id,run.forum_id);if(!await live(pool))return;
  if(!deps.renameImported)throw new ResourceImportError('TITLE_UNAVAILABLE');
  const outcome=await deps.renameImported(run,{...item,title:previous},proposed,async()=>{const roles=await deps.readRoles(run.actor_id);return !!roles&&await getStaffAccess(pool,guild,run.actor_id,roles)==='admin'&&await live(pool);});
  if(!outcome||!['updated','unchanged','manual','missing'].includes(outcome.state))throw Error('INVALID_TITLE_RESULT');
  state=outcome.state;reason=state==='manual'?'TITLE_MANUAL':state==='missing'?'TITLE_MISSING':null;
  if(state==='updated'||state==='unchanged')actual=proposed;else if(state==='manual'&&typeof outcome.title==='string')actual=titleText(outcome.title)||item.title;
 }catch(error){const failure=resourceFailure(error);if(failure.retryable)throw error;reason=failure.code;console.error(`Resource title update deferred; guild=${guild}; import=${run.id}; code=${reason}.`);}
 await postTx(pool,async db=>{
  const changed=await db.query(`UPDATE resource_import_items SET title_job_state=$4,title_job_reason=$5,title=$6,title_manual=title_manual OR $7,revision=revision+1 WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND title_job_state='sending' AND title_job_previous=$8 AND title_job_title=$9`,[guild,run.id,item.id,state,reason,actual,state==='manual',previous,proposed]);
  if(changed.rowCount)await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_TITLE_RESULT',{import_id:run.id,item_id:item.id,state,thread_id:item.thread_id});
 });
}

async function stepResourcePostTask(pool:Pick<Pool,'query'|'connect'>,run:ResourceImport,deps:ResourceDependencies,modo=false){
 const guild=run.guild_id,mode=modo?'modo':'archive',active=modo?'modo_active':'archive_active',stateColumn=modo?'modo_state':'archive_state',reasonColumn=modo?'modo_reason':'archive_reason',checkedColumn=modo?'modo_checked_at':'archive_checked_at';
 const inFlight=modo?'removing':'archiving',states=modo?['pending','removing']:['unchecked','pending','archiving'];
 const item=(await pool.query<ResourceItem>(`SELECT * FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='sent' AND ${stateColumn}=ANY($3::text[]) ORDER BY source_message::numeric,id LIMIT 1`,[guild,run.id,states])).rows[0];
 if(!item){if(run[active])await pool.query(`UPDATE resource_imports SET ${active}=FALSE,resume_task=NULL,retry_attempts=0,error=NULL,revision=revision+1 WHERE guild_id=$1 AND id=$2 AND revision=$3`,[guild,run.id,run.revision]);return;}
 if(modo?!deps.removeModoImported:!deps.archiveImported)throw new ResourceImportError(modo?'MODO_UNAVAILABLE':'ARCHIVE_UNAVAILABLE');
 const live=async(db:Pick<Pool,'query'>)=>{const row=(await db.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,run.id])).rows[0];return !!row&&row.revision===run.revision&&(run[active]?row.paused&&row[active]:!row.paused&&row.publishing);};
 const claimed=await postTx(pool,async db=>{
  await postLock(db,guild);if(!await live(db))return false;
  if(!modo){
   const age=resourceArchiveAge(item.source_date);
   if(age!=='old'){
    const state=age==='recent'?'recent':'held',reason=age==='recent'?'ARCHIVE_RECENT':'ARCHIVE_DATE';
    await db.query("UPDATE resource_import_items SET archive_state=$5,archive_reason=$6,archive_checked_at=NOW() WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND status='sent' AND thread_id=$4 AND archive_state=ANY($7::text[])",[guild,run.id,item.id,item.thread_id,state,reason,states]);
    await postAudit(db,guild,run.actor_id,'RESOURCE_IMPORT_ARCHIVE_CHECK',{import_id:run.id,item_id:item.id,state});
    await db.query("UPDATE resource_imports SET next_at=NOW()+INTERVAL '5 seconds' WHERE guild_id=$1 AND id=$2 AND revision=$3",[guild,run.id,run.revision]);return false;
   }
  }
  const changed=await db.query(`UPDATE resource_import_items SET ${stateColumn}=$5,${reasonColumn}=NULL WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND status='sent' AND thread_id=$4 AND ${stateColumn}=ANY($6::text[])`,[guild,run.id,item.id,item.thread_id,inFlight,states]);
  if(!changed.rowCount)return false;
  await postAudit(db,guild,run.actor_id,modo?'RESOURCE_IMPORT_MODO_DISPATCH':'RESOURCE_IMPORT_ARCHIVE_DISPATCH',{import_id:run.id,item_id:item.id,thread_id:item.thread_id});return true;
 });if(!claimed)return;
 let state:string,reason:string|null=null;
 try{
  const current=async()=>{const roles=await deps.readRoles(run.actor_id);return !!roles&&await getStaffAccess(pool,guild,run.actor_id,roles)==='admin'&&await live(pool);};
  if(modo){
   if(!isModoResource(item.title,item.url))state='kept';
   else{const removed=await deps.removeModoImported!(run,item,current);if(!['removed','missing','kept'].includes(removed))throw Error('UNCONFIRMED_DELETE');state=removed==='missing'?'removed':removed;}
  }else{state=await deps.archiveImported!(run,item,current);if(!['archived','missing','recent'].includes(state))throw Error('UNCONFIRMED_ARCHIVE');}
 }catch(error){
  if(error instanceof ResourceImportError&&['THREAD_SCOPE','ARCHIVE_OWNERSHIP','ARCHIVE_DATE','MODO_OWNERSHIP'].includes(error.code)){state='held';reason=error.code;}
  else throw error;
 }
 await postTx(pool,async db=>{
  await db.query(`UPDATE resource_import_items SET ${stateColumn}=$4,${reasonColumn}=$5,${checkedColumn}=NOW(),status=CASE WHEN $7::boolean AND $4='removed' THEN 'skipped' ELSE status END,error=CASE WHEN $7::boolean AND $4='removed' THEN 'LINK_MODO' ELSE error END,revision=revision+CASE WHEN $7::boolean THEN 1 ELSE 0 END WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND status='sent' AND thread_id=$6 AND ${stateColumn}=$8`,[guild,run.id,item.id,state,reason,item.thread_id,modo,inFlight]);
  if(modo&&state==='removed')await db.query('DELETE FROM resource_import_links WHERE guild_id=$1 AND import_id=$2 AND marker=$3 AND thread_id=$4',[guild,run.id,item.id,item.thread_id]);
  await postAudit(db,guild,run.actor_id,modo?'RESOURCE_IMPORT_MODO_RESULT':'RESOURCE_IMPORT_ARCHIVE_RESULT',{import_id:run.id,item_id:item.id,thread_id:item.thread_id,state});
  await db.query("UPDATE resource_imports SET next_at=NOW()+INTERVAL '5 seconds' WHERE guild_id=$1 AND id=$2 AND revision=$3",[guild,run.id,run.revision]);
 });
}
