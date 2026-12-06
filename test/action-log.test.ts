import assert from 'node:assert/strict';
import {test,before,beforeEach,after} from 'node:test';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {Pool} from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {ChannelType,PermissionFlagsBits} from 'discord.js';
import {actionTypes,createActionCapture} from '../src/action-log-events.js';
import type {ActionCapture,ActionEvent} from '../src/action-log-events.js';
import {actionLogMessage,readActionSettings,saveActionSettings,enqueueActionLog,deliverActionLog,startActionLogWorker} from '../src/action-log.js';
import type {ActionJob,ActionLogDependencies,ActionMessage,ActionResources} from '../src/action-log.js';
import {actionLogDependencies} from '../src/action-log-discord.js';
import {createDashboardHandler} from '../src/dashboard.js';
import {digest,formProof,randomToken} from '../src/web-security.js';

const guild='100000000000000001',other='100000000000000009',actor='200000000000000001',user='200000000000000002',admin='300000000000000001',mod='300000000000000002',role='300000000000000003',channel='400000000000000001',source='400000000000000002',thread='400000000000000003',bot='500000000000000001',message='600000000000000001';
const captureOptions:ActionCapture={events:[...actionTypes],include_bots:false,excluded_channel_ids:[],logChannel:channel,botId:bot};
let seq=0;const packet=(t:string,d:any)=>({t,s:++seq,d:{guild_id:guild,...d}});
const create=(patch={})=>packet('MESSAGE_CREATE',{id:message,channel_id:source,author:{id:user,username:'artist',global_name:'Artist'},content:'Original text',attachments:[],...patch});
const edit=(patch={})=>packet('MESSAGE_UPDATE',{id:message,channel_id:source,content:'Updated text',edited_timestamp:new Date().toISOString(),...patch});
const remove=(patch={})=>packet('MESSAGE_DELETE',{id:message,channel_id:source,...patch});
const member=(patch={})=>({user:{id:user,username:'artist'},roles:[role],nick:null,joined_at:'2026-12-01T12:00:00Z',...patch});
const event=(patch:Partial<ActionEvent>={}):ActionEvent=>({key:digest(randomUUID()),type:'message_delete',userId:user,name:'Artist · @artist',channelId:source,parentId:null,messageId:message,at:Date.now(),before:'Deleted text',bot:false,...patch});

