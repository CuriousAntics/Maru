import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import { test, before, beforeEach, after } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import type { Pool } from 'pg';
import type { Client, REST } from 'discord.js';
import { ChannelType, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { chatClearDependencies, chatClearResources } from '../src/chat-clear-discord.js';
import { readChatClearSettings, saveChatClearSettings } from '../src/chat-clear-settings.js';
import { clearCutoff, processChatClear } from '../src/chat-clear-engine.js';
import type { ChatClearDependencies, ClearMessage } from '../src/chat-clear-engine.js';
import { createDashboardHandler } from '../src/dashboard.js';
import { chatClearProof, digest, randomToken } from '../src/web-security.js';
const db = new PGlite();
const guild = '100000000000000001', actor = '200000000000000001', admin = '300000000000000001', mod = '300000000000000002';
const voice = '400000000000000001', other = '400000000000000002', bot = '500000000000000001';
let scheduleId:string;
let roles: string[] | null, usable: boolean, token: string, failAudit: string | undefined, failProgress: boolean;
let messages: Map<string, ClearMessage>, removed: string[], notices: number[], failDelete: string | undefined, loseNotice: boolean;
let readHook: ((id: string) => void) | undefined, listHook: (() => void) | undefined;
const resources = () => Promise.resolve({ channels: [{ id: voice, name: '<Voice chat>', usable }] });
async function query(sql: string, values?: unknown[]) {
  if (failAudit && sql.includes(failAudit)) throw new Error('audit unavailable');
  if (failProgress && sql.includes('SET cursor_id=$2')) { failProgress = false; throw new Error('progress unavailable'); }
  const r = await db.query(sql, values); return { rows: r.rows, rowCount: r.rows.length || r.affectedRows || 0 };
}
const pool = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
const deps: ChatClearDependencies = {
  botId: () => bot, canClear: async id => id === voice && usable,
  list: async (_c, before) => {
    listHook?.();
    return [...messages.values()].filter(m => BigInt(m.id) < BigInt(before)).sort((a,b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1).slice(0,100).map(m => ({ ...m }));
  },
  read: async (_c, id) => { readHook?.(id); return messages.get(id) ? { ...messages.get(id)! } : null; },
  remove: async (_c, id) => { assert.notEqual(id, failDelete); messages.delete(id); removed.push(id); },
  notify: async (_c, seconds) => { notices.push(seconds); if (loseNotice) throw new Error('lost response'); return '600000000000000001'; },
};
function input(overrides = {}) { return { guildId: guild, actorId: actor, token, id:scheduleId, revision: 0, enabled: true, channelId: voice, intervalHours: 6,
  reason: 'Configure scheduled cleanup', readRoles: async () => roles, readResources: resources, ...overrides }; }
const at = () => Date.now();
const idAt = (ms: number, n = 0) => (BigInt(clearCutoff(ms)) + BigInt(n)).toString();
function add(ms: number, pinned = false, type = 0, n = 0) { const id = idAt(ms, n); messages.set(id, { id, pinned, type }); return id; }
async function scheduleDue(now: number) {
  await saveChatClearSettings(pool, input());
  await query('UPDATE chat_clear_settings SET next_run_at=$2 WHERE guild_id=$1', [guild, new Date(now)]);
  await query("INSERT INTO chat_clear_notices (guild_id,revision,scheduled_at,seconds_before,status,schedule_id) VALUES ($1,1,$2,300,'sent',$3)", [guild, new Date(now),scheduleId]);
}
async function runRow() { return (await query('SELECT * FROM chat_clear_runs ORDER BY run_id DESC LIMIT 1')).rows[0] as Record<string, any>; }
let base: string, handler: ReturnType<typeof createDashboardHandler>;
const server = createServer((req,res) => { void handler(req,res); });
async function request(init: RequestInit = {}) { return fetch(base + '/chat-clear', { ...init, redirect: 'manual', headers: { cookie: `maru_session=${token}`, connection: 'close', ...init.headers } }); }
const form = () => new URLSearchParams({id:scheduleId,action:'save',csrf: chatClearProof(token,0,scheduleId), revision: '0', enabled: 'true', channel: voice, hours: '6', reason: 'Enable timed cleanup' });
before(async () => {
  // Apply the complete migration chain to catch deployment/schema integration errors.
  const names = (await readdir(new URL('../migrations/', import.meta.url))).filter(n => n.endsWith('.sql')).sort();
  for (const name of names) await db.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  scheduleId=randomUUID();failAudit = undefined; failProgress = false; roles = [admin]; usable = true; token = randomToken();
  messages = new Map(); removed = []; notices = []; failDelete = undefined; loseNotice = false; readHook = undefined; listHook = undefined;
  await db.exec('TRUNCATE guild_settings CASCADE');
  await query('INSERT INTO guild_settings(guild_id) VALUES ($1)', [guild]);
  await query("INSERT INTO staff_roles(guild_id,role_id,access_level) VALUES ($1,$2,'admin'),($1,$3,'moderator')", [guild,admin,mod]);
  await query("INSERT INTO dashboard_sessions(token_hash,guild_id,user_id,display_name,expires_at) VALUES ($1,$2,$3,'Tester',NOW()+INTERVAL '1 hour')", [digest(token),guild,actor]);
  handler = createDashboardHandler({ pool,guildId: guild, config: { origin: base, applicationId: bot, clientSecret: 'fake', secure: false },
    isBotReady: () => true, readMemberRoles: async () => roles, readChatClearResources: resources });
});
after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); await db.close(); });
test('defaults Off, six hours; enabling starts a full interval; unchanged save does not postpone', async () => {
  const defaults = await readChatClearSettings(pool,guild,scheduleId); assert.equal(defaults.enabled,false); assert.equal(defaults.interval_hours,6);
  const now = at(); await saveChatClearSettings(pool,input()); const s = await readChatClearSettings(pool,guild,scheduleId);
  assert.ok(new Date(s.next_run_at!).getTime() >= now + 6*3600000 - 1000);
  await saveChatClearSettings(pool,input({ revision: 1 })); assert.deepEqual(await readChatClearSettings(pool,guild,scheduleId),s);
  assert.equal((await query("SELECT * FROM audit_events WHERE event_type='CHAT_CLEAR_SETTINGS_CHANGED'")).rowCount,1);
});
test('current admin or full-access Mod required; revoked/expired session rejected', async () => {
  for (const rs of [null,[],[mod]]) { roles = rs; await assert.rejects(saveChatClearSettings(pool,input()),/ADMIN_REQUIRED/); }
  roles = [mod]; await query('INSERT INTO staff_access_grants(guild_id,user_id,granted_by) VALUES ($1,$2,$2)',[guild,actor]);
  await saveChatClearSettings(pool,input());
  await query('DELETE FROM dashboard_sessions'); await assert.rejects(saveChatClearSettings(pool,input({ revision: 1 })),/SESSION_EXPIRED/);
});
test('invalid interval/channel/reason/stale saves fail and cannot enable without permissions', async () => {
  for (const patch of [{intervalHours:0},{intervalHours:721},{intervalHours:1.5},{channelId:'bad'},{reason:''},{revision:1}])
    await assert.rejects(saveChatClearSettings(pool,input(patch)));
  await assert.rejects(saveChatClearSettings(pool,input({channelId:other})),/CHANNEL_UNAVAILABLE/);
  usable = false; await assert.rejects(saveChatClearSettings(pool,input()),/CHANNEL_UNAVAILABLE/);
});
test('audit failure rolls back settings', async () => {
  failAudit = 'CHAT_CLEAR_SETTINGS_CHANGED'; await assert.rejects(saveChatClearSettings(pool,input()));
  assert.equal((await readChatClearSettings(pool,guild,scheduleId)).enabled,false);
});
test('Off switch works after channel disappears and cancels the active sweep', async () => {
  const now = at(); await scheduleDue(now); await processChatClear(pool,guild,deps,now);
  usable = false; await saveChatClearSettings(pool,input({revision:1,enabled:false}));
  assert.equal((await runRow()).status,'cancelled'); assert.equal((await readChatClearSettings(pool,guild,scheduleId)).next_run_at,null);
  assert.equal(await processChatClear(pool,guild,deps,now+10000),false); assert.deepEqual(removed,[]);
});
test('no deletion before deadline or while Off', async () => {
  const now = at(); add(now-1000); assert.equal(await processChatClear(pool,guild,deps,now),false);
  await saveChatClearSettings(pool,input()); assert.equal(await processChatClear(pool,guild,deps,now),false); assert.deepEqual(removed,[]);
});
test('countdown sends 5m, 1m and 10s once each; deletes only after deadline', async () => {
  const now = at(), due = now + 300000; await saveChatClearSettings(pool,input());
  await query('UPDATE chat_clear_settings SET next_run_at=$2 WHERE guild_id=$1',[guild,new Date(due)]);
  await processChatClear(pool,guild,deps,now); await processChatClear(pool,guild,deps,now+1000);
  await processChatClear(pool,guild,deps,due-60000); await processChatClear(pool,guild,deps,due-50000);
  await processChatClear(pool,guild,deps,due-10000); await processChatClear(pool,guild,deps,due-1000);
  assert.deepEqual(notices,[300,60,10]); assert.equal(await runRow(),undefined);
  await processChatClear(pool,guild,deps,due); assert.equal((await runRow()).status,'running');
});
test('overdue without a warning gets a fresh five minutes after restart', async () => {
  const now = at(); await saveChatClearSettings(pool,input()); await query('UPDATE chat_clear_settings SET next_run_at=$2 WHERE guild_id=$1',[guild,new Date(now-3600000)]);
  await processChatClear(pool,guild,deps,now); assert.deepEqual(notices,[300]); assert.equal(await runRow(),undefined);
  assert.equal(new Date((await readChatClearSettings(pool,guild,scheduleId)).next_run_at!).getTime(),now+300000);
  await processChatClear(pool,guild,deps,now+299999); assert.deepEqual(removed,[]);
});
test('unconfirmed first notice never auto-replays or authorizes deletion; reset is required', async () => {
  const now = at(); await saveChatClearSettings(pool,input()); await query('UPDATE chat_clear_settings SET next_run_at=$2 WHERE guild_id=$1',[guild,new Date(now)]);
  loseNotice = true; await processChatClear(pool,guild,deps,now); loseNotice = false;
  await processChatClear(pool,guild,deps,now+400000); assert.deepEqual(notices,[300]); assert.equal(await runRow(),undefined);
  assert.equal((await query('SELECT status FROM chat_clear_notices')).rows[0]?.status,'unconfirmed');
});
test('run intent is committed before deleting; audit failure creates no run or side effect', async () => {
  const now = at(); await scheduleDue(now); add(now-1000); failAudit = 'CHAT_CLEAR_STARTED';
  await assert.rejects(processChatClear(pool,guild,deps,now)); assert.equal(await runRow(),undefined); assert.deepEqual(removed,[]);
});
test('clears old and recent unpinned messages, preserving pins and concurrent posts', async () => {
  const now = at(); await scheduleDue(now);
  const old = add(now-30*86400000), recent = add(now-1000), pin = add(now-2000,true), newMessage = add(now+1000);
  await processChatClear(pool,guild,deps,now); assert.deepEqual(removed,[]);
  await processChatClear(pool,guild,deps,now+1000); await processChatClear(pool,guild,deps,now+2000);
  assert.deepEqual(new Set(removed),new Set([old,recent])); assert.ok(messages.has(pin)); assert.ok(messages.has(newMessage));
  assert.equal((await runRow()).status,'completed'); assert.equal((await runRow()).preserved,1);
});
test('pinning between page fetch and deletion is respected; unsupported system types preserved', async () => {
  const now = at(); await scheduleDue(now); const pin = add(now-1000), system = add(now-2000,false,21);
  readHook = id => { if (id===pin) messages.get(id)!.pinned = true; };
  await processChatClear(pool,guild,deps,now); await processChatClear(pool,guild,deps,now+1000);
  assert.deepEqual(removed,[]); assert.ok(messages.has(system)); assert.equal((await runRow()).preserved,2);
});
test('pagination survives worker restarts without touching new messages or counting pins twice', async () => {
  const now = at(); await scheduleDue(now); for (let i=0;i<125;i++) add(now-1000-i,i%25===0);
  await processChatClear(pool,guild,deps,now);
  for (let i=1;i<=15;i++) await processChatClear(pool,guild,{...deps},now+i*1000);
  const r = await runRow(); assert.equal(r.status,'completed'); assert.equal(r.removed_or_absent,120); assert.equal(r.preserved,5);
  assert.equal(messages.size,5);
});
test('permission loss pauses; restoring permission resumes same fixed sweep', async () => {
  const now = at(); await scheduleDue(now); const id = add(now-1000); await processChatClear(pool,guild,deps,now);
  usable = false; await processChatClear(pool,guild,deps,now+1000); assert.deepEqual(removed,[]); assert.match((await runRow()).note,/Paused/);
  usable = true; await processChatClear(pool,guild,deps,now+61001); assert.deepEqual(removed,[id]);
});
test('lost deletion response resumes safely, rechecking pins without expanding the cutoff', async () => {
  const now = at(); await scheduleDue(now); const id = add(now-1000), next = add(now+1000);
  await processChatClear(pool,guild,deps,now);
  const lost = { ...deps, remove: async (_c: string, mid: string) => { messages.delete(mid); throw new Error('lost'); } };
  await processChatClear(pool,guild,lost,now+1000); assert.match((await runRow()).note,/Paused/);
  await processChatClear(pool,guild,deps,now+62000); assert.ok(messages.has(next)); assert.ok(!messages.has(id));
  assert.equal((await runRow()).status,'completed');
});
test('failed outcome save retries IDs safely; completed audit failure rolls back completion', async () => {
  const now = at(); await scheduleDue(now); add(now-1000); await processChatClear(pool,guild,deps,now);
  // A JavaScript injected failure (not a PostgreSQL failure) still saves recovery progress in the error path.
  failProgress = true; await processChatClear(pool,guild,deps,now+1000);
  failAudit = 'CHAT_CLEAR_COMPLETED'; await assert.rejects(processChatClear(pool,guild,deps,now+62000));
  assert.equal((await runRow()).status,'running'); failAudit = undefined;
  await processChatClear(pool,guild,deps,now+63000); assert.equal((await runRow()).status,'completed');
});
test('malformed/foreign/future page results fail closed without deleting anything', async () => {
  const now = at(); await scheduleDue(now); await processChatClear(pool,guild,deps,now);
  await processChatClear(pool,guild,{...deps,list:async()=>[{id:idAt(now+1000),pinned:false,type:0}]},now+1000);
  assert.deepEqual(removed,[]); assert.match((await runRow()).note,/Paused/);
});
test('HTTP form enforces CSRF, origin, duplicate fields and current Admin access', async () => {
  let p = form(); p.set('csrf','wrong'); assert.equal((await request({method:'POST',body:p,headers:{origin:base}})).status,403);
  assert.equal((await request({method:'POST',body:form(),headers:{origin:'https://elsewhere.invalid'}})).status,403);
  p = form(); p.append('hours','1'); assert.equal((await request({method:'POST',body:p,headers:{origin:base}})).status,409);
  roles=[mod]; assert.equal((await request({method:'POST',body:form(),headers:{origin:base}})).status,403);
  roles=[admin]; const res=await request({method:'POST',body:form(),headers:{origin:base}}); assert.equal(res.status,303); assert.equal(res.headers.get('location'),`/chat-clear?saved=1#clear-${scheduleId}`);
});
test('dashboard renders schedule, escaped channel name, countdown and run history', async () => {
  const text = await (await request()).text(); assert.match(text,/6 hours/); assert.match(text,/&lt;Voice chat&gt;/); assert.match(text,/Pinned messages are preserved/); assert.match(text,/5 minutes/);
  roles=[mod]; assert.match(await (await request()).text(),/fieldset disabled/);
});
test('Discord adapter validates source channel, reads pins fresh, uses individual DELETE and quiet countdown', async () => {
  const now = at(), id=idAt(now-1000), calls: any[]=[];
  const rest={get:async(route:string)=>{calls.push(route);return route.endsWith('/'+id)?{id,channel_id:voice,pinned:true,type:0}:[{id,channel_id:voice,pinned:false,type:0}];},
    delete:async(route:string)=>{calls.push(route);},post:async(route:string,options:any)=>{calls.push(options.body);return{id:'600000000000000001',channel_id:voice};}} as unknown as REST;
  const d=chatClearDependencies({user:{id:bot}} as unknown as Client,guild,'fake',rest);
  assert.equal((await d.read(voice,id))?.pinned,true); assert.equal((await d.list(voice,idAt(now))).length,1);
  await d.remove(voice,id); await d.notify(voice,60);
  assert.ok(calls.includes(`/channels/${voice}/messages/${id}`)); assert.deepEqual(calls.at(-1).allowed_mentions,{parse:[]}); assert.match(calls.at(-1).content,/1 minute/);
  const bad={...rest,get:async()=>({id,channel_id:other,pinned:false,type:0})} as unknown as REST;
  await assert.rejects(chatClearDependencies({} as Client,guild,'fake',bad).read(voice,id),/INVALID_MESSAGE/);
});
function clearClient() {
  const types = [ChannelType.GuildVoice,ChannelType.GuildText,ChannelType.GuildAnnouncement,ChannelType.GuildForum,
    ChannelType.PublicThread,ChannelType.GuildStageVoice,ChannelType.GuildCategory,ChannelType.GuildMedia];
  const channels = new Map(types.map((type,n) => {
    const id = String(BigInt(voice)+BigInt(n));
    return [id,{id,type,guildId:guild,name:`<${ChannelType[type]}>`,permissionsFor:()=>new PermissionsBitField(usable
      ? [PermissionFlagsBits.ViewChannel,PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ManageMessages] : [])}];
  }));
  channels.set('400000000000000099',{...channels.get(voice)!,id:'400000000000000099',guildId:'100000000000000099'});
  const client = {user:{id:bot},guilds:{fetch:async()=>({roles:{fetch:async()=>undefined},members:{fetchMe:async()=>({id:bot})},
    channels:{fetch:async(id?:string)=>id?channels.get(id)??null:channels}})}} as unknown as Client;
  return {client,channels};
}
test('channel discovery and fresh permission checks allow text, announcement and voice chats only', async () => {
  const {client,channels}=clearClient(),read=chatClearResources(client,guild),d=chatClearDependencies(client,guild,'fake');
  const choices=await read();assert.deepEqual(choices.channels.map(c=>c.id),[voice,other,'400000000000000003']);
  assert.ok(choices.channels[0]!.name.endsWith('(voice chat)'));assert.ok(choices.channels[1]!.name.endsWith('(text)'));assert.ok(choices.channels[2]!.name.endsWith('(announcement)'));
  for(const [id,c] of channels)assert.equal(await d.canClear(id),c.guildId===guild&&[ChannelType.GuildVoice,ChannelType.GuildText,ChannelType.GuildAnnouncement].includes(c.type));
  usable=false;assert.ok((await read()).channels.every(c=>!c.usable));assert.equal(await d.canClear(other),false);
  usable=true;channels.get(other)!.type=ChannelType.GuildForum;assert.equal(await d.canClear(other),false);
});
for(const target of [other,'400000000000000003'])test(`scheduled clearing in ${target===other?'text':'announcement'} channels preserves pins and newer messages`,async()=>{
  const {client}=clearClient(),now=at(),calls:string[]=[];
  const old=add(now-30*86400000),pin=add(now-2000,true),newer=add(now+1000);
  const rest={get:async(route:string,options:any)=>{
    assert.ok(route.startsWith(`/channels/${target}/messages`));
    if(route===`/channels/${target}/messages`)return [...messages.values()].filter(m=>BigInt(m.id)<BigInt(options.query.get('before'))).map(m=>({...m,channel_id:target}));
    const m=messages.get(route.split('/').at(-1)!);if(!m)throw {code:10008};return {...m,channel_id:target};
  },delete:async(route:string)=>{calls.push(route);messages.delete(route.split('/').at(-1)!);},post:async()=>{throw Error('Unexpected countdown retry');}} as unknown as REST;
  const d=chatClearDependencies(client,guild,'fake',rest);
  await saveChatClearSettings(pool,input({channelId:target,readResources:chatClearResources(client,guild)}));
  await query('UPDATE chat_clear_settings SET next_run_at=$2 WHERE guild_id=$1',[guild,new Date(now)]);
  await query("INSERT INTO chat_clear_notices(guild_id,revision,scheduled_at,seconds_before,status,schedule_id) VALUES($1,1,$2,300,'sent',$3)",[guild,new Date(now),scheduleId]);
  await processChatClear(pool,guild,d,now);await processChatClear(pool,guild,d,now+1000);await processChatClear(pool,guild,d,now+2000);
  assert.deepEqual(calls,[`/channels/${target}/messages/${old}`]);assert.ok(messages.has(pin));assert.ok(messages.has(newer));assert.equal((await runRow()).status,'completed');
});
test('switching a voice schedule to text cancels its active sweep and starts a fresh interval',async()=>{
  const now=at();await scheduleDue(now);await processChatClear(pool,guild,deps,now);const old=await readChatClearSettings(pool,guild,scheduleId);
  const {client}=clearClient();await saveChatClearSettings(pool,input({revision:1,channelId:other,readResources:chatClearResources(client,guild)}));
  const s=await readChatClearSettings(pool,guild,scheduleId);assert.equal(s.channel_id,other);assert.equal(s.revision,old.revision+1);assert.equal((await runRow()).status,'cancelled');assert.ok(new Date(s.next_run_at!).getTime()>=now+6*3600000-1000);assert.deepEqual(removed,[]);
});
test('website accepts supported text channels and keeps selection while showing the expanded scope',async()=>{
  const {client}=clearClient();handler=createDashboardHandler({pool,guildId:guild,config:{origin:base,applicationId:bot,clientSecret:'fake',secure:false},isBotReady:()=>true,readMemberRoles:async()=>roles,readChatClearResources:chatClearResources(client,guild)});
  const p=form();p.set('channel',other);assert.equal((await request({method:'POST',body:p,headers:{origin:base}})).status,303);
  const html=await(await request()).text();assert.match(html,new RegExp(`value="${other}" selected`));assert.match(html,/&lt;GuildText&gt;/);assert.match(html,/&lt;GuildNews&gt;/);assert.match(html,/Only its selected channel is cleared/);assert.doesNotMatch(html,/&lt;GuildForum&gt;/);
  const invalid=form();invalid.set('revision','1');invalid.set('csrf',chatClearProof(token,1,scheduleId));invalid.set('channel','400000000000000004');assert.equal((await request({method:'POST',body:invalid,headers:{origin:base}})).status,409);assert.equal((await readChatClearSettings(pool,guild,scheduleId)).channel_id,other);
});
const schedule=async(id:string)=>readChatClearSettings(pool,guild,id);
async function twoSchedules(){
  const second=randomUUID(),{client}=clearClient(),readResources=chatClearResources(client,guild);
  await saveChatClearSettings(pool,input({readResources}));
  await saveChatClearSettings(pool,input({id:second,channelId:other,intervalHours:24,readResources}));
  return {second,readResources};
}
async function setDue(id:string,due:number,warning=true){
  await query('UPDATE chat_clear_settings SET next_run_at=$3 WHERE guild_id=$1 AND id=$2',[guild,id,new Date(due)]);
  if(warning)await query("INSERT INTO chat_clear_notices(guild_id,schedule_id,revision,scheduled_at,seconds_before,status) VALUES($1,$2,1,$3,300,'sent')",[guild,id,new Date(due)]);
}
test('multiple channels retain independent intervals, deadlines and revisions',async()=>{
 const {second,readResources}=await twoSchedules(),a=await schedule(scheduleId),b=await schedule(second);
 assert.equal(a.interval_hours,6);assert.equal(b.interval_hours,24);assert.ok(new Date(b.next_run_at!).getTime()>new Date(a.next_run_at!).getTime()+17*3600000);
 await saveChatClearSettings(pool,input({revision:1,intervalHours:12,readResources}));assert.deepEqual(await schedule(second),b);
 const updated=await schedule(scheduleId);assert.equal(updated.revision,2);assert.equal(updated.interval_hours,12);
 await saveChatClearSettings(pool,input({revision:2,intervalHours:12,readResources}));assert.deepEqual(await schedule(scheduleId),updated);
});
test('duplicate channel schedules are rejected without altering either timer',async()=>{
 const {second,readResources}=await twoSchedules(),before=await schedule(second);
 await assert.rejects(saveChatClearSettings(pool,input({id:randomUUID(),channelId:other,readResources})),/DUPLICATE_CHANNEL/);
 await assert.rejects(saveChatClearSettings(pool,input({revision:1,channelId:other,readResources})),/DUPLICATE_CHANNEL/);
 assert.deepEqual(await schedule(second),before);assert.equal((await schedule(scheduleId)).channel_id,voice);
});
test('countdowns with identical revisions and deadlines belong to the correct schedule',async()=>{
 const {second}=await twoSchedules(),now=at(),due=now+300000,calls:string[]=[];
 await setDue(scheduleId,due,false);await setDue(second,due,false);
 const d={...deps,canClear:async()=>true,notify:async(channel:string)=>{calls.push(channel);return '600000000000000001';}};
 await processChatClear(pool,guild,d,now);await processChatClear(pool,guild,d,now);
 assert.deepEqual(new Set(calls),new Set([voice,other]));assert.equal((await query('SELECT * FROM chat_clear_notices')).rows.length,2);
 assert.equal((await schedule(scheduleId)).revision,1);assert.equal((await schedule(second)).revision,1);
});
test('simultaneously due channels finish their own sweeps and advance only their own clocks',async()=>{
 const {second}=await twoSchedules(),now=at(),old=idAt(now-1000),pin=idAt(now-2000),fresh=idAt(now+1000);
 const perChannel=new Map([voice,other].map(channel=>[channel,new Map([[old,{id:old,pinned:false,type:0}],[pin,{id:pin,pinned:true,type:0}],[fresh,{id:fresh,pinned:false,type:0}]])]));
 await setDue(scheduleId,now);await setDue(second,now);
 const removals:string[]=[],d={...deps,canClear:async()=>true,list:async(channel:string,before:string)=>[...perChannel.get(channel)!.values()].filter(m=>BigInt(m.id)<BigInt(before)),read:async(channel:string,id:string)=>perChannel.get(channel)!.get(id)??null,remove:async(channel:string,id:string)=>{removals.push(channel);perChannel.get(channel)!.delete(id);}};
 for(let n=0;n<8;n++)await processChatClear(pool,guild,d,now+n*1000);
 assert.deepEqual(new Set(removals),new Set([voice,other]));assert.equal((await query("SELECT * FROM chat_clear_runs WHERE status='completed'")).rows.length,2);
 assert.equal(new Date((await schedule(scheduleId)).next_run_at!).getTime(),now+6*3600000);assert.equal(new Date((await schedule(second)).next_run_at!).getTime(),now+24*3600000);
 assert.ok([...perChannel.values()].every(m=>m.has(pin)&&m.has(fresh)&&!m.has(old)));
});
test('a failing channel does not block a healthy channel from clearing',async()=>{
 const {second}=await twoSchedules(),now=at();await setDue(scheduleId,now);await setDue(second,now);
 const d={...deps,canClear:async(channel:string)=>channel===other,list:async()=>[]};
 for(let n=0;n<8;n++)await processChatClear(pool,guild,d,now+n*1000);
 const rows=(await query('SELECT * FROM chat_clear_runs')).rows as any[];
 assert.equal(rows.find(r=>r.schedule_id===second)?.status,'completed');assert.match(rows.find(r=>r.schedule_id===scheduleId)?.note,/Paused/);
});
test('turning one schedule Off cancels only its running sweep',async()=>{
 const {second,readResources}=await twoSchedules(),now=at();await setDue(scheduleId,now);await setDue(second,now);
 const d={...deps,canClear:async()=>true};await processChatClear(pool,guild,d,now);await processChatClear(pool,guild,d,now);
 const before=await schedule(second);await saveChatClearSettings(pool,input({revision:1,enabled:false,readResources}));
 const runs=(await query('SELECT * FROM chat_clear_runs')).rows as any[];
 assert.equal(runs.find(r=>r.schedule_id===scheduleId)?.status,'cancelled');assert.equal(runs.find(r=>r.schedule_id===second)?.status,'running');assert.deepEqual(await schedule(second),before);
});
test('deleting one schedule preserves its messages/history and permits a replacement for that channel',async()=>{
 const {second,readResources}=await twoSchedules(),now=at();await setDue(scheduleId,now);await processChatClear(pool,guild,{...deps,canClear:async()=>true},now);
 const otherBefore=await schedule(second);await assert.rejects(saveChatClearSettings(pool,input({revision:1,action:'delete',readResources})),/CONFIRM_DELETE/);
 await saveChatClearSettings(pool,input({revision:1,action:'delete',confirmation:'DELETE',readResources}));
 assert.equal((await query('SELECT deleted FROM chat_clear_settings WHERE id=$1',[scheduleId])).rows[0]!.deleted,true);assert.equal((await runRow()).status,'cancelled');assert.deepEqual(await schedule(second),otherBefore);assert.deepEqual(removed,[]);
 await saveChatClearSettings(pool,input({id:randomUUID(),readResources}));assert.equal((await query('SELECT * FROM chat_clear_settings WHERE NOT deleted')).rows.length,2);
});
test('a form proof cannot be reused for another schedule',async()=>{
 const {second}=await twoSchedules(),p=form();p.set('id',second);p.set('revision','1');p.set('csrf',chatClearProof(token,1,scheduleId));
 assert.equal((await request({method:'POST',body:p,headers:{origin:base}})).status,403);assert.equal((await schedule(second)).revision,1);
});
test('website lists independent schedules, retains invalid edits and filters history by schedule',async()=>{
 const {second}=await twoSchedules(),{client}=clearClient();handler=createDashboardHandler({pool,guildId:guild,config:{origin:base,applicationId:bot,clientSecret:'fake',secure:false},isBotReady:()=>true,readMemberRoles:async()=>roles,readChatClearResources:chatClearResources(client,guild)});let html=await(await request()).text();assert.match(html,/Every 6 hours/);assert.match(html,/Every 24 hours/);assert.match(html,/View this schedule’s sweep history/);
 const p=form();p.set('revision','1');p.set('csrf',chatClearProof(token,1,scheduleId));p.set('hours','13');p.set('channel',other);
 const response=await request({method:'POST',body:p,headers:{origin:base}});assert.equal(response.status,409);html=await response.text();assert.match(html,/already has a schedule/);assert.match(html,/value="13"/);assert.equal((await schedule(scheduleId)).interval_hours,6);
 const now=at();await setDue(scheduleId,now);await setDue(second,now);await processChatClear(pool,guild,{...deps,canClear:async()=>true},now);await processChatClear(pool,guild,{...deps,canClear:async()=>true},now);
 html=await(await fetch(base+`/chat-clear?history=${second}`,{headers:{cookie:`maru_session=${token}`,connection:'close'}})).text();const table=html.slice(html.indexOf('<tbody>'),html.indexOf('</tbody>'));assert.match(table,/&lt;GuildText&gt;/);assert.doesNotMatch(table,/&lt;GuildVoice&gt;/);
});
test('migration preserves the legacy deadline, active cursor and countdown outcome',async()=>{
 const legacy=new PGlite();try{
  const names=(await readdir(new URL('../migrations/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort();
  for(const name of names.filter(n=>n<'031_'))await legacy.exec(await readFile(new URL('../migrations/'+name,import.meta.url),'utf8'));
  await legacy.query('INSERT INTO guild_settings(guild_id) VALUES($1)',[guild]);
  const deadline='2027-01-01T00:00:00.000Z';await legacy.query("INSERT INTO chat_clear_settings(guild_id,enabled,channel_id,interval_hours,next_run_at,revision,updated_by) VALUES($1,TRUE,$2,12,$3,9,$4)",[guild,voice,deadline,actor]);
  await legacy.query("INSERT INTO chat_clear_runs(guild_id,channel_id,revision,cutoff_id,cursor_id,removed_or_absent,preserved) VALUES($1,$2,9,'600000000000000099','600000000000000050',7,2)",[guild,voice]);
  await legacy.query("INSERT INTO chat_clear_notices(guild_id,revision,scheduled_at,seconds_before,status,message_id) VALUES($1,9,$2,300,'sent','600000000000000001')",[guild,deadline]);
  await legacy.exec(await readFile(new URL('../migrations/031_chat_clear_schedules.sql',import.meta.url),'utf8'));
  const s=(await legacy.query('SELECT * FROM chat_clear_settings')).rows[0] as any,r=(await legacy.query('SELECT * FROM chat_clear_runs')).rows[0] as any,n=(await legacy.query('SELECT * FROM chat_clear_notices')).rows[0] as any;
  assert.equal(s.enabled,true);assert.equal(s.interval_hours,12);assert.equal(s.revision,9);assert.equal(new Date(s.next_run_at).toISOString(),deadline);assert.equal(r.cursor_id,'600000000000000050');assert.equal(r.removed_or_absent,7);assert.equal(r.preserved,2);assert.equal(r.status,'running');assert.equal(n.status,'sent');assert.equal(r.schedule_id,s.id);assert.equal(n.schedule_id,s.id);
 }finally{await legacy.close();}
});
