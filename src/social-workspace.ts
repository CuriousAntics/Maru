import type {Pool, PoolClient} from 'pg';
import {postLock, postTx, postAudit, postUuid} from './announcements.js';
import type {PostStaff} from './announcements.js';
import {digest} from './web-security.js';
import {getStaffAccess} from './staff-access.js';
import {validateSchedule} from './post-schedule.js';
import type {PostSchedule} from './post-schedule.js';

export const socialPlatforms = ['x', 'bluesky', 'linkedin', 'instagram'] as const;
export type SocialPlatform = typeof socialPlatforms[number];
export const socialNames: Record<SocialPlatform, string> = {x:'X', bluesky:'Bluesky', linkedin:'LinkedIn', instagram:'Instagram'};
export type SocialDraft = {
  id:string; title:string; platforms:SocialPlatform[]; captions:Record<SocialPlatform,string>;
  notes:string; schedule:PostSchedule|null; state:'draft'|'archived'; revision:number;
  updated_by:string; updated_at:Date;
};
export type SocialMedia = {id:string; filename:string; alt_text:string; mime_type:string; width:number; height:number; data:Buffer};
export type SocialMediaInfo = Omit<SocialMedia,'data'>;
export class SocialWorkspaceError extends Error {constructor(public readonly code:string){super(code);}}
export const emptyCaptions = (): Record<SocialPlatform,string> => ({x:'',bluesky:'',linkedin:'',instagram:''});

// Accept raster uploads only. Never serve arbitrary files or SVG as inline media.
export function socialImage(data:Buffer): {mime:string;width:number;height:number} {
  if(!Buffer.isBuffer(data)||!data.length||data.length>5242880)throw new SocialWorkspaceError('IMAGE');
  let mime='', width=0, height=0;
  if(data.length>=33&&data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&data.readUInt32BE(8)===13&&data.toString('ascii',12,16)==='IHDR') {
    mime='image/png';width=data.readUInt32BE(16);height=data.readUInt32BE(20);
  } else if(data.length>=4&&data.readUInt16BE(0)===0xffd8&&data.readUInt16BE(data.length-2)===0xffd9) {
    mime='image/jpeg';let at=2;
    while(at+3<data.length) {
      if(data[at]!==0xff)break;
      while(data[at]===0xff)at++;
      const marker=data[at++];if(marker===undefined||marker===0xda||marker===0xd9)break;
      if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
      if(at+2>data.length)break;
      const length=data.readUInt16BE(at);if(length<2||at+length>data.length)break;
      if([0xc0,0xc1,0xc2].includes(marker)&&length>=8) {height=data.readUInt16BE(at+3);width=data.readUInt16BE(at+5);break;}
      at+=length;
    }
  }
  if(!mime||width<1||height<1||width>20000||height>20000||width*height>40000000)throw new SocialWorkspaceError('IMAGE');
  return {mime,width,height};
}

async function authorize(db:PoolClient,i:PostStaff) {
  if(!(await db.query('SELECT 1 FROM dashboard_sessions WHERE guild_id=$1 AND user_id=$2 AND token_hash=$3 AND expires_at>NOW()', [i.guildId,i.actorId,digest(i.token)])).rowCount)throw new SocialWorkspaceError('SESSION_EXPIRED');
  const roles=await i.readRoles(i.actorId);
  if(!roles||await getStaffAccess(db,i.guildId,i.actorId,roles)!=='admin')throw new SocialWorkspaceError('STAFF_REQUIRED');
}