test('capture preserves available edit before/after text and latest text for deletion',()=>{
 const c=createActionCapture(guild);assert.deepEqual(c.accept(create(),captureOptions),[]);
 const changed=c.accept(edit(),captureOptions);assert.equal(changed.length,1);assert.equal(changed[0]?.before,'Original text');assert.equal(changed[0]?.after,'Updated text');assert.equal(changed[0]?.userId,user);
 const deleted=c.accept(remove(),captureOptions);assert.equal(deleted[0]?.before,'Updated text');assert.equal(c.sizes().messages,0);
});
test('uncached deletes and uncached edits explicitly lack earlier text',()=>{
 const c=createActionCapture(guild);assert.equal(c.accept(remove(),captureOptions)[0]?.before,null);
 const e=c.accept(edit(),captureOptions)[0]!;assert.equal(e.before,null);assert.equal(e.after,'Updated text');
});
test('bulk deletion includes cached and uncached IDs with stable per-message keys',()=>{
 const c=createActionCapture(guild);c.accept(create(),captureOptions);const ids=[message,'600000000000000002'];
 const events=c.accept(packet('MESSAGE_DELETE_BULK',{channel_id:source,ids}),captureOptions);assert.equal(events.length,2);assert.equal(events[0]?.before,'Original text');assert.equal(events[1]?.before,null);
 assert.equal(events[0]?.key,c.accept(remove(),captureOptions)[0]?.key);
});
test('unchanged text and embed-only updates are not treated as edits',()=>{
 const c=createActionCapture(guild);assert.deepEqual(c.accept(packet('MESSAGE_UPDATE',{id:message,channel_id:source,embeds:[]}),captureOptions),[]);
 c.accept(create(),captureOptions);assert.deepEqual(c.accept(edit({content:'Original text'}),captureOptions),[]);
 const fresh=createActionCapture(guild);assert.deepEqual(fresh.accept(packet('MESSAGE_UPDATE',{id:message,channel_id:source,content:'Link preview',edited_timestamp:null}),captureOptions),[]);
});
test('attachment changes log an edit without losing the unchanged caption',()=>{
 const c=createActionCapture(guild);c.accept(create({attachments:[{id:'800000000000000001',filename:'drawing.png'}]}),captureOptions);
 const events=c.accept(packet('MESSAGE_UPDATE',{id:message,channel_id:source,attachments:[],edited_timestamp:new Date().toISOString()}),captureOptions);
 assert.equal(events.length,1);assert.equal(events[0]?.before,'Original text');assert.equal(events[0]?.after,'Original text');assert.deepEqual(events[0]?.beforeAttachments,['drawing.png']);assert.deepEqual(events[0]?.attachments,[]);
});
test('thread parent exclusions and the destination channel suppress logs and snapshots',()=>{
 const c=createActionCapture(guild,id=>id===thread?source:null),options={...captureOptions,excluded_channel_ids:[source]};
 c.accept(create({channel_id:thread}),options);assert.deepEqual(c.accept(remove({channel_id:thread}),options),[]);assert.equal(c.sizes().messages,0);
 c.accept(create({channel_id:channel}),captureOptions);assert.deepEqual(c.accept(remove({channel_id:channel}),captureOptions),[]);assert.equal(c.sizes().messages,0);
});
test('known bots respect exclusions and Maru never logs its known own message content',()=>{
 const c=createActionCapture(guild);c.accept(create({author:{id:bot,username:'Maru',bot:true}}),captureOptions);assert.deepEqual(c.accept(remove(),captureOptions),[]);
 c.accept(create({author:{id:actor,username:'Other bot',bot:true}}),captureOptions);assert.deepEqual(c.accept(remove(),captureOptions),[]);
 const enabled={...captureOptions,include_bots:true};c.accept(create({author:{id:actor,username:'Other bot',bot:true}}),enabled);assert.equal(c.accept(remove(),enabled).length,1);
});
test('member joins/leaves log identity while initial lists establish a baseline only',()=>{
 const c=createActionCapture(guild);assert.deepEqual(c.accept(packet('GUILD_CREATE',{id:guild,members:[member()]}),captureOptions),[]);
 const leave=c.accept(packet('GUILD_MEMBER_REMOVE',{user:{id:user,username:'artist'}}),captureOptions);assert.equal(leave[0]?.type,'member_leave');
 const join=c.accept(packet('GUILD_MEMBER_ADD',member({joined_at:'2026-12-06T12:00:00Z'})),captureOptions);assert.equal(join[0]?.type,'member_join');
 const again=c.accept(packet('GUILD_MEMBER_ADD',member({joined_at:'2026-12-06T12:00:00Z'})),captureOptions);assert.equal(join[0]?.key,again[0]?.key);
});
test('member role and nickname diffs are separate events without attributing an executor',()=>{
 const c=createActionCapture(guild);c.accept(packet('GUILD_MEMBERS_CHUNK',{members:[member()]}),captureOptions);
 const events=c.accept(packet('GUILD_MEMBER_UPDATE',member({nick:'New name',roles:[admin]})),captureOptions);
 assert.deepEqual(events.map(e=>e.type),['nickname_change','role_change']);assert.equal(events[0]?.before,null);assert.equal(events[0]?.after,'New name');assert.deepEqual(events[1]?.added,[admin]);assert.deepEqual(events[1]?.removed,[role]);
 assert.deepEqual(c.accept(packet('GUILD_MEMBER_UPDATE',member({nick:'New name',roles:[admin]})),captureOptions),[]);
});
test('unseen members and non-role profile changes do not invent prior values',()=>{
 const c=createActionCapture(guild);assert.deepEqual(c.accept(packet('GUILD_MEMBER_UPDATE',member({nick:'Existing nickname'})),captureOptions),[]);
 assert.deepEqual(c.accept(packet('GUILD_MEMBER_UPDATE',{user:{id:user,username:'newusername'},roles:[role],communication_disabled_until:new Date().toISOString()}),captureOptions),[]);
});
test('late baseline chunks do not overwrite a newer observed member update',()=>{
 const c=createActionCapture(guild);c.accept(packet('GUILD_MEMBER_UPDATE',member({nick:'New'})),captureOptions);c.accept(packet('GUILD_MEMBERS_CHUNK',{members:[member({nick:'Old'})]}),captureOptions);
 const e=c.accept(packet('GUILD_MEMBER_UPDATE',member({nick:'Newest'})),captureOptions);assert.equal(e[0]?.before,'New');
});
test('message snapshot expiration and reset report missing text rather than stale history',()=>{
 const c=createActionCapture(guild),now=Date.now();c.accept(create(),captureOptions,now);c.prune(now+7200001);assert.equal(c.sizes().messages,0);
 assert.equal(c.accept(edit(),captureOptions,now+7200002)[0]?.before,null);c.reset();assert.deepEqual(c.sizes(),{members:0,messages:0});
});
test('snapshot memory is bounded and message bodies are not kept for member-only logging',()=>{
 const c=createActionCapture(guild);for(let n=0;n<10002;n++)c.accept(create({id:String(600000000000000000n+BigInt(n))}),captureOptions);assert.equal(c.sizes().messages,10000);
 const membersOnly=createActionCapture(guild);membersOnly.accept(create(),{...captureOptions,events:['member_join']});assert.equal(membersOnly.sizes().messages,0);
});
test('malformed and cross-guild gateway data is ignored',()=>{
 const c=createActionCapture(guild);for(const p of [null,{},packet('MESSAGE_DELETE',{id:'bad',channel_id:source}),packet('GUILD_MEMBER_UPDATE',member({roles:['bad']})),packet('MESSAGE_CREATE',{guild_id:other,id:message,channel_id:source,content:'Secret'})])assert.deepEqual(c.accept(p,captureOptions),[]);
 assert.equal(c.sizes().messages,0);
});

