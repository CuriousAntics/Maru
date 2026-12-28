import assert from 'node:assert/strict';
import {test,before,beforeEach,after} from 'node:test';
import {readFile,readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import type {Pool} from 'pg';
import type {Client} from 'discord.js';
import {PGlite} from '@electric-sql/pglite';
import {createMultiServerDashboard,guildSessionToken,scopeServerHtml,serverPath} from '../src/multi-server-web.js';
import {configuredGuildIds} from '../src/config.js';
import {packetGuildId,routeGuildPacket,initializeConfiguredGuilds} from '../src/guild-routing.js';
import {createGuildRuntime} from '../src/guild-runtime.js';
import {digest,randomToken,formProof,settingsProof,logoutProof,chatClearProof} from '../src/web-security.js';
import type {DashboardOptions} from '../src/dashboard.js';
const db=new PGlite(),a='100000000000000001',b='100000000000000002',foreign='100000000000000003',actor='200000000000000001',adminA='300000000000000001',adminB='300000000000000002',modB='300000000000000003',channelA='400000000000000001',channelB='400000000000000002',bot='500000000000000001';
let token:string,roles:Map<string,string[]|null>,ready:Map<string,boolean>,roleFail:Set<string>,fetchCalls:string[],failSql:string|undefined;
async function query(sql:string,p?:unknown[]){if(failSql&&sql.includes(failSql))throw Error('Simulated database failure');const r=await db.query(sql,p);return {rows:r.rows,rowCount:r.rows.length||r.affectedRows||0};}
const pool={query,connect:async()=>({query,release(){}})} as unknown as Pool;
let base:string,handler:ReturnType<typeof createMultiServerDashboard>;
const server=createServer((req,res)=>void handler(req,res));
const request=(path='/servers',init:RequestInit={})=>fetch(base+path,{...init,redirect:'manual',headers:{cookie:`maru_session=${token}`,connection:'close',...init.headers}});
const post=(path:string,body:URLSearchParams,origin=base)=>request(path,{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body});
function options(guild:string):DashboardOptions{return {pool,guildId:guild,guildName:()=>guild===a?'Test <server>':'Main server',config:{origin:base,applicationId:bot,clientSecret:'fake',secure:false},isBotReady:()=>ready.get(guild)===true,readMemberRoles:async()=>{if(roleFail.has(guild))throw Error('Unavailable');return roles.get(guild)??null;},readLogChannels:async()=>[{id:guild===a?channelA:channelB,name:guild===a?'test-log':'main-log',usable:true}],readChatClearResources:async()=>({channels:[{id:guild===a?channelA:channelB,name:'chat',usable:true}]}),fetcher:async(input)=>{const url=String(input);fetchCalls.push(url);if(url.endsWith('/oauth2/token/revoke'))return new Response('',{status:200});if(url.endsWith('/oauth2/token'))return Response.json({access_token:'fake-access',token_type:'Bearer'});return Response.json({id:actor,username:'artist',global_name:'Artist'});}};}
function make(){handler=createMultiServerDashboard({pool,config:options(a).config,guilds:[options(a),options(b)]});}
async function legacy(guild=a){await query("INSERT INTO dashboard_sessions(token_hash,guild_id,user_id,display_name,expires_at) VALUES($1,$2,$3,'Artist',NOW()+INTERVAL '1 hour')",[digest(token),guild,actor]);}
const switchForm=(guild:string)=>new URLSearchParams({guild,csrf:formProof(token,'server-select')});
const settingsForm=(guild:string)=>new URLSearchParams({csrf:settingsProof(guildSessionToken(token,guild)),channel_id:guild===a?channelA:channelB,previous_channel_id:'',reason:'Configure this server only'});
before(async()=>{for(const n of(await readdir(new URL('../migrations/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../migrations/'+n,import.meta.url),'utf8'));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;});
beforeEach(async()=>{
 token=randomToken();roles=new Map([[a,[adminA]],[b,[adminB]]]);ready=new Map([[a,true],[b,true]]);roleFail=new Set();fetchCalls=[];failSql=undefined;
 await db.exec('TRUNCATE dashboard_identities; TRUNCATE guild_settings CASCADE');
 await query('INSERT INTO guild_settings(guild_id) VALUES($1),($2),($3)',[a,b,foreign]);
 await query("INSERT INTO staff_roles(guild_id,role_id,access_level) VALUES($1,$2,'admin'),($3,$4,'admin'),($3,$5,'moderator')",[a,adminA,b,adminB,modB]);make();await legacy();
});
after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await db.close();});
test('configuration supports an explicit deduplicated allowlist and legacy single-server fallback',()=>{
 assert.deepEqual(configuredGuildIds({DISCORD_GUILD_IDS:`${a}, ${b}\n${a}`,DISCORD_TEST_GUILD_ID:foreign}),[a,b]);assert.deepEqual(configuredGuildIds({DISCORD_TEST_GUILD_ID:a}),[a]);
 for(const env of [{},{DISCORD_GUILD_IDS:'invalid'},{DISCORD_GUILD_IDS:Array.from({length:11},(_,n)=>String(BigInt(a)+BigInt(n))).join(',')}])assert.throws(()=>configuredGuildIds(env));
});
test('legacy sign-in is adopted without changing its expiry or any server settings',async()=>{
 const response=await request();assert.equal(response.status,200);const text=await response.text();assert.match(text,/Test &lt;server&gt;/);assert.match(text,/Main server/);
 const identity=(await query('SELECT * FROM dashboard_identities')).rows[0] as any,session=(await query('SELECT * FROM dashboard_sessions WHERE token_hash=$1',[digest(token)])).rows[0] as any;
 assert.equal(identity.user_id,actor);assert.equal(new Date(identity.expires_at).getTime(),new Date(session.expires_at).getTime());assert.equal((await query('SELECT * FROM staff_roles')).rows.length,3);
});
test('selector lists only servers with current configured staff access',async()=>{
 roles.set(b,[]);const text=await(await request()).text();assert.match(text,/Test &lt;server&gt;/);assert.doesNotMatch(text,/Main server/);assert.equal((await post('/servers/select',switchForm(b))).status,403);
});
test('native admin role names from another server never grant access',async()=>{
 roles.set(b,[adminA]);assert.equal((await request(`/g/${b}/settings`)).status,403);assert.doesNotMatch(await(await request()).text(),/Main server/);
});
test('unconfigured guilds cannot be selected or accessed even when database records exist',async()=>{
 assert.equal((await post('/servers/select',switchForm(foreign))).status,403);assert.equal((await request(`/g/${foreign}/settings`)).status,404);
});
test('server selection validates origin, proof, duplicates and method',async()=>{
 assert.equal((await post('/servers/select',switchForm(b),'https://evil.example')).status,403);const forged=switchForm(b);forged.set('csrf','bad');assert.equal((await post('/servers/select',forged)).status,403);
 const duplicate=switchForm(b);duplicate.append('guild',a);assert.equal((await post('/servers/select',duplicate)).status,403);assert.equal((await request('/servers/select')).status,405);
 const response=await post('/servers/select',switchForm(b));assert.equal(response.status,303);assert.equal(response.headers.get('location'),`/g/${b}/dashboard`);
});
test('selected pages show the correct server, scoped links/forms, and escaped names',async()=>{
 const response=await request(`/g/${a}/dashboard`),text=await response.text();assert.equal(response.status,200);assert.match(text,/Test &lt;server&gt;/);assert.match(text,new RegExp(`href="/g/${a}/forms"`));assert.match(text,new RegExp(`action="/g/${a}/auth/logout"`));assert.match(text,/href="\/servers">Switch server/);assert.doesNotMatch(text,/aria-label="Server selector"|action="\/servers\/select"|Development workspace|Selected server:/);const header=text.match(/<header>([\s\S]*?)<\/header>/)![1]!;assert.match(header,/class="brand server-brand"/);assert.doesNotMatch(header.replace(/<[^>]*>/g,''),new RegExp(a));
});
test('scoped sessions use different secret keys and remain bound to the same identity expiry',async()=>{
 await request(`/g/${a}/settings`);await request(`/g/${b}/settings`);assert.notEqual(guildSessionToken(token,a),guildSessionToken(token,b));
 const rows=(await query('SELECT * FROM dashboard_sessions WHERE is_scoped ORDER BY guild_id')).rows as any[];assert.equal(rows.length,2);assert.deepEqual(rows.map(r=>r.guild_id),[a,b]);assert.ok(rows.every(r=>r.user_id===actor));
 const expiry=(await query('SELECT expires_at FROM dashboard_identities')).rows[0] as any;assert.ok(rows.every(r=>new Date(r.expires_at).getTime()===new Date(expiry.expires_at).getTime()));
});
test('switching servers never redirects an older tab’s write to the newly selected server',async()=>{
 await request(`/g/${a}/settings`);await post('/servers/select',switchForm(b));
 const result=await post(`/g/${a}/settings`,settingsForm(a));assert.equal(result.status,303);assert.match(result.headers.get('location')!,new RegExp(`^/g/${a}/settings`));
 const rows=(await query('SELECT guild_id,settings FROM guild_settings WHERE guild_id=ANY($1::text[]) ORDER BY guild_id',[[a,b]])).rows as any[];assert.equal(rows[0]!.settings.moderation_log_channel_id,channelA);assert.equal(rows[1]!.settings.moderation_log_channel_id,undefined);
});
test('copying a form proof across server URLs cannot mutate the other server',async()=>{
 await request(`/g/${a}/settings`);const forged=settingsForm(b);forged.set('csrf',settingsProof(guildSessionToken(token,a)));assert.equal((await post(`/g/${b}/settings`,forged)).status,403);
 assert.equal((await query("SELECT * FROM audit_events WHERE event_type='LOG_CHANNEL_CHANGED'")).rows.length,0);
});
test('unscoped old bookmarks redirect only for GET and unscoped POSTs are rejected',async()=>{
 await post('/servers/select',switchForm(b));const r=await request('/forms?status=pending');assert.equal(r.headers.get('location'),`/g/${b}/forms?status=pending`);
 assert.equal((await post('/settings',settingsForm(b))).status,409);assert.equal((await query('SELECT * FROM audit_events')).rows.length,0);
});
test('revoked server membership is checked on every scoped request while other servers remain accessible',async()=>{
 await request(`/g/${a}/settings`);await request(`/g/${b}/settings`);roles.set(a,null);assert.equal((await request(`/g/${a}/settings`)).status,403);assert.equal((await request(`/g/${b}/settings`)).status,200);assert.equal((await post(`/g/${a}/settings`,settingsForm(a))).status,403);
});
test('ordinary Mod access is scoped per server and full-access grants remain per guild',async()=>{
 roles.set(b,[modB]);await query('INSERT INTO staff_access_grants(guild_id,user_id,granted_by) VALUES($1,$2,$2)',[a,actor]);assert.equal((await request(`/g/${b}/settings`)).status,200);assert.equal((await post(`/g/${b}/settings`,settingsForm(b))).status,403);
 await query('INSERT INTO staff_access_grants(guild_id,user_id,granted_by) VALUES($1,$2,$2)',[b,actor]);assert.equal((await post(`/g/${b}/settings`,settingsForm(b))).status,303);
});
test('a temporarily unavailable other server does not break the selected server',async()=>{
 roleFail.add(b);assert.equal((await request(`/g/${a}/settings`)).status,200);ready.set(b,false);assert.doesNotMatch(await(await request()).text(),/Main server/);
});
test('expired identity and expired legacy session cannot access a server',async()=>{
 await request();await query("UPDATE dashboard_identities SET expires_at=NOW()-INTERVAL '1 hour'");await query("UPDATE dashboard_sessions SET expires_at=NOW()-INTERVAL '1 hour'");assert.equal((await request(`/g/${a}/settings`)).headers.get('location'),'/');assert.equal((await post(`/g/${a}/settings`,settingsForm(a))).status,403);
});
test('a derived server session cannot be promoted to a global sign-in',async()=>{
 await request(`/g/${a}/settings`);token=guildSessionToken(token,a);assert.equal((await request(`/g/${b}/settings`)).headers.get('location'),'/');
});
test('signing out from a server signs out the shared identity and its derived sessions',async()=>{
 await request(`/g/${a}/settings`);await request(`/g/${b}/settings`);const r=await post(`/g/${a}/auth/logout`,new URLSearchParams({csrf:logoutProof(guildSessionToken(token,a))}));assert.equal(r.status,303);assert.match(r.headers.get('set-cookie')!,/Max-Age=0/);assert.equal((await query('SELECT * FROM dashboard_identities')).rows.length,0);assert.equal((await query('SELECT * FROM dashboard_sessions')).rows.length,0);assert.equal((await request(`/g/${b}/settings`)).headers.get('location'),'/');
});
test('global logout rejects forged origin or proof without destroying a session',async()=>{
 await request();assert.equal((await post('/auth/logout',new URLSearchParams({csrf:'bad'}))).status,403);assert.equal((await query('SELECT * FROM dashboard_identities')).rows.length,1);assert.equal((await request('/auth/logout')).status,405);
});
test('HTML scoping preserves external links and escaped member text',()=>{
 const scoped=scopeServerHtml('<a href="/forms?x=1&amp;y=2">Forms</a><form action="/settings"></form><img src="/social-workspace/media/x"><a href="https://discord.com/channels/1">External</a><a href="//example.com">Other</a>&lt;a href=&quot;/unsafe&quot;&gt;',a);
 assert.match(scoped,new RegExp(`/g/${a}/forms`));assert.match(scoped,new RegExp(`/g/${a}/social-workspace/media/x`));assert.match(scoped,/href="https:\/\/discord.com/);assert.match(scoped,/href="\/\/example.com/);assert.match(scoped,/&quot;\/unsafe/);assert.equal(serverPath(a,'https://example.com'),'https://example.com');
});
test('independent chat-clear schedules use the selected guild token and keep deadlines separate',async()=>{
 const scheduleA=randomUUID(),scheduleB=randomUUID();
 for(const [g,id,c,hours]of [[a,scheduleA,channelA,'6'],[b,scheduleB,channelB,'24']]){
  const p=new URLSearchParams({id:id!,revision:'0',csrf:chatClearProof(guildSessionToken(token,g!),0,id!),action:'save',enabled:'true',channel:c!,hours:hours!,reason:'Independent server cleanup'});assert.equal((await post(`/g/${g}/chat-clear`,p)).status,303);
 }
 const rows=(await query('SELECT * FROM chat_clear_settings ORDER BY guild_id')).rows as any[];assert.equal(rows[0].interval_hours,6);assert.equal(rows[1].interval_hours,24);
});
test('foreign form response IDs stay unavailable through another server route',async()=>{
 const form=randomUUID(),response=randomUUID(),file=randomUUID(),questions=[{id:'q1',type:'short',label:'Name',required:true}];
 await query('INSERT INTO forms(guild_id,id,title,description,questions,revision,updated_by) VALUES($1,$2,$3,$4,$5::jsonb,1,$6)',[a,form,'Private test form','',JSON.stringify(questions),actor]);
 await query("INSERT INTO form_entries(guild_id,id,form_id,user_id,snapshot,answers,state,submitted_at) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,'pending',NOW())",[a,response,form,actor,JSON.stringify({title:'Private test form',description:'',questions}),JSON.stringify([{id:'q1',label:'Name',type:'short',value:'private answer'}])]);
 await query('INSERT INTO form_files(guild_id,id,entry_id,filename,data) VALUES($1,$2,$3,$4,$5)',[a,file,response,'answer.txt',Buffer.from('private file /forms')]);
 const own=await request(`/g/${a}/forms/responses/${response}`);assert.equal(own.status,200);assert.match(await own.text(),/private answer/);
 const r=await request(`/g/${b}/forms/responses/${response}`);assert.equal(r.status,404);assert.doesNotMatch(await r.text(),/private answer/);
 const bytes=await request(`/g/${a}/forms/files/${file}`);assert.equal(bytes.status,200);assert.equal(await bytes.text(),'private file /forms');assert.equal((await request(`/g/${b}/forms/files/${file}`)).status,404);
});
test('OAuth sign-in can select the second server when the user has no access to the first',async()=>{
 roles.set(a,null);const start=await request('/auth/discord'),location=new URL(start.headers.get('location')!),state=location.searchParams.get('state')!;
 const cookies=start.headers.getSetCookie(),login=cookies.find(c=>c.startsWith('maru_login='))!.split(';')[0]!;
 const result=await request(`/auth/discord/callback?code=fake&state=${state}`,{headers:{cookie:login}});assert.equal(result.status,303);assert.equal(result.headers.get('location'),'/dashboard');
 const saved=(await query('SELECT guild_id FROM dashboard_sessions WHERE NOT is_scoped ORDER BY expires_at DESC LIMIT 1')).rows[0] as any;assert.equal(saved.guild_id,b);assert.ok(fetchCalls.some(u=>u.endsWith('/oauth2/token/revoke')));
});
test('fresh OAuth identity with no configured staff access cannot sign in',async()=>{
 roles.set(a,[]);roles.set(b,[]);const start=await request('/auth/discord'),u=new URL(start.headers.get('location')!),login=start.headers.getSetCookie().find(c=>c.startsWith('maru_login='))!.split(';')[0]!;
 const r=await request(`/auth/discord/callback?code=fake&state=${u.searchParams.get('state')}`,{headers:{cookie:login}});assert.equal(r.status,403);assert.ok(fetchCalls.some(u=>u.endsWith('/oauth2/token/revoke')));
});
test('database failures do not expose connection strings or provider error bodies',async()=>{
 failSql='FROM dashboard_identities';const r=await request();assert.equal(r.status,503);const text=await r.text();assert.doesNotMatch(text,/Simulated|postgres:\/\//);
});
test('event routing sends each guild packet to exactly one allowlisted runtime',()=>{
 const seen:string[]=[];const runtimes=new Map([[a,{accept:()=>seen.push(a)}],[b,{accept:()=>seen.push(b)}]]);
 for(const guild of [a,b,foreign])routeGuildPacket(runtimes,{t:'MESSAGE_CREATE',d:{guild_id:guild}});assert.deepEqual(seen,[a,b]);assert.equal(packetGuildId({t:'GUILD_CREATE',d:{id:b}}),b);assert.equal(packetGuildId({t:'MESSAGE_CREATE',d:{id:a}}),null);assert.equal(packetGuildId({t:'MESSAGE_CREATE',d:null}),null);
});
test('guild runtime readiness, interactions and role reads remain independent',async()=>{
 let botReady=true;const seen:string[]=[],cache=new Map([[a,{name:'Test',available:true,shardId:0}],[b,{name:'Main',available:true,shardId:0}]]);
 const client={user:{id:bot},isReady:()=>botReady,guilds:{cache},rest:{get:async(route:string)=>{seen.push(route);return {roles:route.includes(a)?[adminA]:[adminB]};}}} as unknown as Client;
 const inert={query:async()=>({rows:[],rowCount:0}),connect:async()=>({query:async()=>({rows:[],rowCount:0}),release(){}})} as unknown as Pool;
 const ra=createGuildRuntime({client,pool:inert,guildId:a,token:'fake',communityEvents:false,memberEvents:false,isStopping:()=>false}),rb=createGuildRuntime({client,pool:inert,guildId:b,token:'fake',communityEvents:false,memberEvents:false,isStopping:()=>false});
 try{
  assert.equal(ra.ready(),false);ra.setConnected(true);rb.setConnected(true);assert.equal(ra.ready(),true);assert.equal(rb.ready(),true);ra.setConnected(false);assert.equal(rb.ready(),true);ra.setConnected(true);
  assert.deepEqual(await ra.dashboardOptions.readMemberRoles(actor),[adminA]);assert.deepEqual(await rb.dashboardOptions.readMemberRoles(actor),[adminB]);assert.ok(seen[0]!.includes(`/guilds/${a}/`));assert.ok(seen[1]!.includes(`/guilds/${b}/`));
  const replies:string[]=[];const interaction={guildId:b,member:{},commandName:'ping',isButton:()=>false,isModalSubmit:()=>false,isChatInputCommand:()=>true,reply:async()=>replies.push(b)};
  await ra.interaction(interaction as any);assert.deepEqual(replies,[]);await rb.interaction(interaction as any);assert.deepEqual(replies,[b]);cache.get(b)!.available=false;assert.equal(rb.ready(),false);assert.equal(ra.ready(),true);botReady=false;assert.equal(ra.ready(),false);
 }finally{await Promise.all([ra.stop(),rb.stop()]);}
});
test('a new OAuth sign-in revokes the previous shared identity',async()=>{
 await request(`/g/${a}/settings`);const old=token;
 const start=await request('/auth/discord'),u=new URL(start.headers.get('location')!),login=start.headers.getSetCookie().find(c=>c.startsWith('maru_login='))!.split(';')[0]!;
 const result=await request(`/auth/discord/callback?code=fake&state=${u.searchParams.get('state')}`,{headers:{cookie:`${login}; maru_session=${old}`}});assert.equal(result.status,303);
 const replacement=result.headers.getSetCookie().filter(c=>c.startsWith('maru_session=')&&!c.includes('Max-Age=0')).at(-1)!.split(';')[0]!.split('=')[1]!;
 assert.equal((await request(`/g/${a}/settings`)).headers.get('location'),'/');token=replacement;assert.equal((await request('/servers')).status,200);
 assert.equal((await query('SELECT * FROM dashboard_identities WHERE token_hash=$1',[digest(old)])).rows.length,0);
});
test('a valid selected-server proof cannot select another server’s log channel',async()=>{
 const p=settingsForm(a);p.set('channel_id',channelB);assert.equal((await post(`/g/${a}/settings`,p)).status,400);
 assert.equal((await query('SELECT * FROM audit_events')).rows.length,0);
});
test('an unavailable login server does not prevent OAuth access to another allowed server',async()=>{
 roleFail.add(a);const start=await request('/auth/discord'),u=new URL(start.headers.get('location')!),login=start.headers.getSetCookie().find(c=>c.startsWith('maru_login='))!.split(';')[0]!;
 assert.equal((await request(`/auth/discord/callback?code=fake&state=${u.searchParams.get('state')}`,{headers:{cookie:login}})).status,303);
});
test('raw events are never enqueued in a different guild runtime',async()=>{
 const writes:unknown[][]=[];const inert={query:async(_sql:string,p:unknown[]=[])=>{writes.push(p);return {rows:[],rowCount:0};},connect:async()=>({query:async()=>({rows:[],rowCount:0}),release(){}})} as unknown as Pool;
 const client={user:{id:bot},isReady:()=>true,guilds:{cache:new Map([[a,{name:'Test',available:true,shardId:0}]])}} as unknown as Client;
 const r=createGuildRuntime({client,pool:inert,guildId:a,token:'fake',communityEvents:false,memberEvents:false,isStopping:()=>false});
 try{
  r.setConnected(true);r.accept({t:'MESSAGE_REACTION_ADD',d:{guild_id:b,channel_id:channelB,message_id:'600000000000000001',emoji:{name:'⭐'}}});assert.equal(writes.length,0);
  r.accept({t:'MESSAGE_REACTION_ADD',d:{guild_id:a,channel_id:channelA,message_id:'600000000000000001',emoji:{name:'⭐'}}});await new Promise(r=>setImmediate(r));assert.equal(writes.length,1);assert.equal(writes[0]![0],a);
 }finally{await r.stop();}
});
test('initializing an additional server preserves existing configuration and creates no feature rules',async()=>{
 const added='100000000000000004';await query('UPDATE guild_settings SET settings=$2::jsonb WHERE guild_id=$1',[a,JSON.stringify({keep:'existing'})]);
 await initializeConfiguredGuilds(pool,[a,added]);assert.equal((await query('SELECT settings FROM guild_settings WHERE guild_id=$1',[a])).rows[0]!.settings.keep,'existing');
 assert.equal((await query('SELECT * FROM guild_settings WHERE guild_id=$1',[added])).rows.length,1);assert.equal((await query('SELECT * FROM staff_roles WHERE guild_id=$1',[added])).rows.length,0);assert.equal((await query('SELECT * FROM chat_clear_settings WHERE guild_id=$1',[added])).rows.length,0);assert.equal((await query('SELECT * FROM forms WHERE guild_id=$1',[added])).rows.length,0);
});
test('logout persistence failure rolls back both identity and session revocation',async()=>{
 await request(`/g/${a}/settings`);failSql='DELETE FROM dashboard_identities';assert.equal((await post('/auth/logout',new URLSearchParams({csrf:logoutProof(token)}))).status,503);failSql=undefined;
 assert.equal((await query('SELECT * FROM dashboard_identities')).rows.length,1);assert.equal((await query('SELECT * FROM dashboard_sessions WHERE token_hash=$1',[digest(token)])).rows.length,1);
});

test('the separate server picker shows names while keeping server IDs in protected form values',async()=>{
 const text=await(await request('/servers')).text();assert.match(text,/aria-label="Server selector"/);assert.match(text,new RegExp(`value="${a}"[^>]*>Test &lt;server&gt;</option>`));assert.match(text,new RegExp(`value="${b}"[^>]*>Main server</option>`));assert.doesNotMatch(text,/<nav[^>]*data-staff-navigation|Every control below applies/);assert.equal((await post('/servers/select',switchForm(b))).headers.get('location'),`/g/${b}/dashboard`);
});
test('the selected navigation highlights a nested page and keeps the server-switch link global',async()=>{
 const page=await(await request(`/g/${a}/settings`)).text();assert.match(page,new RegExp(`href="/g/${a}/settings" aria-current="page"`));assert.match(page,/<summary>Administration<\/summary>/);assert.match(page,/href="\/servers">Switch server/);assert.doesNotMatch(page,new RegExp(`href="/g/${a}/servers"`));
});
