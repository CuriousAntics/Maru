import type {APIEmbed} from 'discord.js';
import type {Pool} from 'pg';
import {postTx,postLock,postAudit} from './announcements.js';
import {getStaffAccess} from './staff-access.js';
import {ResourceImportError,resourceFailure} from './resource-import.js';
import type {ResourceDependencies,ResourceImport} from './resource-import.js';
import type {ResourceItem} from './resource-links.js';

export function withoutOriginalMessage(embeds:APIEmbed[],marker:string,expected:string):APIEmbed[]|null{
 const own=embeds.filter(embed=>embed.footer?.text===marker);
 if(own.length!==1)throw new ResourceImportError('ORIGINAL_OWNERSHIP');
 const fields=own[0]!.fields??[],original=fields.filter(field=>field.name==='Original message');
 if(!original.length)return null;
 if(original.length!==1||original[0]!.value!==expected)throw new ResourceImportError('ORIGINAL_CHANGED');
 // Re-sending non-rich generated previews could change them. Leave those posts
 // for inspection rather than reconstructing or dropping unrelated embeds.
 if(embeds.some(embed=>embed.type&&embed.type!=='rich'))throw new ResourceImportError('ORIGINAL_CHANGED');
 return embeds.map(embed=>embed===own[0]?{...embed,fields:fields.filter(field=>field!==original[0])}:embed);
}

export async function stepOriginalLinks(pool:Pick<Pool,'query'|'connect'>,run:ResourceImport,deps:ResourceDependencies){
 if(!deps.removeOriginalLink)throw new ResourceImportError('ORIGINAL_UNAVAILABLE');
 const guild=run.guild_id,item=(await pool.query<ResourceItem>("SELECT * FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 AND status='sent' AND original_link_state IN ('pending','editing') ORDER BY source_message::numeric,id LIMIT 1",[guild,run.id])).rows[0];
 if(!item){await pool.query('UPDATE resource_imports SET originals_active=FALSE,resume_task=NULL,retry_attempts=0,error=NULL,revision=revision+1 WHERE guild_id=$1 AND id=$2 AND revision=$3',[guild,run.id,run.revision]);return;}
 const live=async(db:Pick<Pool,'query'>)=>{const current=(await db.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,run.id])).rows[0];return !!current?.paused&&current.originals_active&&current.phase==='completed'&&current.revision===run.revision;};
 const claimed=await postTx(pool,async db=>{
  await postLock(db,guild);if(!await live(db))return false;
  const result=await db.query("UPDATE resource_import_items SET original_link_state='editing',original_link_reason=NULL WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND status='sent' AND thread_id=$4 AND original_link_state IN ('pending','editing')",[guild,run.id,item.id,item.thread_id]);
  if(!result.rowCount)return false;
  await postAudit(db,guild,run.actor_id,'RESOURCE_ORIGINAL_LINK_DISPATCH',{import_id:run.id,item_id:item.id,thread_id:item.thread_id});return true;
 });if(!claimed)return;
 const current=async()=>{const roles=await deps.readRoles(run.actor_id);return !!roles&&await getStaffAccess(pool,guild,run.actor_id,roles)==='admin'&&await live(pool);};
 // Commit the compensating archive obligation BEFORE an unarchive call. Recovery
 // runs under the same guild worker lock even if this job is later paused.
 const archiveIntent=async()=>postTx(pool,async db=>{
  await postLock(db,guild);if(!await live(db))return false;
  const roles=await deps.readRoles(run.actor_id);if(!roles||await getStaffAccess(db,guild,run.actor_id,roles)!=='admin')return false;
  const result=await db.query("UPDATE resource_import_items SET original_restore_archive=TRUE,original_restore_at=NOW() WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND status='sent' AND thread_id=$4 AND original_link_state='editing'",[guild,run.id,item.id,item.thread_id]);
  if(result.rowCount)await postAudit(db,guild,run.actor_id,'RESOURCE_ORIGINAL_RESTORE_INTENT',{import_id:run.id,item_id:item.id,thread_id:item.thread_id});return !!result.rowCount;
 });
 let state:string,reason:string|null=null;
 try{state=await deps.removeOriginalLink(run,item,current,archiveIntent);if(!['updated','unchanged','missing'].includes(state))throw Error('UNCONFIRMED_ORIGINAL_EDIT');}
 catch(error){if(error instanceof ResourceImportError&&['THREAD_SCOPE','ORIGINAL_OWNERSHIP','ORIGINAL_CHANGED'].includes(error.code)){state='held';reason=error.code;}else throw error;}
 await postTx(pool,async db=>{
  await db.query("UPDATE resource_import_items SET original_link_state=$4,original_link_reason=$5,original_link_checked_at=NOW() WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND status='sent' AND thread_id=$6 AND original_link_state='editing'",[guild,run.id,item.id,state,reason,item.thread_id]);
  await postAudit(db,guild,run.actor_id,'RESOURCE_ORIGINAL_LINK_RESULT',{import_id:run.id,item_id:item.id,thread_id:item.thread_id,state});
  await db.query("UPDATE resource_imports SET next_at=NOW()+INTERVAL '5 seconds' WHERE guild_id=$1 AND id=$2 AND revision=$3",[guild,run.id,run.revision]);
 });
}

// Returns true while ANY restoration is pending, so no other importer mutation
// can accumulate reopened threads. Pause stops edits, but permits this recorded
// compensating action. It rechecks bot ownership, forum, URL and import marker.
export async function restoreOriginalArchive(pool:Pick<Pool,'query'|'connect'>,guild:string,deps:ResourceDependencies):Promise<boolean>{
 const item=(await pool.query<ResourceItem&{due:boolean}>("SELECT *,original_restore_at<=NOW() AS due FROM resource_import_items WHERE guild_id=$1 AND original_restore_archive ORDER BY original_restore_at,import_id,id LIMIT 1",[guild])).rows[0];if(!item)return false;if(!item.due)return true;
 const run=(await pool.query<ResourceImport>('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,item.import_id])).rows[0];if(!run)return true;
 try{
  if(!deps.restoreOriginalArchive)throw new ResourceImportError('ORIGINAL_UNAVAILABLE');
  const state=await deps.restoreOriginalArchive(run,item);if(!['archived','missing'].includes(state))throw Error('UNCONFIRMED_ARCHIVE_RESTORE');
  await postTx(pool,async db=>{
   await db.query("UPDATE resource_import_items SET original_restore_archive=FALSE,original_link_reason=CASE WHEN original_link_state IN ('updated','unchanged','missing') THEN NULL ELSE original_link_reason END WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND thread_id=$4 AND original_restore_archive",[guild,run.id,item.id,item.thread_id]);
   await postAudit(db,guild,run.actor_id,'RESOURCE_ORIGINAL_ARCHIVE_RESTORED',{import_id:run.id,item_id:item.id,thread_id:item.thread_id,state});
  });
 }catch(error){const failure=resourceFailure(error);await pool.query("UPDATE resource_import_items SET original_link_reason=$4,original_restore_at=NOW()+$5::int*INTERVAL '1 second' WHERE guild_id=$1 AND import_id=$2 AND id=$3 AND original_restore_archive",[guild,run.id,item.id,failure.code,Math.max(30,failure.delay)]);console.error(`Resource original archive restore pending; guild=${guild}; import=${run.id}; code=${failure.code}.`);}
 return true;
}
