import type { Pool } from 'pg';
import { digest } from './web-security.js';
import { getStaffAccess } from './staff-access.js';
import { postUuid } from './announcements.js';

export type ChatClearResources = { channels: { id: string; name: string; usable: boolean }[] };
export type ChatClearSettings = {
  guild_id: string; id:string; enabled: boolean; channel_id: string | null; interval_hours: number;
  next_run_at: Date | string | null; revision: number; deleted:boolean;
};
export class ChatClearError extends Error {
  constructor(public readonly code: string) { super(code); }
}
export async function readChatClearSettings(db: Pick<Pool, 'query'>, guildId: string, id:string): Promise<ChatClearSettings> {
  return (await db.query<ChatClearSettings>('SELECT * FROM chat_clear_settings WHERE guild_id=$1 AND id=$2 AND NOT deleted', [guildId,id])).rows[0]
    ?? { guild_id:guildId,id,enabled:false,channel_id:null,interval_hours:6,next_run_at:null,revision:0,deleted:false };
}
export async function saveChatClearSettings(pool: Pick<Pool, 'connect'>, input: {
  guildId: string; actorId: string; token: string; id:string; revision: number; enabled: boolean;
  channelId: string | null; intervalHours: number; reason: string; action?:'save'|'delete'; confirmation?:string;
  readRoles: (id: string) => Promise<string[] | null>; readResources: () => Promise<ChatClearResources>;
}) {
  const reason = input.reason.trim(),action=input.action??'save';
  if (!postUuid(input.id)||!['save','delete'].includes(action)||!reason || reason.length > 500 || typeof input.enabled !== 'boolean' ||
      !Number.isInteger(input.intervalHours) || input.intervalHours < 1 || input.intervalHours > 720 ||
      !Number.isInteger(input.revision) || input.revision < 0 || input.revision >= 2147483647 ||
      input.channelId !== null && !/^\d{17,20}$/.test(input.channelId)) throw new ChatClearError('INVALID_INPUT');
  const db = await pool.connect();let discard=false;
  try {
    await db.query('BEGIN');await db.query("SET LOCAL lock_timeout='5s'");
    if (!(await db.query('SELECT 1 FROM guild_settings WHERE guild_id=$1 FOR NO KEY UPDATE', [input.guildId])).rowCount)throw new ChatClearError('NOT_CONFIGURED');
    if (!(await db.query('SELECT 1 FROM dashboard_sessions WHERE guild_id=$1 AND user_id=$2 AND token_hash=$3 AND expires_at>NOW()',
      [input.guildId,input.actorId,digest(input.token)])).rowCount)throw new ChatClearError('SESSION_EXPIRED');
    const roles=await input.readRoles(input.actorId);
    if (!roles||await getStaffAccess(db,input.guildId,input.actorId,roles)!=='admin')throw new ChatClearError('ADMIN_REQUIRED');
    const old=(await db.query<ChatClearSettings>('SELECT * FROM chat_clear_settings WHERE guild_id=$1 AND id=$2 FOR UPDATE',[input.guildId,input.id])).rows[0];
    if((old?.revision??0)!==input.revision||old?.deleted)throw new ChatClearError('STALE_SETTINGS');
    const before=old??await readChatClearSettings(db,input.guildId,input.id);
    if(action==='delete'){
      if(!old)throw new ChatClearError('STALE_SETTINGS');if(input.confirmation!=='DELETE')throw new ChatClearError('CONFIRM_DELETE');
      await db.query('UPDATE chat_clear_settings SET deleted=TRUE,enabled=FALSE,next_run_at=NULL,revision=revision+1,updated_by=$3,updated_at=NOW() WHERE guild_id=$1 AND id=$2',[input.guildId,input.id,input.actorId]);
    }else{
      if(input.enabled){const r=await input.readResources();if(!r.channels.some(c=>c.id===input.channelId&&c.usable))throw new ChatClearError('CHANNEL_UNAVAILABLE');}
      if(input.channelId&&(await db.query('SELECT 1 FROM chat_clear_settings WHERE guild_id=$1 AND channel_id=$2 AND id<>$3 AND NOT deleted',[input.guildId,input.channelId,input.id])).rowCount)throw new ChatClearError('DUPLICATE_CHANNEL');
      if(!old&&((await db.query('SELECT 1 FROM chat_clear_settings WHERE guild_id=$1 AND NOT deleted LIMIT 100',[input.guildId])).rowCount??0)>=100)throw new ChatClearError('SCHEDULE_LIMIT');
      const changed=before.enabled!==input.enabled||before.channel_id!==input.channelId||before.interval_hours!==input.intervalHours;
      if(!changed){await db.query('COMMIT');return;}
      await db.query(`INSERT INTO chat_clear_settings(guild_id,id,enabled,channel_id,interval_hours,next_run_at,revision,updated_by)
        VALUES($1,$2,$3,$4,$5,CASE WHEN $3 THEN NOW()+$5::integer*INTERVAL '1 hour' ELSE NULL END,$6,$7)
        ON CONFLICT(guild_id,id) DO UPDATE SET enabled=$3,channel_id=$4,interval_hours=$5,
        next_run_at=CASE WHEN $3 THEN NOW()+$5::integer*INTERVAL '1 hour' ELSE NULL END,revision=$6,updated_by=$7,updated_at=NOW()`,
        [input.guildId,input.id,input.enabled,input.channelId,input.intervalHours,before.revision+1,input.actorId]);
    }
    await db.query(`UPDATE chat_clear_runs SET status='cancelled',note='Schedule changed, disabled or deleted',finished_at=NOW()
      WHERE guild_id=$1 AND schedule_id=$2 AND status='running'`,[input.guildId,input.id]);
    const after=(await db.query<ChatClearSettings>('SELECT * FROM chat_clear_settings WHERE guild_id=$1 AND id=$2',[input.guildId,input.id])).rows[0];
    await db.query("INSERT INTO audit_events(guild_id,actor_id,event_type,details) VALUES($1,$2,'CHAT_CLEAR_SETTINGS_CHANGED',$3::jsonb)",
      [input.guildId,input.actorId,JSON.stringify({schedule_id:input.id,action,before,after,reason,preserve_pins:true})]);
    await db.query('COMMIT');
  }catch(error){try{await db.query('ROLLBACK');}catch{discard=true;}if(error&&typeof error==='object'&&'code'in error&&error.code==='55P03')throw new ChatClearError('BUSY');throw error;}
  finally{db.release(discard?new Error('Chat clear connection unavailable'):undefined);}
}