export async function saveSocialDraft(pool:Pick<Pool,'connect'>,i:PostStaff&{
  id:string; revision:number; action:'save'|'delete'; title:string; platforms:SocialPlatform[];
  captions:Record<SocialPlatform,string>; notes:string; schedule:PostSchedule|null;
  state:'draft'|'archived'; keep:{id:string;alt:string}[];
  uploads:{id:string;filename:string;alt:string;data:Buffer}[]; confirmation?:string;
}) {
  if(!postUuid(i.id)||!Number.isInteger(i.revision)||i.revision<0||i.revision>=2147483647||!['save','delete'].includes(i.action))throw new SocialWorkspaceError('INPUT');
  await postTx(pool,async db=>{
    await postLock(db,i.guildId);await authorize(db,i);
    const old=(await db.query<SocialDraft>('SELECT * FROM social_drafts WHERE guild_id=$1 AND id=$2', [i.guildId,i.id])).rows[0];
    if((old?.revision??0)!==i.revision)throw new SocialWorkspaceError('STALE');
    if(i.action==='delete') {
      if(!old)throw new SocialWorkspaceError('NOT_FOUND');
      if(i.confirmation!=='DELETE')throw new SocialWorkspaceError('CONFIRM');
      await db.query('DELETE FROM social_drafts WHERE guild_id=$1 AND id=$2',[i.guildId,i.id]);
      await postAudit(db,i.guildId,i.actorId,'SOCIAL_DRAFT_DELETED',{draft_id:i.id,revision:i.revision});return;
    }
    if(typeof i.title!=='string'||!i.title.trim()||i.title.length>100||typeof i.notes!=='string'||i.notes.length>2000||!['draft','archived'].includes(i.state)||!Array.isArray(i.platforms)||!i.platforms.length||i.platforms.length>4||i.platforms.some(p=>!socialPlatforms.includes(p))||new Set(i.platforms).size!==i.platforms.length||!i.captions||Object.keys(i.captions).length!==4||socialPlatforms.some(p=>typeof i.captions[p]!=='string'||i.captions[p].length>4000)||[i.title,i.notes,...socialPlatforms.map(p=>i.captions[p])].some(s=>s.includes('\0')))throw new SocialWorkspaceError('INPUT');
    if(i.schedule)validateSchedule(i.schedule);
    if(!Array.isArray(i.keep)||!Array.isArray(i.uploads)||i.keep.length+i.uploads.length>4||i.keep.some(f=>!postUuid(f.id)||typeof f.alt!=='string'||f.alt.length>1000||f.alt.includes('\0'))||i.uploads.some(f=>!postUuid(f.id)||typeof f.alt!=='string'||f.alt.length>1000||f.alt.includes('\0')||typeof f.filename!=='string'||!f.filename||f.filename.length>255||/[\x00-\x1f\x7f/\\]/.test(f.filename))||new Set([...i.keep,...i.uploads].map(f=>f.id)).size!==i.keep.length+i.uploads.length)throw new SocialWorkspaceError('IMAGE');
    const images=i.uploads.map(file=>({...file,...socialImage(file.data)}));
    const existing=(await db.query<{id:string}>('SELECT id FROM social_draft_media WHERE guild_id=$1 AND draft_id=$2',[i.guildId,i.id])).rows;
    if(i.keep.some(f=>!existing.some(old=>old.id===f.id)))throw new SocialWorkspaceError('IMAGE');
    if(!old&&((await db.query('SELECT 1 FROM social_drafts WHERE guild_id=$1 LIMIT 200',[i.guildId])).rowCount??0)>=200)throw new SocialWorkspaceError('LIMIT');
    await db.query(`INSERT INTO social_drafts(guild_id,id,title,platforms,captions,notes,schedule,state,revision,updated_by)
      VALUES($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,$9,$10)
      ON CONFLICT(guild_id,id) DO UPDATE SET title=$3,platforms=$4,captions=$5::jsonb,notes=$6,schedule=$7::jsonb,state=$8,revision=$9,updated_by=$10,updated_at=NOW()`,
      [i.guildId,i.id,i.title.trim(),i.platforms,JSON.stringify(i.captions),i.notes,JSON.stringify(i.schedule),i.state,i.revision+1,i.actorId]);
    await db.query('DELETE FROM social_draft_media WHERE guild_id=$1 AND draft_id=$2 AND NOT(id=ANY($3::uuid[]))',[i.guildId,i.id,i.keep.map(f=>f.id)]);
    for(const [position,file] of i.keep.entries())await db.query('UPDATE social_draft_media SET alt_text=$4,position=$5 WHERE guild_id=$1 AND draft_id=$2 AND id=$3',[i.guildId,i.id,file.id,file.alt,position]);
    for(const [index,f] of images.entries())await db.query('INSERT INTO social_draft_media(guild_id,id,draft_id,filename,alt_text,position,mime_type,width,height,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[i.guildId,f.id,i.id,f.filename,f.alt,i.keep.length+index,f.mime,f.width,f.height,f.data]);
    await postAudit(db,i.guildId,i.actorId,'SOCIAL_DRAFT_SAVED',{draft_id:i.id,revision:i.revision+1,platforms:i.platforms,state:i.state,media_count:i.keep.length+i.uploads.length,has_planned_schedule:!!i.schedule});
  });
}