const db=new PGlite();let token:string,staffRoles:string[]|null,resources:ActionResources,sendError:unknown,resourceError:unknown,posts:{job:ActionJob;message:ActionMessage}[],failSql:string|null;
async function query(sql:string,params?:unknown[]){if(failSql&&sql.includes(failSql))throw new Error('Simulated database failure');const r=await db.query(sql,params);return {rows:r.rows,rowCount:r.rows.length||r.affectedRows||0};}
const pool={query,connect:async()=>({query,release(){}})} as unknown as Pool;
const deps:ActionLogDependencies={botId:()=>bot,parent:()=>null,warmMembers:async()=>{},resources:async()=>{if(resourceError)throw resourceError;return resources;},send:async(job,message)=>{posts.push({job,message});if(sendError)throw sendError;return '700000000000000001';}};
const input=(patch={})=>({guildId:guild,actorId:actor,token,readRoles:async()=>staffRoles,revision:0,enabled:true,events:[...actionTypes],includeBots:false,excluded:[] as string[],resources:deps.resources,...patch});
const jobs=async()=>(await query('SELECT * FROM action_log_jobs WHERE guild_id=$1 ORDER BY created_at,id',[guild])).rows as ActionJob[];
async function queued(e=event()){await saveActionSettings(pool,input());await enqueueActionLog(pool,guild,e,1,channel);}
let handler:ReturnType<typeof createDashboardHandler>,base:string;
const server=createServer((req,res)=>void handler(req,res));
const request=(path='/action-log',init:RequestInit={})=>fetch(base+path,{...init,redirect:'manual',headers:{cookie:`maru_session=${token}`,connection:'close',...init.headers}});
const params=(patch:Record<string,string>={})=>{const p=new URLSearchParams({csrf:formProof(token,'action-log:0'),revision:'0',enabled:'true',...patch});for(const type of actionTypes)p.append('event',type);return p;};
const post=(p=params(),origin=base)=>request('/action-log',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:p});
before(async()=>{for(const name of(await readdir(new URL('../migrations/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../migrations/'+name,import.meta.url),'utf8'));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;});
beforeEach(async()=>{
 token=randomToken();staffRoles=[admin];posts=[];sendError=undefined;resourceError=undefined;failSql=null;
 resources={memberEventsReady:true,channels:[{id:channel,name:'staff-logs',usable:true},{id:source,name:'general',usable:true}]};
 await db.exec('TRUNCATE guild_settings CASCADE');await query('INSERT INTO guild_settings(guild_id,settings) VALUES($1,$2::jsonb),($3,$2::jsonb)',[guild,JSON.stringify({moderation_log_channel_id:channel,other_setting:true}),other]);
 await query("INSERT INTO staff_roles(guild_id,role_id,access_level) VALUES($1,$2,'admin'),($1,$3,'moderator')",[guild,admin,mod]);
 await query("INSERT INTO dashboard_sessions(token_hash,guild_id,user_id,display_name,expires_at) VALUES($1,$2,$3,'Tester',NOW()+INTERVAL '1 hour')",[digest(token),guild,actor]);
 handler=createDashboardHandler({pool,guildId:guild,config:{origin:base,applicationId:bot,clientSecret:'fake',secure:false},isBotReady:()=>true,readMemberRoles:async()=>staffRoles,readActionLogResources:deps.resources});
});
after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await db.close();});

