import type {Pool} from 'pg';
export async function initializeConfiguredGuilds(pool:Pick<Pool,'query'>,ids:readonly string[]){
 if(!ids.length||ids.length>10||ids.some(id=>!/^\d{17,20}$/.test(id)))throw Error('INVALID_SERVER_CONFIGURATION');
 for(const id of new Set(ids))await pool.query('INSERT INTO guild_settings(guild_id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
}
export function packetGuildId(packet:{t?:string|null;d:unknown}):string|null{
 if(!packet.d||typeof packet.d!=='object')return null;
 const data=packet.d as Record<string,unknown>,id=['GUILD_CREATE','GUILD_DELETE'].includes(packet.t??'')?data.id:data.guild_id;
 return typeof id==='string'&&/^\d{17,20}$/.test(id)?id:null;
}
export function routeGuildPacket<T extends {accept:(packet:{t?:string|null;d:unknown})=>void}>(runtimes:ReadonlyMap<string,T>,packet:{t?:string|null;d:unknown}){
 const id=packetGuildId(packet);if(id)runtimes.get(id)?.accept(packet);
}