test('settings default Off with all six types, persist filters, and do not alter moderation settings',async()=>{
 assert.equal((await readActionSettings(pool,guild)).enabled,false);await saveActionSettings(pool,input({excluded:[source],includeBots:true}));const s=await readActionSettings(pool,guild);assert.equal(s.revision,1);assert.equal(s.include_bots,true);assert.deepEqual(s.excluded_channel_ids,[source]);
 assert.equal((await query('SELECT settings FROM guild_settings WHERE guild_id=$1',[guild])).rows[0]?.settings.other_setting,true);
});
test('settings enforce current full access, grants and unexpired scoped sessions',async()=>{
 staffRoles=[mod];await assert.rejects(saveActionSettings(pool,input()),/STAFF_REQUIRED/);await query('INSERT INTO staff_access_grants(guild_id,user_id,granted_by) VALUES($1,$2,$3)',[guild,actor,actor]);await saveActionSettings(pool,input());
 await query("UPDATE dashboard_sessions SET expires_at=NOW()-INTERVAL '1 second'");await assert.rejects(saveActionSettings(pool,input({revision:1,enabled:false})),/SESSION_EXPIRED/);
});
test('enabled logging needs a log destination and requested member events for member types',async()=>{
 resources.memberEventsReady=false;await assert.rejects(saveActionSettings(pool,input()),/MEMBERS_DISABLED/);
 await saveActionSettings(pool,input({events:['message_edit','message_delete']}));
 await query("UPDATE guild_settings SET settings='{}'::jsonb WHERE guild_id=$1",[guild]);await assert.rejects(saveActionSettings(pool,input({revision:1})),/CHANNEL/);
});
test('invalid settings, stale revisions and audit failures leave saved settings unchanged',async()=>{
 await assert.rejects(saveActionSettings(pool,input({events:[]})),/INPUT/);await assert.rejects(saveActionSettings(pool,input({excluded:['bad']})),/INPUT/);
 failSql='INSERT INTO audit_events';await assert.rejects(saveActionSettings(pool,input()),/Simulated/);failSql=null;assert.equal((await readActionSettings(pool,guild)).revision,0);
 await saveActionSettings(pool,input());await assert.rejects(saveActionSettings(pool,input({enabled:false})),/STALE/);
});
test('no-op saves preserve revisions and pending events while changes cancel/redact them',async()=>{
 await queued();await saveActionSettings(pool,input({revision:1}));assert.equal((await readActionSettings(pool,guild)).revision,1);assert.equal((await jobs())[0]?.status,'pending');
 await saveActionSettings(pool,input({revision:1,enabled:false}));assert.equal((await jobs())[0]?.status,'cancelled');assert.deepEqual((await jobs())[0]?.payload,{});
});
test('event queue deduplicates and does not enqueue while Off or to another destination',async()=>{
 const e=event();await enqueueActionLog(pool,guild,e,0,channel);assert.equal((await jobs()).length,0);
 await saveActionSettings(pool,input());await enqueueActionLog(pool,guild,e,1,channel);await enqueueActionLog(pool,guild,e,1,channel);assert.equal((await jobs()).length,1);
 await enqueueActionLog(pool,guild,event(),1,source);assert.equal((await jobs()).length,1);
});
test('filtered events, bot events, log-channel events and excluded threads are rejected at enqueue',async()=>{
 await saveActionSettings(pool,input({events:['message_delete'],excluded:[source]}));
 for(const e of [event(),event({type:'member_join'}),event({channelId:thread,parentId:source}),event({channelId:channel}),event({bot:true,channelId:thread})])await enqueueActionLog(pool,guild,e,1,channel);
 assert.equal((await jobs()).length,0);
});
test('cross-guild enqueue and delivery cannot claim another guild event',async()=>{
 await queued();await deliverActionLog(pool,other,deps);assert.equal(posts.length,0);assert.equal((await jobs())[0]?.status,'pending');
 await assert.rejects(saveActionSettings(pool,input({guildId:other,revision:1})),/SESSION_EXPIRED/);
});
test('confirmed sends happen once and source text is redacted immediately afterward',async()=>{
 await queued();await deliverActionLog(pool,guild,deps);await deliverActionLog(pool,guild,deps);assert.equal(posts.length,1);assert.equal((await jobs())[0]?.status,'sent');assert.deepEqual((await jobs())[0]?.payload,{});
 assert.equal((await query("SELECT 1 FROM audit_events WHERE details::text LIKE '%Deleted text%'")).rowCount,0);
});
test('destination changes cancel old logs without forwarding their text',async()=>{
 await queued();await query("UPDATE guild_settings SET settings=jsonb_build_object('moderation_log_channel_id',$2::text) WHERE guild_id=$1",[guild,source]);await deliverActionLog(pool,guild,deps);assert.equal(posts.length,0);assert.equal((await jobs())[0]?.status,'cancelled');assert.deepEqual((await jobs())[0]?.payload,{});
});
test('temporarily unavailable permission data defers safely before dispatch',async()=>{
 await queued();resourceError=new Error('offline');await deliverActionLog(pool,guild,deps);assert.equal(posts.length,0);assert.equal((await jobs())[0]?.status,'pending');
 resourceError=undefined;await query("UPDATE action_log_jobs SET available_at=NOW()-INTERVAL '1 second'");await deliverActionLog(pool,guild,deps);assert.equal(posts.length,1);
});
test('hard destination rejection fails without a send and clears text',async()=>{
 await queued();resources.channels[0]!.usable=false;await deliverActionLog(pool,guild,deps);assert.equal(posts.length,0);assert.equal((await jobs())[0]?.status,'failed');assert.deepEqual((await jobs())[0]?.payload,{});
});
test('settings changed during preflight cancel a claimed event',async()=>{
 await queued();const racing={...deps,resources:async()=>{await saveActionSettings(pool,input({revision:1,enabled:false}));return resources;}};
 await deliverActionLog(pool,guild,racing);assert.equal(posts.length,0);assert.equal((await jobs())[0]?.status,'cancelled');
});
test('uncertain sends are never automatically retried',async()=>{
 await queued();sendError=new Error('response lost');await deliverActionLog(pool,guild,deps);await deliverActionLog(pool,guild,deps);assert.equal(posts.length,1);assert.equal((await jobs())[0]?.status,'unknown');assert.deepEqual((await jobs())[0]?.payload,{});
});
test('explicit Discord permission rejection is failed without an automatic retry',async()=>{
 await queued();sendError={code:50013};await deliverActionLog(pool,guild,deps);await deliverActionLog(pool,guild,deps);assert.equal(posts.length,1);assert.equal((await jobs())[0]?.status,'failed');assert.deepEqual((await jobs())[0]?.payload,{});
});
test('failed durable inserts can be retried without losing an event or creating duplicate jobs',async()=>{
 await saveActionSettings(pool,input());const e=event();failSql='INSERT INTO action_log_jobs';await assert.rejects(enqueueActionLog(pool,guild,e,1,channel),/Simulated/);failSql=null;assert.equal((await jobs()).length,0);
 await enqueueActionLog(pool,guild,e,1,channel);await enqueueActionLog(pool,guild,e,1,channel);assert.equal((await jobs()).length,1);
});
test('queue bounds defer new inserts but allow already-recorded event deduplication',async()=>{
 await queued();await query(`INSERT INTO action_log_jobs(guild_id,id,event_key,event_type,payload,revision,channel_id)
 SELECT $1,md5(n::text)::uuid,'filler-'||n,'message_delete','{}'::jsonb,1,$2 FROM generate_series(1,1999) n`,[guild,channel]);
 assert.equal(await enqueueActionLog(pool,guild,event(),1,channel),false);
 const existing=(await jobs())[0]!;assert.equal(await enqueueActionLog(pool,guild,existing.payload,1,channel),true);
});
test('outcome-write failure retains a durable claim and eventually redacts without resending',async()=>{
 await queued();failSql='UPDATE action_log_jobs SET status=$3';await assert.rejects(deliverActionLog(pool,guild,deps),/Simulated/);failSql=null;
 assert.equal(posts.length,1);assert.equal((await jobs())[0]?.status,'sending');await query("UPDATE action_log_jobs SET started_at=NOW()-INTERVAL '3 minutes'");await deliverActionLog(pool,guild,deps);assert.equal(posts.length,1);assert.equal((await jobs())[0]?.status,'unknown');assert.deepEqual((await jobs())[0]?.payload,{});
});
test('events beyond the pending age limit are cancelled with body redaction',async()=>{
 await queued();await query("UPDATE action_log_jobs SET created_at=NOW()-INTERVAL '25 hours'");await deliverActionLog(pool,guild,deps);assert.equal(posts.length,0);assert.equal((await jobs())[0]?.status,'cancelled');assert.deepEqual((await jobs())[0]?.payload,{});
});
test('edit embeds fit Discord limits and attach complete long before/after text without pings',()=>{
 const p=event({type:'message_edit',before:'@everyone <@&'+role+'> '+('*'.repeat(4000)),after:'a'.repeat(4000)}),job={id:randomUUID(),guild_id:guild,channel_id:channel,payload:p} as ActionJob,m=actionLogMessage(job);
 assert.deepEqual(m.body.allowed_mentions,{parse:[],replied_user:false});assert.equal(m.body.enforce_nonce,true);assert.ok(m.file?.toString().includes(p.before!));assert.ok(m.file?.toString().includes(p.after!));
 const embeds=m.body.embeds!;for(const f of embeds[0]!.fields!)assert.ok(f.value.length<=1024);const total=embeds.reduce((n,em)=>n+(em.title?.length??0)+(em.description?.length??0)+(em.footer?.text.length??0)+(em.fields??[]).reduce((x,f)=>x+f.name.length+f.value.length,0),0);assert.ok(total<=6000);
});
test('unknown text and responsibility are explicitly labelled without fabricated attribution',()=>{
 const j={id:randomUUID(),guild_id:guild,payload:event({before:null,userId:null,name:'Unknown user'})} as ActionJob;
 const text=JSON.stringify(actionLogMessage(j));assert.match(text,/Unavailable/);assert.match(text,/Deleted by: unknown/);
 j.payload=event({type:'nickname_change',before:null,after:'New'});assert.match(JSON.stringify(actionLogMessage(j)),/No server nickname/);
 j.payload=event({type:'member_leave'});assert.match(JSON.stringify(actionLogMessage(j)),/voluntarily/);
});
test('large role changes attach full IDs rather than overflowing embed fields',()=>{
 const ids=Array.from({length:100},(_,n)=>String(300000000000000000n+BigInt(n))),j={id:randomUUID(),guild_id:guild,payload:event({type:'role_change',added:ids,removed:[]})} as ActionJob;
 const m=actionLogMessage(j);assert.ok(m.file?.toString().includes(ids.at(-1)!));assert.ok(m.body.embeds![0]!.fields!.every(f=>f.value.length<=1024));
});
test('HTTP settings are configuration-only and never expose captured message bodies',async()=>{
 await queued(event({before:'PRIVATE CAPTURED BODY'}));const html=await(await request()).text();assert.match(html,/Action log settings/);assert.doesNotMatch(html,/PRIVATE CAPTURED BODY/);assert.match(html,/not displayed on this website/);
});
test('HTTP can enable, retain selections on validation errors, and rejects forged/cross-origin requests',async()=>{
 assert.equal((await post(params(),'https://other.invalid')).status,403);assert.equal((await post(params({csrf:'wrong'}))).status,403);
 const bad=params();bad.append('exclude','bad');assert.equal((await post(bad)).status,409);
 assert.equal((await post()).status,303);const s=await readActionSettings(pool,guild);assert.equal(s.enabled,true);assert.deepEqual(s.events,[...actionTypes]);
});
test('HTTP duplicate and unknown controls cannot mutate settings',async()=>{
 const p=params();p.append('enabled','false');assert.equal((await post(p)).status,409);const q=params();q.append('event_body','secret');assert.equal((await post(q)).status,409);assert.equal((await readActionSettings(pool,guild)).revision,0);
});
test('HTTP ordinary Mods can view but not save',async()=>{
 staffRoles=[mod];assert.match(await(await request()).text(),/fieldset disabled/);assert.equal((await post()).status,403);
});
test('HTTP channel labels are escaped and missing resources give a useful warning',async()=>{
 resources.channels[0]!.name='<script>evil</script>';assert.match(await(await request()).text(),/&lt;script&gt;evil/);resourceError=new Error('offline');assert.match(await(await request()).text(),/temporarily unavailable/);
});
test('Discord adapter uses one request, stable nonce, plain text files and validates response identity',async()=>{
 const calls:any[]=[],client={user:{id:bot},channels:{cache:new Map()}} as any,rest={post:async(_route:any,options:any)=>{calls.push(options);return {id:'700000000000000001',channel_id:channel,author:{id:bot}};}};
 const d=actionLogDependencies(client,guild,'fake',true,rest as any),j={id:randomUUID(),guild_id:guild,channel_id:channel,payload:event({before:'x'.repeat(4000)})} as ActionJob,m=actionLogMessage(j);
 await d.send(j,m);assert.equal(calls.length,1);assert.equal(calls[0].files[0].contentType,'text/plain');assert.equal(calls[0].body.nonce,actionLogMessage(j).body.nonce);assert.deepEqual(calls[0].body.allowed_mentions.parse,[]);
 await assert.rejects(actionLogDependencies(client,guild,'fake',true,{post:async()=>({id:message,channel_id:source,author:{id:bot}})} as any).send(j,m),/INVALID_MESSAGE/);
});
test('Discord resources require upload permissions and member warming requests a full baseline',async()=>{
 let attached=false,warm=0;const client={user:{id:bot},channels:{cache:new Map([[thread,{isThread:()=>true,parentId:source}]])},guilds:{fetch:async()=>({members:{fetchMe:async()=>({}),fetch:async()=>{warm++;}},channels:{fetch:async()=>new Map([[channel,{id:channel,guildId:guild,type:ChannelType.GuildText,name:'logs',permissionsFor:()=>({has:(p:bigint[])=>!p.includes(PermissionFlagsBits.AttachFiles)||attached})}]])}})}} as any;
 const d=actionLogDependencies(client,guild,'fake',true);assert.equal((await d.resources()).channels[0]?.usable,false);attached=true;assert.equal((await d.resources()).channels[0]?.usable,true);assert.equal(d.parent(thread),source);await d.warmMembers();assert.equal(warm,1);
 await assert.rejects(actionLogDependencies(client,guild,'fake',false).warmMembers(),/MEMBERS_DISABLED/);
});
test('worker ignores intake while not ready and while settings remain Off',async t=>{
 t.mock.timers.enable({apis:['setInterval']});const worker=startActionLogWorker(pool,guild,deps,()=>false);worker.accept(create());worker.accept(remove());t.mock.timers.tick(2000);await worker.stop();assert.equal((await jobs()).length,0);
});
test('worker warms member baseline and flushes an observed event on shutdown',async t=>{
 await saveActionSettings(pool,input());t.mock.timers.enable({apis:['setInterval']});let warmed=false;
 const worker=startActionLogWorker(pool,guild,{...deps,warmMembers:async()=>{warmed=true;}},()=>true);t.mock.timers.tick(2000);
 for(let n=0;n<1000&&!warmed;n++)await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(warmed,true);
 worker.accept(create());worker.accept(remove());worker.accept(remove());await worker.stop();assert.equal((await jobs()).length,1);assert.equal((await jobs())[0]?.payload.before,'Original text');
});
