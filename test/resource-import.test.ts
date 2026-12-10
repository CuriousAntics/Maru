import assert from 'node:assert/strict';
import {test,before,beforeEach,after} from 'node:test';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {Pool} from 'pg';
import type {APIMessage} from 'discord.js';
import {ChannelType,PermissionsBitField,PermissionFlagsBits,GatewayIntentBits,IntentsBitField,RateLimitError} from 'discord.js';
import {PGlite} from '@electric-sql/pglite';
import {changeResourceImport,stepResourceImport,ResourceImportError,startResourceImportWorker,resourceFailure} from '../src/resource-import.js';
import type {ResourceImport,ResourceDependencies,ImportResources} from '../src/resource-import.js';
import {resourceKey,resourceUrls,resourceCandidate,suggestResourceTags,resourcePost,importMarker} from '../src/resource-links.js';
import type {ResourceLinkCheck} from '../src/resource-link-check.js';
import type {ResourceItem} from '../src/resource-links.js';
import {resourceImportDependencies} from '../src/resource-import-discord.js';
import {createDashboardHandler} from '../src/dashboard.js';
import {digest,formProof,randomToken} from '../src/web-security.js';
const db=new PGlite(),guild='100000000000000001',other='100000000000000002',actor='200000000000000001',bot='200000000000000002',human='200000000000000003',admin='300000000000000001',mod='300000000000000002',source='400000000000000001',forum='400000000000000002',thread='400000000000000003',tag='600000000000000001',otherTag='600000000000000002';
let checkHook:((url:string)=>Promise<ResourceLinkCheck>)|undefined,checked:string[];
let id:string,token:string,roles:string[]|null,resources:ImportResources,messages:Map<string,APIMessage[]>,active:string[],archives:{ids:string[];next:string|null;more:boolean}[],sent:ResourceItem[],createFailure:'none'|'lost-before'|'lost-after'|'denied'|'limited',failSql:string|null,lockBusy:boolean,unlockFailed:boolean,discarded:boolean,tx:boolean,reads:{channel:string;before:string|null}[],inspectHook:(()=>Promise<void>)|undefined,readHook:(()=>Promise<void>)|undefined;
async function query(sql:string,params?:unknown[]){if(lockBusy&&sql.includes('pg_try_advisory_lock'))return {rows:[{locked:false}],rowCount:1};if(unlockFailed&&sql.includes('pg_advisory_unlock'))throw Error('unlock');if(failSql&&(sql.includes(failSql)||params?.includes(failSql)))throw Error('Simulated persistence failure');const r=await db.query(sql,params);if(sql==='BEGIN')tx=true;if(sql==='COMMIT'||sql==='ROLLBACK')tx=false;return {rows:r.rows,rowCount:r.rows.length||r.affectedRows||0};}
const pool={query,connect:async()=>({query,release(error?:Error){if(error)discarded=true;}})} as unknown as Pool;
const msg=(n:number,content:string,patch={})=>({id:String(500000000000000000n+BigInt(n)),channel_id:source,type:0,content,author:{id:human,username:'artist',global_name:'Artist'},timestamp:'2026-12-06T18:00:00.000Z',embeds:[],...patch}) as APIMessage;
const deps:ResourceDependencies={checkLink:async url=>{assert.equal(tx,false);checked.push(url);return checkHook?checkHook(url):{state:'working',reason:'HTTP_OK',httpStatus:200};},botId:()=>bot,readRoles:async()=>roles,inspect:async()=>{await inspectHook?.();return resources;},active:async()=>active,archived:async(_,before)=>archives[before?1:0]??{ids:[],next:null,more:false},messages:async(channel,before)=>{reads.push({channel,before});await readHook?.();return (messages.get(channel)??[]).filter(m=>!before||BigInt(m.id)<BigInt(before)).sort((a,b)=>BigInt(a.id)>BigInt(b.id)?-1:1).slice(0,100);},create:async(run,item)=>{assert.equal(tx,false);sent.push({...item});if(createFailure==='denied')throw {code:50013};if(createFailure==='limited')throw new ResourceImportError('RATE_LIMIT');if(createFailure==='lost-before')throw Error('lost');const payload=resourcePost(item,run.source_id).body.message;const posted=msg(900+sent.length,item.url,{...payload,channel_id:thread,author:{id:bot,username:'Maru',bot:true}});messages.set(thread,[...(messages.get(thread)??[]),posted]);active=[...new Set([...active,thread])];if(createFailure==='lost-after')throw Error('lost');return thread;}};
const input=(patch={})=>({guildId:guild,actorId:actor,token,readRoles:async()=>roles,id,revision:0,action:'start' as const,source,forum,deps,...patch});
const run=async()=>(await query('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,id])).rows[0] as ResourceImport;
const items=async()=>(await query('SELECT * FROM resource_import_items WHERE guild_id=$1 AND import_id=$2 ORDER BY source_message::numeric,id',[guild,id])).rows as ResourceItem[];
async function change(action:string,patch={}){return changeResourceImport(pool,input({action,revision:(await run()).revision,...patch}));}
async function tick(){await query('UPDATE resource_imports SET next_at=NOW()');await stepResourceImport(pool,guild,deps);}
async function scan(){await changeResourceImport(pool,input());for(let n=0;n<80;n++){const r=await run();if(r.paused)throw Error('Paused: '+r.error);if(r.phase==='review')return;await tick();}throw Error('Scan did not finish');}
async function finish(){for(let n=0;n<80;n++){const r=await run();if(r.paused||r.phase==='completed'||r.phase==='review')return;await tick();}throw Error('Publication did not finish');}
let handler:ReturnType<typeof createDashboardHandler>,base:string;const server=createServer((req,res)=>void handler(req,res));
const request=(path='/resource-import',init:RequestInit={})=>fetch(base+path,{...init,redirect:'manual',headers:{cookie:`maru_session=${token}`,connection:'close',...init.headers}});
const form=(patch:Record<string,string>={})=>new URLSearchParams({id,revision:'0',csrf:formProof(token,`resource-import:${id}:0::`),action:'start',source,forum,...patch});
const post=(body=form(),origin=base)=>request('/resource-import',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body});
before(async()=>{for(const name of(await readdir(new URL('../migrations/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../migrations/'+name,import.meta.url),'utf8'));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;});
beforeEach(async()=>{id=randomUUID();token=randomToken();roles=[admin];resources={sourceName:'old-resources',forumName:'resources',tags:[{id:tag,name:'Blender'},{id:otherTag,name:'Other'}],requiresTag:true};messages=new Map();active=[];archives=[];sent=[];createFailure='none';failSql=null;lockBusy=false;unlockFailed=false;discarded=false;tx=false;reads=[];inspectHook=undefined;readHook=undefined;checkHook=undefined;checked=[];deps.removeImported=undefined;deps.readTitle=undefined;deps.renameImported=undefined;
 await db.exec('TRUNCATE guild_settings CASCADE');await query('INSERT INTO guild_settings(guild_id) VALUES($1),($2)',[guild,other]);await query("INSERT INTO staff_roles(guild_id,role_id,access_level) VALUES($1,$2,'admin'),($1,$3,'moderator')",[guild,admin,mod]);await query("INSERT INTO dashboard_sessions(token_hash,guild_id,user_id,display_name,expires_at) VALUES($1,$2,$3,'Tester',NOW()+INTERVAL '1 hour')",[digest(token),guild,actor]);handler=createDashboardHandler({pool,guildId:guild,config:{origin:base,applicationId:bot,clientSecret:'fake',secure:false},isBotReady:()=>true,readMemberRoles:async()=>roles,resourceImportDependencies:deps});});
after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await db.close();});
test('normalization merges tracking, fragments, http/www and YouTube aliases without merging different resources',()=>{
 assert.equal(resourceKey('http://WWW.example.com/path/?utm_source=a&b=2&a=1#section'),'https://example.com/path?a=1&b=2');assert.equal(resourceKey('https://youtu.be/abcdefghijk?t=20'),resourceKey('https://www.youtube.com/watch?v=abcdefghijk&feature=shared'));
 assert.notEqual(resourceKey('https://example.com/?id=1'),resourceKey('https://example.com/?id=2'));assert.notEqual(resourceKey('https://example.com/#/a'),resourceKey('https://example.com/#/b'));
 for(const value of ['javascript:alert(1)','file:///a','https://u:p@example.com','garbage'])assert.equal(resourceKey(value),null);
 assert.deepEqual(resourceUrls('[test](https://example.com/a_(b)). <https://example.com/a_(b)> https://example.org/?a=1&b=2!').map(x=>x.key),['https://example.com/a_(b)','https://example.org/?a=1&b=2']);
});
test('titles prefer the matching saved preview and tags use only existing forum tags',()=>{
 const m=msg(1,'A Blender tutorial https://example.com/lesson',{embeds:[{url:'https://elsewhere.com',title:'Wrong'},{url:'https://example.com/lesson?utm_source=discord',title:'Blender geometry nodes tutorial'}]});const c=resourceCandidate(m,resourceUrls(m.content)[0]!,resources.tags);assert.equal(c.title,'Blender geometry nodes tutorial');assert.deepEqual(c.tags,[tag]);assert.equal(c.author_name,'Artist');assert.equal(c.source_text,m.content);
 assert.deepEqual(suggestResourceTags('unclassified link',resources.tags),[otherTag]);assert.equal(suggestResourceTags('Blender Unity Unreal Maya Houdini tutorial plugin material',Array.from({length:8},(_,n)=>({id:String(n),name:['Blender','Unity','Unreal','Maya','Houdini','Tutorials','Plugins','Materials'][n]!}))).length,5);
});
test('scan reads the entire source in durable pages, ignores bots/webhooks, and never publishes a preview',async()=>{
 messages.set(source,Array.from({length:205},(_,n)=>msg(n+1,`Blender https://example.com/${n}`)));messages.get(source)!.push(msg(999,'https://bot.example',{author:{id:bot,username:'bot',bot:true}}),msg(998,'https://webhook.example',{webhook_id:bot}));await scan();assert.equal((await run()).source_done,true);assert.equal(Number((await run()).scanned),207);assert.equal((await items()).length,205);assert.equal(sent.length,0);assert.equal(reads.filter(r=>r.channel===source).length,4);
});
test('one item per unique URL retains the earliest human contribution and all original context',async()=>{
 messages.set(source,[msg(2,'Newer https://example.com/a?utm_source=b'),msg(1,'Original https://example.com/a and https://example.com/b')]);await scan();const all=await items();assert.equal(all.length,2);assert.ok(all.every(i=>i.source_message===msg(1,'').id));assert.ok(all.every(i=>i.source_text.includes('and https://example.com/b')));
});
test('existing active and archived forum posts and replies remove duplicates before review',async()=>{
 active=[thread];archives=[{ids:['400000000000000004'],next:'2026-12-01T00:00:00Z',more:true},{ids:['400000000000000005'],next:'2026-11-01T00:00:00Z',more:false}];messages.set(source,[msg(1,'https://example.com/a https://example.com/b https://example.com/c')]);messages.set(thread,[msg(90,'a reply https://example.com/a',{channel_id:thread})]);messages.set('400000000000000005',[msg(80,'archived https://example.com/b',{channel_id:'400000000000000005'})]);await scan();assert.equal((await items()).filter(i=>i.status==='duplicate').length,2);assert.equal((await items()).filter(i=>i.status==='pending').length,1);
});
test('a saved scan resumes its cursor after a process restart',async()=>{
 messages.set(source,Array.from({length:105},(_,n)=>msg(n+1,`https://example.com/${n}`)));await changeResourceImport(pool,input());while((await run()).phase!=='source')await tick();await tick();const cursor=(await run()).source_before;assert.ok(cursor);await tick();assert.equal(reads.at(-1)?.before,cursor);await tick();assert.equal((await items()).length,105);assert.equal((await run()).phase,'review');
});
test('malformed, cross-channel and non-advancing history pages pause without advancing progress',async()=>{
 await changeResourceImport(pool,input());while((await run()).phase!=='source')await tick();messages.set(source,[msg(1,'https://example.com',{channel_id:forum})]);await tick();assert.equal((await run()).error,'BAD_PAGE');assert.equal((await run()).source_before,null);assert.equal((await items()).length,0);
});
test('non-advancing archive cursors cannot silently skip remaining forum history',async()=>{
 archives=[{ids:[thread],next:'2026-12-01T00:00:00Z',more:true},{ids:[thread],next:'2026-12-01T00:00:00Z',more:true}];await changeResourceImport(pool,input());await tick();await tick();await tick();assert.equal((await run()).error,'BAD_PAGE');assert.equal((await run()).paused,true);
});
test('full access, current session and guild scope are enforced for every change',async()=>{
 roles=[mod];await assert.rejects(changeResourceImport(pool,input()),/ADMIN_REQUIRED/);await query('INSERT INTO staff_access_grants(guild_id,user_id,granted_by) VALUES($1,$2,$2)',[guild,actor]);await changeResourceImport(pool,input());assert.ok(await run());await assert.rejects(changeResourceImport(pool,input({guildId:other,action:'pause',revision:1})),/SESSION_EXPIRED/);await query("UPDATE dashboard_sessions SET expires_at=NOW()-INTERVAL '1 minute'");await assert.rejects(change('pause'),/SESSION_EXPIRED/);
});
test('repeated starts open the same import rather than rescanning or posting twice',async()=>{
 await changeResourceImport(pool,input());assert.equal(await changeResourceImport(pool,input({id:randomUUID()})),id);assert.equal((await query('SELECT * FROM resource_imports')).rows.length,1);assert.equal(sent.length,0);
});
test('audit failure rolls back scan allocation and durable page writes',async()=>{
 failSql='RESOURCE_IMPORT_CHANGED';await assert.rejects(changeResourceImport(pool,input()));assert.equal((await query('SELECT * FROM resource_imports')).rows.length,0);failSql=null;await changeResourceImport(pool,input());while((await run()).phase!=='source')await tick();messages.set(source,[msg(1,'https://example.com')]);failSql='UPDATE resource_imports SET source_before';await tick();failSql=null;assert.equal((await items()).length,0);assert.equal((await run()).source_before,null);
});
test('staff can edit titles and existing tags, skip items, and reject stale or invented tags',async()=>{
 messages.set(source,[msg(1,'https://example.com/a'),msg(2,'https://example.com/b')]);await scan();const [a,b]=await items();await change('edit',{itemId:a!.id,itemRevision:1,title:'Blender guide',tags:[tag]});assert.equal((await items())[0]!.status,'approved');await assert.rejects(change('edit',{itemId:a!.id,itemRevision:1,title:'Stale',tags:[tag]}),/STALE/);await assert.rejects(change('edit',{itemId:b!.id,itemRevision:1,title:'Nope',tags:['600000000000000099']}),/ITEM/);await change('skip',{itemId:b!.id,itemRevision:1});assert.equal((await items())[1]!.status,'skipped');
});
test('publishing requires completed scanning and explicit confirmation',async()=>{
 await changeResourceImport(pool,input());await assert.rejects(change('publish_all',{confirmation:'IMPORT'}),/SCANNING/);await change('pause');assert.equal(sent.length,0);await change('resume');while((await run()).phase!=='review')await tick();await assert.rejects(change('publish_all'),/CONFIRM/);
});
test('publishing refreshes forum duplicates and only sends approved resources',async()=>{
 messages.set(source,[msg(1,'https://example.com/a'),msg(2,'https://example.com/b')]);await scan();let a=(await items())[0]!;await change('edit',{itemId:a.id,itemRevision:1,title:'Reviewed title',tags:[tag]});await change('publish',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,1);assert.equal(sent[0]!.title,'Reviewed title');assert.equal((await items())[0]!.status,'sent');assert.equal((await items())[1]!.status,'pending');await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,2);assert.equal((await items()).filter(i=>i.status==='sent').length,2);
});
test('links added manually after preview are found by the required publication refresh',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();active=[thread];messages.set(thread,[msg(99,'https://example.com/a',{channel_id:thread})]);await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,0);assert.equal((await items())[0]!.status,'duplicate');
});
test('imported context containing several links does not hide another separately requested resource',async()=>{
 messages.set(source,[msg(1,'https://example.com/a and https://example.com/b')]);await scan();let a=(await items())[0]!;await change('edit',{itemId:a.id,itemRevision:1,title:'First',tags:[otherTag]});await change('publish',{confirmation:'IMPORT'});await finish();await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,2);
});
test('pause blocks dispatch and resume retains pending work',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();await change('pause');await tick();assert.equal(sent.length,0);await change('resume');await finish();assert.equal(sent.length,1);
});
test('late pause, staff revocation and changed tags block the external create',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();let called=0;inspectHook=async()=>{if(++called===2)await query('UPDATE resource_imports SET paused=TRUE WHERE guild_id=$1',[guild]);};await tick();assert.equal(sent.length,0);assert.equal((await items())[0]!.status,'failed');
});
test('dispatch audit failure makes no Discord request',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();failSql='RESOURCE_IMPORT_DISPATCH';await tick();failSql=null;assert.equal(sent.length,0);assert.equal((await items())[0]!.status,'approved');
});
test('lost create response pauses; full forum reconciliation finds the existing post without re-sending',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();createFailure='lost-after';await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,1);assert.equal((await items())[0]!.status,'unknown');await assert.rejects(change('resume'),/UNKNOWN/);createFailure='none';await change('refresh');await finish();assert.equal((await items())[0]!.status,'sent');assert.equal(sent.length,1);
});
test('uncertain requests that created nothing are never blindly repeated and can be explicitly skipped',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();createFailure='lost-before';await change('publish_all',{confirmation:'IMPORT'});await finish();await change('refresh');await finish();assert.equal((await items())[0]!.status,'unknown');assert.equal((await run()).paused,true);const a=(await items())[0]!;await change('skip',{itemId:a.id,itemRevision:a.revision});await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,1);assert.equal((await items())[0]!.status,'skipped');
});
test('outcome persistence failure leaves a durable claim and restart cannot duplicate the post',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();failSql='RESOURCE_IMPORT_RESULT';await tick();failSql=null;assert.equal(sent.length,1);assert.equal((await items())[0]!.status,'sending');await tick();assert.equal((await items())[0]!.status,'unknown');assert.equal(sent.length,1);await change('refresh');await finish();assert.equal((await items())[0]!.status,'sent');
});
test('definite permission failure stops the batch and can be reviewed before another approval',async()=>{
 messages.set(source,[msg(1,'https://example.com/a'),msg(2,'https://example.com/b')]);await scan();createFailure='denied';await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,1);assert.equal((await items())[0]!.status,'failed');assert.equal((await items())[1]!.status,'approved');
});
test('one worker owns the scan and failed unlock discards the database connection',async()=>{
 await changeResourceImport(pool,input());lockBusy=true;await tick();assert.equal((await run()).active_listed,false);lockBusy=false;unlockFailed=true;await tick();assert.equal(discarded,true);
});
test('payload preserves attribution, original text and source link without mentions or unsafe title expansion',async()=>{
 messages.set(source,[msg(1,'Original <@123456789012345678> @everyone https://example.com/a',{author:{id:human,username:'artist',global_name:'**Staff**'}})]);await scan();const item=(await items())[0]!;const p=resourcePost(item,source);assert.equal(p.body.message.content,item.url);assert.equal(p.body.message.embeds![0]!.description,item.source_text);assert.deepEqual(p.body.message.allowed_mentions,{parse:[],replied_user:false});assert.match(p.body.message.embeds![0]!.fields![1]!.value,new RegExp(source));assert.equal(p.body.message.embeds![0]!.footer!.text,importMarker(item.id));const long=resourcePost({...item,source_text:'x'.repeat(8000)},source);assert.equal(long.files[0]!.data.length,8000);assert.ok(long.body.message.embeds![0]!.description!.length<4096);
});
test('HTTP starts a scan but never publishes, and shows editable escaped previews',async()=>{
 const response=await post();assert.equal(response.status,303);assert.equal(sent.length,0);messages.set(source,[msg(1,'<script>bad</script> https://example.com/a')]);while((await run()).phase!=='review')await tick();const html=await(await request('/resource-import?run='+id)).text();assert.match(html,/Resource preview/);assert.match(html,/Save and approve/);assert.match(html,/&lt;script&gt;bad/);assert.doesNotMatch(html,/<script>bad/);
});
test('HTTP rejects cross-origin, forged proofs, duplicate fields and normal Mods',async()=>{
 assert.equal((await post(form(),'https://evil.example')).status,403);assert.equal((await post(form({csrf:'forged'}))).status,403);const p=form();p.append('source',forum);assert.equal((await post(p)).status,409);roles=[mod];assert.equal((await post()).status,403);assert.equal((await request()).status,200);assert.equal((await query('SELECT * FROM resource_imports')).rows.length,0);
});
test('HTTP item edits keep the submitted title on validation errors and cannot edit another import',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();const item=(await items())[0]!,r=await run();const p=form({revision:String(r.revision),item:item.id,item_revision:'1',csrf:formProof(token,`resource-import:${id}:${r.revision}:${item.id}:1`),action:'edit',title:'Unsaved title'});p.append('tags','600000000000000099');let response=await post(p);assert.equal(response.status,409);assert.match(await response.text(),/value="Unsaved title"/);assert.equal((await items())[0]!.title,item.title);
});
test('Discord adapter verifies channel guild/types and permissions, paginates, and creates only forum threads',async()=>{
 const perms=new PermissionsBitField([PermissionFlagsBits.Administrator]);const src:any={id:source,guildId:guild,type:ChannelType.GuildText,name:'old',permissionsFor:()=>perms};const dst:any={id:forum,guildId:guild,type:ChannelType.GuildForum,name:'new',availableTags:resources.tags,flags:{has:()=>true},permissionsFor:()=>perms};const client:any={user:{id:bot},options:{intents:new IntentsBitField([GatewayIntentBits.MessageContent])},guilds:{fetch:async()=>({roles:{fetch:async()=>undefined},members:{fetchMe:async()=>({id:bot})},channels:{fetch:async(id:string)=>id===source?src:dst}})}};const calls:any[]=[];const rest:any={get:async(route:string,options:any)=>{calls.push({route,options});if(route.includes('threads/active'))return {threads:[{id:thread,guild_id:guild,parent_id:forum,type:11}]};if(route.includes('archived'))return {threads:[{id:thread,guild_id:guild,parent_id:forum,type:11,thread_metadata:{archive_timestamp:'2026-12-01T00:00:00Z'}}],has_more:false};if(route.endsWith('/messages'))return [];if(route.includes('/members/'))return {user:{id:actor},roles:[admin]};return {id:thread,guild_id:guild,parent_id:forum,type:11};},post:async(route:string,options:any)=>{calls.push({route,options});return {id:thread,guild_id:guild,parent_id:forum,type:11,message:{...options.body.message,channel_id:thread,author:{id:bot}}};}};const adapter=resourceImportDependencies(client,guild,'secret',rest);
 assert.equal((await adapter.inspect(source,forum)).sourceName,'old');assert.deepEqual(await adapter.active(forum),[thread]);assert.equal((await adapter.archived(forum,null)).more,false);await adapter.messages(thread,msg(30,'').id,forum);assert.equal(calls.at(-1).options.query.get('before'),msg(30,'').id);messages.set(source,[msg(1,'https://example.com/a')]);await scan();await adapter.create(await run(),(await items())[0]!);assert.equal(calls.at(-1).route,`/channels/${forum}/threads`);assert.deepEqual(calls.at(-1).options.body.message.allowed_mentions.parse,[]);dst.guildId=other;await assert.rejects(adapter.inspect(source,forum),/CHANNELS/);dst.guildId=guild;dst.permissionsFor=()=>new PermissionsBitField();await assert.rejects(adapter.inspect(source,forum),/PERMISSIONS/);
});
test('worker respects readiness and drains a running scan during shutdown',async()=>{
 await changeResourceImport(pool,input());let ready=false;const worker=startResourceImportWorker(pool,guild,deps,()=>ready);await new Promise(r=>setTimeout(r,2050));assert.equal((await run()).active_listed,false);ready=true;await new Promise(r=>setTimeout(r,2050));await worker.stop();assert.equal((await run()).active_listed,true);
});
test('a pause during a source read cannot commit an obsolete cursor or lose the page',async()=>{
 await changeResourceImport(pool,input());while((await run()).phase!=='source')await tick();messages.set(source,[msg(1,'https://example.com/a')]);readHook=async()=>{readHook=undefined;await change('pause');};await tick();assert.equal((await run()).source_before,null);assert.equal((await items()).length,0);await change('resume');await tick();assert.equal((await items()).length,1);
});
test('a recheck during a forum read cannot overwrite its reset cursor',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();active=[thread];messages.set(thread,[msg(99,'https://example.com/b',{channel_id:thread})]);await change('refresh');while((await run()).phase!=='forum-messages')await tick();readHook=async()=>{readHook=undefined;await change('refresh');};await tick();assert.equal((await run()).phase,'forum-list');assert.equal((await query('SELECT before_id FROM resource_import_threads')).rows[0]!.before_id,null);
});
test('staff revocation immediately before publication makes no external request',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();let n=0;inspectHook=async()=>{if(++n===2)roles=[mod];};await tick();assert.equal(sent.length,0);assert.equal((await items())[0]!.status,'failed');assert.equal((await run()).error,'STAFF_REQUIRED');
});
test('removed tags identify the affected item and stop the batch before publishing',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();resources.tags=[];await tick();assert.equal(sent.length,0);assert.equal((await items())[0]!.error,'TAGS_CHANGED');assert.equal((await run()).paused,true);
});
test('long Unicode URLs use bounded hashed database identities',async()=>{
 const url='https://example.com/'+ '字'.repeat(900);messages.set(source,[msg(1,url)]);await scan();const a=(await items())[0]!;assert.equal(a.url_key.length,64);assert.equal(a.url,url);
});
test('another active import cannot be resumed concurrently with this snapshot',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await query("INSERT INTO resource_imports(guild_id,id,source_id,forum_id,actor_id) VALUES($1,$2,$3,$4,$5)",[guild,randomUUID(),'400000000000000090','400000000000000091',actor]);await assert.rejects(change('publish_all',{confirmation:'IMPORT'}),/BUSY/);assert.equal(sent.length,0);
});
test('known rate-limit rejection stops safely without marking a request as uncertain',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();createFailure='limited';await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal((await items())[0]!.status,'failed');assert.equal((await run()).error,'RATE_LIMIT');assert.equal((messages.get(thread)??[]).length,0);
});
test('all pictured tag names remain existing-only and support Substance 3D product names',()=>{
 const names=['Blender','Unreal','Unity','Substance Designer','Substance Painter','Zbrush','3D Coat','Maya','Hardware','Models','Materials','Plugins','Tutorials','References','Workflow','Talks','Houdini','Article','Other'];
 const tags=names.map((name,n)=>({id:String(n),name}));assert.deepEqual(suggestResourceTags('Adobe Substance 3D Designer',tags),['3']);assert.deepEqual(suggestResourceTags('Adobe Substance 3D Painter',tags),['4']);assert.deepEqual(suggestResourceTags('SideFX Houdini pipeline tutorial',tags),['16','12','14']);
});
test('working links are freshly checked before creating a forum post and checks are saved',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();assert.deepEqual(checked,[]);await change('publish_all',{confirmation:'IMPORT'});await finish();assert.deepEqual(checked,['https://example.com/a']);assert.equal(sent.length,1);const a=(await items())[0]!;assert.equal(a.link_state,'working');assert.equal(a.link_http_status,200);assert.ok(a.link_checked_at);
});
test('broken and inconclusive links are not posted while later working links continue',async()=>{
 messages.set(source,[msg(1,'https://example.com/gone'),msg(2,'https://example.com/blocked'),msg(3,'https://example.com/good')]);await scan();checkHook=async url=>url.endsWith('gone')?{state:'broken',reason:'HTTP_404',httpStatus:404}:url.endsWith('blocked')?{state:'review',reason:'HTTP_RESTRICTED_OR_ERROR',httpStatus:403}:{state:'working',reason:'HTTP_OK',httpStatus:200};
 await change('publish_all',{confirmation:'IMPORT'});await finish();const all=await items();assert.equal(sent.length,1);assert.equal(sent[0]!.url,'https://example.com/good');assert.deepEqual(all.map(i=>i.status),['skipped','failed','sent']);assert.deepEqual(all.map(i=>i.error),['LINK_BROKEN','LINK_REVIEW',null]);assert.deepEqual(all.map(i=>i.link_state),['broken','review','working']);assert.equal((await run()).phase,'completed');assert.equal((await run()).paused,false);
 const html=await(await request()).text();assert.doesNotMatch(html,/skipped — broken link/);const allHtml=await(await request('/resource-import?filter=all')).text();assert.match(allHtml,/skipped — broken link/);assert.match(html,/held — link needs review/);assert.match(allHtml,/HTTP 404/);assert.match(html,/Save and approve/);
});
test('checker exceptions or malformed success never grant permission to post',async()=>{
 messages.set(source,[msg(1,'https://example.com/a'),msg(2,'https://example.com/b')]);await scan();checkHook=async url=>{if(url.endsWith('a'))throw Error('secret');return {state:'working',reason:'HTTP_OK',httpStatus:null};};await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,0);assert.ok((await items()).every(i=>i.error==='LINK_REVIEW'));assert.doesNotMatch(JSON.stringify(await items()),/secret/);
});
test('pause during a network check preserves approval and blocks posting until another fresh check',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();
 checkHook=async()=>{await change('pause');return {state:'working',reason:'HTTP_OK',httpStatus:200};};await tick();assert.equal(sent.length,0);assert.equal((await items())[0]!.status,'approved');assert.equal((await items())[0]!.link_state,'unchecked');
 checkHook=async()=>({state:'broken',reason:'HTTP_410',httpStatus:410});await change('resume');await finish();assert.equal(sent.length,0);assert.equal(checked.length,2);assert.equal((await items())[0]!.error,'LINK_BROKEN');
});
test('staff revocation during a network check blocks the Discord create call',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();checkHook=async()=>{roles=[mod];return {state:'working',reason:'HTTP_OK',httpStatus:200};};await tick();assert.equal(sent.length,0);assert.equal((await run()).paused,true);assert.equal((await run()).error,'STAFF_REQUIRED');
});
test('a held link needs explicit item approval to retry; bulk publish cannot override checks',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();checkHook=async()=>({state:'review',reason:'HTTP_RESTRICTED_OR_ERROR',httpStatus:403});await change('publish_all',{confirmation:'IMPORT'});await finish();await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(checked.length,1);assert.equal(sent.length,0);
 const a=(await items())[0]!;await change('edit',{itemId:a.id,itemRevision:a.revision,title:a.title,tags:a.tags});checkHook=undefined;await change('publish',{confirmation:'IMPORT'});await finish();assert.equal(checked.length,2);assert.equal(sent.length,1);assert.equal((await items())[0]!.link_state,'working');
});
test('link-check audit failure rolls back saved result and cannot send a forum post',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();failSql='RESOURCE_IMPORT_LINK_CHECK';await tick();failSql=null;assert.equal(sent.length,0);assert.equal((await items())[0]!.link_state,'unchecked');assert.equal((await items())[0]!.status,'approved');assert.equal((await run()).paused,true);
});
test('resuming a partially posted import preserves all 234 sent rows and only checks remaining approvals',async()=>{
 messages.set(source,[msg(1,'https://example.com/remaining')]);await scan();
 await query(`INSERT INTO resource_import_items(guild_id,import_id,id,url_key,url,source_message,author_name,author_username,author_id,source_text,source_date,title,status,thread_id)
 SELECT $1,$2,md5('old-post-'||n)::uuid,repeat('a',56)||lpad(n::text,8,'0'),'https://example.com/sent/'||n,'500000000000000001','Artist','artist',$3,'Original','2026-12-07T00:00:00Z','Existing','sent',$4 FROM generate_series(1,234) n`,[guild,id,human,thread]);
 await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();await change('pause');const revision=(await run()).revision;await tick();assert.equal((await run()).paused,true);assert.equal((await run()).revision,revision);assert.equal(checked.length,0);
 await change('resume');await finish();assert.deepEqual(checked,['https://example.com/remaining']);assert.equal(sent.length,1);assert.equal((await items()).filter(i=>i.status==='sent').length,235);assert.equal((await items()).filter(i=>i.link_state==='unchecked').length,234);
});
test('automatically skipped broken links stay excluded from review and future bulk publications',async()=>{
 messages.set(source,[msg(1,'https://example.com/gone')]);await scan();checkHook=async()=>({state:'broken',reason:'HTTP_404',httpStatus:404});await change('publish_all',{confirmation:'IMPORT'});await finish();const a=(await items())[0]!;assert.equal(a.status,'skipped');await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(checked.length,1);assert.equal(sent.length,0);assert.equal((await items())[0]!.status,'skipped');await assert.rejects(change('edit',{itemId:a.id,itemRevision:a.revision,title:a.title,tags:a.tags}),/STALE/);
 const review=await(await request()).text(),all=await(await request('/resource-import?filter=all')).text();assert.doesNotMatch(review,/skipped — broken link/);assert.match(all,/skipped — broken link/);assert.match(all,/HTTP 404/);
});
async function prepareCleanup(){messages.set(source,[msg(1,'https://example.com/a'),msg(2,'https://example.com/b')]);await scan();await change('publish_all',{confirmation:'IMPORT'});await finish();await change('pause');}
async function cleanupFinish(){for(let n=0;n<10&&(await run()).cleanup_active;n++)await tick();}
test('off-source approvals are skipped automatically without publishing or review',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();checkHook=async()=>({state:'broken',reason:'OFF_SOURCE_REDIRECT',httpStatus:302});await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,0);const a=(await items())[0]!;assert.equal(a.status,'skipped');assert.equal(a.error,'LINK_SOURCE');assert.doesNotMatch(await(await request()).text(),/skipped — off-source redirect/);
});
test('cleanup removes only confirmed off-source sent posts and preserves good posts and source history',async()=>{
 await prepareCleanup();const original=(await items()).map(i=>i.source_text);const removed:string[]=[];deps.removeImported=async(r,item,current)=>{assert.equal(tx,false);assert.equal(await current(),true);assert.equal(r.guild_id,guild);removed.push(item.id);return 'removed';};checkHook=async url=>url.endsWith('a')?{state:'broken',reason:'OFF_SOURCE_REDIRECT',httpStatus:302}:{state:'working',reason:'HTTP_OK',httpStatus:200};
 await change('cleanup');await cleanupFinish();const all=await items();assert.deepEqual(removed,[all[0]!.id]);assert.deepEqual(all.map(i=>i.status),['skipped','sent']);assert.deepEqual(all.map(i=>i.cleanup_state),['removed','kept']);assert.deepEqual(all.map(i=>i.source_text),original);assert.equal((await run()).paused,true);assert.equal((await run()).cleanup_active,false);assert.equal(sent.length,2);assert.equal((await query('SELECT * FROM resource_import_links WHERE marker=$1',[all[0]!.id])).rows.length,0);
});
test('cleanup preserves dead links, inconclusive responses and checker errors without deleting them',async()=>{
 await prepareCleanup();let removes=0;deps.removeImported=async()=>{removes++;return 'removed';};checkHook=async url=>{if(url.endsWith('a'))return {state:'broken',reason:'HTTP_404',httpStatus:404};throw Error('network');};await change('cleanup');await cleanupFinish();assert.equal(removes,0);assert.ok((await items()).every(i=>i.status==='sent'&&i.cleanup_state==='held'));
});
test('cleanup requires a paused completed scan and current full access',async()=>{
 deps.removeImported=async()=> 'removed';messages.set(source,[msg(1,'https://example.com/a')]);await scan();await assert.rejects(change('cleanup'),/CLEANUP_PAUSE/);await change('pause');roles=[mod];await assert.rejects(change('cleanup'),/ADMIN_REQUIRED/);roles=[admin];await change('cleanup');await assert.rejects(change('resume'),/BUSY/);await assert.rejects(change('publish_all',{confirmation:'IMPORT'}),/BUSY/);await change('pause');assert.equal((await run()).cleanup_active,false);
});
test('pause during cleanup check blocks deletion and leaves publication paused',async()=>{
 await prepareCleanup();let removed=0;deps.removeImported=async()=>{removed++;return 'removed';};await change('cleanup');checkHook=async()=>{await change('pause');return {state:'broken',reason:'OFF_SOURCE_REDIRECT',httpStatus:302};};await tick();assert.equal(removed,0);assert.equal((await run()).cleanup_active,false);assert.ok((await items()).every(i=>i.status==='sent'));
});
test('cleanup audit failure prevents a deletion and rolls back its claim',async()=>{
 await prepareCleanup();let removed=0;deps.removeImported=async()=>{removed++;return 'removed';};checkHook=async()=>({state:'broken',reason:'OFF_SOURCE_REDIRECT',httpStatus:302});await change('cleanup');failSql='RESOURCE_IMPORT_CLEANUP_CHECK';await tick();failSql=null;assert.equal(removed,0);assert.equal((await run()).cleanup_active,false);assert.ok((await items()).every(i=>i.status==='sent'&&i.cleanup_state==='pending'));
});
test('lost cleanup outcome retries only the recorded thread and reconciles its absence',async()=>{
 await prepareCleanup();let calls=0;deps.removeImported=async(_r,item)=>{assert.equal(item.id,(await items())[0]!.id);calls++;return calls===1?'removed':'missing';};checkHook=async url=>url.endsWith('a')?{state:'broken',reason:'OFF_SOURCE_REDIRECT',httpStatus:302}:{state:'working',reason:'HTTP_OK',httpStatus:200};await change('cleanup');failSql='RESOURCE_IMPORT_CLEANUP_RESULT';await tick();failSql=null;assert.equal((await items())[0]!.cleanup_state,'removing');checkHook=async()=>({state:'working',reason:'HTTP_OK',httpStatus:200});await change('cleanup');await cleanupFinish();assert.equal(calls,2);assert.equal((await items())[0]!.cleanup_state,'removed');assert.equal(sent.length,2);
});
test('unverified ownership, conversations and deletion failures are preserved',async()=>{
 await prepareCleanup();deps.removeImported=async(_r,item)=>{throw new ResourceImportError(item.url.endsWith('a')?'CLEANUP_OWNERSHIP':'CLEANUP_REPLIES');};checkHook=async()=>({state:'broken',reason:'OFF_SOURCE_REDIRECT',httpStatus:302});await change('cleanup');await cleanupFinish();assert.ok((await items()).every(i=>i.status==='sent'&&i.cleanup_state==='failed'));assert.equal(sent.length,2);
});
test('cleanup HTTP uses normal origin/proof protection and reports progress without starting publication',async()=>{
 await prepareCleanup();deps.removeImported=async()=> 'removed';const r=await run();const fields={action:'cleanup',revision:String(r.revision),csrf:formProof(token,`resource-import:${id}:${r.revision}::`)};assert.equal((await post(form(fields),'https://evil.example')).status,403);assert.equal((await post(form({...fields,csrf:'wrong'}))).status,403);assert.equal((await post(form(fields))).status,303);assert.equal((await run()).paused,true);assert.equal((await run()).cleanup_active,true);const html=await(await request()).text();assert.match(html,/checking sent posts/);assert.match(html,/Sent-post cleanup: pending: 2/);
});
test('Discord cleanup checks thread guild, parent, bot ownership, marker, content, replies and pause immediately before delete',async()=>{
 await prepareCleanup();const r=await run(),item=(await items())[0]!;let condition='good',deletes=0;
 const starter=()=>({...msg(1,item.url),id:thread,channel_id:thread,author:{id:bot,username:'Maru',bot:true},embeds:[{footer:{text:importMarker(condition==='marker'?randomUUID():item.id)}}],content:condition==='content'?'changed':item.url});
 const rest:any={post:async()=>{},get:async(route:string)=>{
  if(condition==='missing')throw {code:10003};
  if(route.endsWith('/messages/'+thread)){const m=starter();if(condition==='author')m.author.id=human;return m;}
  if(route.endsWith('/messages'))return condition==='replies'?[starter(),msg(2,'reply',{channel_id:thread})]:[starter()];
  return {id:thread,guild_id:condition==='guild'?other:guild,parent_id:condition==='parent'?source:forum,type:condition==='type'?ChannelType.GuildText:ChannelType.PublicThread,owner_id:condition==='owner'?human:bot};
 },delete:async(route:string)=>{assert.equal(route,`/channels/${thread}`);deletes++;}};
 const adapter=resourceImportDependencies({user:{id:bot}} as any,guild,'secret',rest);
 for(const bad of ['guild','parent','type','owner','author','marker','content','replies']){condition=bad;await assert.rejects(adapter.removeImported!(r,item,async()=>true));assert.equal(deletes,0);}
 condition='good';assert.equal(await adapter.removeImported!(r,item,async()=>true,false),'kept');assert.equal(deletes,0);await assert.rejects(adapter.removeImported!(r,item,async()=>false),/PAUSED/);assert.equal(deletes,0);
 assert.equal(await adapter.removeImported!(r,item,async()=>true),'removed');assert.equal(deletes,1);
 condition='missing';assert.equal(await adapter.removeImported!(r,item,async()=>true),'missing');assert.equal(deletes,1);
 await assert.rejects(adapter.removeImported!(r,{...item,guild_id:other},async()=>true),/THREAD_SCOPE/);
});
test('cleanup refuses a lost staff grant at the last delete gate and cannot reach another guild',async()=>{
 await prepareCleanup();let calls=0;deps.removeImported=async(_r,_item,current)=>{roles=[mod];assert.equal(await current(),false);throw new ResourceImportError('PAUSED');};checkHook=async()=>({state:'broken',reason:'OFF_SOURCE_REDIRECT',httpStatus:302});await change('cleanup');await tick();assert.ok((await items()).every(i=>i.status==='sent'));
 roles=[admin];await assert.rejects(changeResourceImport(pool,input({guildId:other,action:'cleanup',revision:(await run()).revision})),/SESSION_EXPIRED/);
});
async function recoverFinish(){for(let n=0;n<10&&(await run()).recovery_active;n++)await tick();}
async function prepareRecovery(){await prepareCleanup();const a=(await items())[0]!;await query("UPDATE resource_import_items SET status='skipped',error='LINK_SOURCE',cleanup_state='removed',cleanup_reason='OFF_SOURCE_REDIRECT' WHERE guild_id=$1 AND id=$2",[guild,a.id]);return a;}
test('source recovery queues a valid removed post without sending or deleting while paused',async()=>{
 const a=await prepareRecovery();const before=sent.length;let deletes=0;deps.removeImported=async()=>{deletes++;return 'removed';};await change('recover');await recoverFinish();const restored=(await items()).find(i=>i.id===a.id)!;assert.equal(restored.status,'approved');assert.equal(restored.recovery_state,'ready');assert.equal(restored.thread_id,null);assert.equal(restored.source_text,a.source_text);assert.equal(restored.title,a.title);assert.deepEqual(restored.tags,a.tags);assert.equal(restored.cleanup_state,'unchecked');assert.equal(restored.error,null);assert.equal(restored.link_state,'working');assert.equal(deletes,0);assert.equal(sent.length,before);assert.equal((await run()).paused,true);
});
test('recovered posts require publication duplicate reindex and do not recreate an existing forum post',async()=>{
 const a=await prepareRecovery();await change('recover');await recoverFinish();const before=sent.length;await change('publish',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,before);assert.equal((await items()).find(i=>i.id===a.id)!.status,'sent');
});
test('a recovered missing post publishes once after explicit publication and gets a fresh check',async()=>{
 const a=await prepareRecovery();messages.set(thread,(messages.get(thread)??[]).filter(m=>m.content!==a.url));await change('recover');await recoverFinish();const before=sent.length,n=checked.length;await change('publish',{confirmation:'IMPORT'});await finish();assert.equal(sent.length,before+1);assert.equal(checked.length,n+1);assert.equal((await items()).find(i=>i.id===a.id)!.status,'sent');
});
test('recovery preserves valid already sent cleanup failures without reposting or deleting them',async()=>{
 await prepareCleanup();deps.removeImported=async(_run,_item,current,allow)=>{assert.equal(allow,false);assert.equal(await current(),false);return 'kept';};await query("UPDATE resource_import_items SET cleanup_state='failed',cleanup_reason='CLEANUP_FAILED' WHERE guild_id=$1 AND import_id=$2",[guild,id]);const original=(await items()).map(i=>i.thread_id);await change('recover');await recoverFinish();assert.ok((await items()).every(i=>i.status==='sent'&&i.cleanup_state==='kept'&&i.recovery_state==='kept'));assert.deepEqual((await items()).map(i=>i.thread_id),original);assert.equal(sent.length,2);
});
test('recovery leaves truly off-source and unverified links skipped and cannot override manual skips',async()=>{
 const a=await prepareRecovery();const b=(await items()).find(i=>i.id!==a.id)!;await query("UPDATE resource_import_items SET status='skipped',error=NULL WHERE guild_id=$1 AND id=$2",[guild,b.id]);checkHook=async()=>({state:'broken',reason:'OFF_SOURCE_REDIRECT',httpStatus:302});const n=checked.length;await change('recover');await recoverFinish();assert.equal(checked.length,n+1);const all=await items();assert.equal(all.find(i=>i.id===a.id)!.recovery_state,'held');assert.equal(all.find(i=>i.id===a.id)!.status,'skipped');assert.equal(all.find(i=>i.id===b.id)!.recovery_state,'unchecked');assert.equal(sent.length,2);
});
test('recovery requires pause and current full access and blocks simultaneous publication or cleanup',async()=>{
 await prepareRecovery();await change('resume');await assert.rejects(change('recover'),/CLEANUP_PAUSE/);await change('pause');roles=[mod];await assert.rejects(change('recover'),/ADMIN_REQUIRED/);roles=[admin];await change('recover');await assert.rejects(change('cleanup'),/BUSY/);await assert.rejects(change('publish',{confirmation:'IMPORT'}),/BUSY/);await assert.rejects(changeResourceImport(pool,input({guildId:other,action:'recover',revision:(await run()).revision})),/SESSION_EXPIRED/);
});
test('pause, staff revocation and audit failures during recovery cannot queue publication',async()=>{
 for(const mode of ['pause','staff','audit']){
  if((await query('SELECT * FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,id])).rows.length){await db.exec('TRUNCATE resource_imports CASCADE');messages=new Map();sent=[];roles=[admin];checkHook=undefined;}
  const a=await prepareRecovery();await change('recover');checkHook=async()=>{if(mode==='pause')await change('pause');if(mode==='staff')roles=[mod];return {state:'working',reason:'HTTP_OK',httpStatus:200};};if(mode==='audit')failSql='RESOURCE_IMPORT_SOURCE_RECOVERY';await tick();failSql=null;roles=[admin];assert.equal((await items()).find(i=>i.id===a.id)!.status,'skipped');assert.equal((await run()).paused,true);
 }
});
test('recovery HTTP validates origin and proof and renders queue progress',async()=>{
 await prepareRecovery();const r=await run(),fields={action:'recover',revision:String(r.revision),csrf:formProof(token,`resource-import:${id}:${r.revision}::`)};assert.equal((await post(form(fields),'https://evil.example')).status,403);assert.equal((await post(form({...fields,csrf:'wrong'}))).status,403);assert.equal((await post(form(fields))).status,303);const html=await(await request()).text();assert.match(html,/checking source recovery/);assert.match(html,/Source recovery: pending: 1/);assert.equal((await run()).paused,true);
});

test('recovery requeues a valid sent post whose earlier cleanup deletion was unconfirmed but is now missing',async()=>{
 await prepareCleanup();const a=(await items())[0]!;await query("UPDATE resource_import_items SET cleanup_state='failed',cleanup_reason='CLEANUP_FAILED' WHERE guild_id=$1 AND id=$2",[guild,a.id]);let reads=0;deps.removeImported=async(_run,item,current,allow)=>{assert.equal(item.id,a.id);assert.equal(allow,false);assert.equal(await current(),false);reads++;return 'missing';};await change('recover');await recoverFinish();assert.equal(reads,1);const recovered=(await items()).find(i=>i.id===a.id)!;assert.equal(recovered.status,'approved');assert.equal(recovered.recovery_state,'ready');assert.equal(recovered.thread_id,null);assert.equal(sent.length,2);
});
async function titlesFinish(){for(let n=0;n<12&&(await run()).title_refresh_active;n++)await tick();}
test('fresh page titles correct approved but unpublished links immediately before sending',async()=>{
 const url='https://cubebrush.co/pavlovich/products/ejf2tq';messages.set(source,[msg(1,url)]);await scan();assert.equal((await items())[0]!.title,'ejf2tq');checkHook=async()=>({state:'working',reason:'HTTP_OK',httpStatus:200,title:"ZBrush 4R8 What's New!"});await change('publish_all',{confirmation:'IMPORT'});await finish();assert.equal(sent[0]!.title,"ZBrush 4R8 What's New!");assert.equal((await items())[0]!.title,"ZBrush 4R8 What's New!");
});
test('Maru manual title edits are preserved by refresh and by future publication',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();const a=(await items())[0]!;await change('edit',{itemId:a.id,itemRevision:a.revision,title:'My curated resource title',tags:a.tags});assert.equal((await items())[0]!.title_manual,true);await change('pause');let reads=0;deps.readTitle=async()=>{reads++;return {state:'working',reason:'HTTP_OK',httpStatus:200,title:'Website title'};};await change('titles');await titlesFinish();assert.equal(reads,0);checkHook=async()=>({state:'working',reason:'HTTP_OK',httpStatus:200,title:'Website title'});await change('publish',{confirmation:'IMPORT'});await finish();assert.equal(sent[0]!.title,'My curated resource title');
});
test('title refresh updates both sent and unpublished rows without posting duplicates or changing tags',async()=>{
 const a=await prepareRecovery();await query("UPDATE resource_import_items SET status='approved',error=NULL,cleanup_state='unchecked' WHERE guild_id=$1 AND id=$2",[guild,a.id]);const b=(await items()).find(i=>i.id!==a.id)!,originalTags=(await items()).map(i=>[...i.tags]);const renamed:string[]=[];deps.readTitle=async url=>({state:'working',reason:'HTTP_OK',httpStatus:200,title:url.endsWith('a')?'Unpublished corrected title':'Published corrected title'});deps.renameImported=async(_r,item,title,current)=>{assert.equal(await current(),true);assert.equal(item.id,b.id);renamed.push(title);return {state:'updated'};};await change('titles');await titlesFinish();const all=await items();assert.equal(all.find(i=>i.id===a.id)!.title,'Unpublished corrected title');assert.equal(all.find(i=>i.id===b.id)!.title,'Published corrected title');assert.deepEqual(renamed,['Published corrected title']);assert.equal(sent.length,2);assert.deepEqual(all.map(i=>i.tags),originalTags);assert.equal(all.find(i=>i.id===b.id)!.thread_id,b.thread_id);assert.equal((await run()).paused,true);
});
test('title refresh preserves current titles when metadata is missing, blocked or an error',async()=>{
 await prepareCleanup();const originals=(await items()).map(i=>i.title);deps.readTitle=async url=>{if(url.endsWith('a'))throw Error('network');return {state:'review',reason:'HTTP_RESTRICTED_OR_ERROR',httpStatus:403,title:'Access denied'};};let writes=0;deps.renameImported=async()=>{writes++;return {state:'updated'};};await change('titles');await titlesFinish();assert.equal(writes,0);assert.deepEqual((await items()).map(i=>i.title),originals);assert.ok((await items()).every(i=>i.title_job_state==='unavailable'));
});
test('a title changed directly in Discord is synced and protected rather than overwritten',async()=>{
 await prepareCleanup();deps.readTitle=async()=>({state:'working',reason:'HTTP_OK',httpStatus:200,title:'Page title'});deps.renameImported=async()=>({state:'manual',title:'Staff curated title in Discord'});await change('titles');await titlesFinish();assert.ok((await items()).every(i=>i.title_manual&&i.title==='Staff curated title in Discord'&&i.title_job_state==='manual'));await change('titles');await titlesFinish();assert.equal(sent.length,2);
});
test('title refresh audits before any external rename and cannot run after pause during metadata lookup',async()=>{
 await prepareCleanup();let writes=0;deps.renameImported=async()=>{writes++;return {state:'updated'};};deps.readTitle=async()=>{await change('pause');return {state:'working',reason:'HTTP_OK',httpStatus:200,title:'New'};};await change('titles');await tick();assert.equal(writes,0);assert.equal((await run()).title_refresh_active,false);
 deps.readTitle=async()=>({state:'working',reason:'HTTP_OK',httpStatus:200,title:'New'});await change('titles');failSql='RESOURCE_IMPORT_TITLE_CHECK';await tick();failSql=null;assert.equal(writes,0);assert.equal((await run()).title_refresh_active,false);assert.ok((await items()).every(i=>i.title_job_state==='pending'));
});
test('a rename whose outcome audit fails resumes against the same title without repeating a completed patch',async()=>{
 await prepareCleanup();const a=(await items())[0]!;await query('UPDATE resource_import_items SET title_manual=TRUE WHERE guild_id=$1 AND id<>$2',[guild,a.id]);let external=a.title,patches=0;deps.readTitle=async()=>({state:'working',reason:'HTTP_OK',httpStatus:200,title:'Corrected page title'});deps.renameImported=async(_r,item,title)=>{assert.equal(item.id,a.id);if(external===title)return {state:'unchanged'};external=title;patches++;return {state:'updated'};};await change('titles');failSql='RESOURCE_IMPORT_TITLE_RESULT';await tick();failSql=null;assert.equal((await items())[0]!.title_job_state,'sending');assert.equal(patches,1);await change('titles');await titlesFinish();assert.equal(patches,1);assert.equal((await items())[0]!.title,'Corrected page title');assert.equal((await items())[0]!.title_job_state,'unchanged');assert.equal(sent.length,2);
});
test('title refresh requires pause/full access, isolates guilds and rejects concurrent publication',async()=>{
 await prepareCleanup();await change('resume');await assert.rejects(change('titles'),/CLEANUP_PAUSE/);await change('pause');roles=[mod];await assert.rejects(change('titles'),/ADMIN_REQUIRED/);roles=[admin];await change('titles');await assert.rejects(change('recover'),/BUSY/);await assert.rejects(change('publish',{confirmation:'IMPORT'}),/BUSY/);await assert.rejects(changeResourceImport(pool,input({guildId:other,action:'titles',revision:(await run()).revision})),/SESSION_EXPIRED/);
});
test('title refresh HTTP checks origin and proof and shows progress',async()=>{
 await prepareCleanup();const r=await run(),fields={action:'titles',revision:String(r.revision),csrf:formProof(token,`resource-import:${id}:${r.revision}::`)};assert.equal((await post(form(fields),'https://evil.example')).status,403);assert.equal((await post(form({...fields,csrf:'wrong'}))).status,403);assert.equal((await post(form(fields))).status,303);const html=await(await request()).text();assert.match(html,/refreshing titles/);assert.match(html,/Title refresh: pending: 2/);assert.equal(sent.length,2);
});
test('Discord renames the recorded imported thread in place using only name, preserving replies and attachments',async()=>{
 await prepareCleanup();const r=await run(),item=(await items())[0]!;let name=item.title,condition='good',writes=0;const updated='ZBrush 4R8 What\'s New!';
 const channel=()=>({id:thread,guild_id:condition==='guild'?other:guild,parent_id:condition==='parent'?source:forum,type:ChannelType.PublicThread,owner_id:condition==='owner'?human:bot,name});
 const rest:any={post:async()=>{throw Error('No post creation');},get:async(route:string)=>{if(condition==='missing')throw {code:10003};if(route.endsWith('/messages/'+thread))return {...msg(1,item.url),id:thread,channel_id:thread,author:{id:condition==='author'?human:bot,username:'Maru',bot:true},embeds:[{footer:{text:condition==='marker'?'foreign':importMarker(item.id)}}]};return channel();},patch:async(route:string,options:any)=>{assert.equal(route,`/channels/${thread}`);assert.deepEqual(options.body,{name:updated});writes++;name=options.body.name;return channel();}};
 const adapter=resourceImportDependencies({user:{id:bot}} as any,guild,'secret',rest);
 for(const bad of ['guild','parent','owner','author','marker']){condition=bad;await assert.rejects(adapter.renameImported!(r,item,updated,async()=>true));assert.equal(writes,0);}
 condition='good';await assert.rejects(adapter.renameImported!(r,item,updated,async()=>false),/PAUSED/);assert.equal(writes,0);assert.equal((await adapter.renameImported!(r,item,updated,async()=>true)).state,'updated');assert.equal(writes,1);assert.equal((await adapter.renameImported!(r,item,updated,async()=>true)).state,'unchanged');assert.equal(writes,1);name='Manual Discord edit';assert.equal((await adapter.renameImported!(r,item,updated,async()=>true)).state,'manual');assert.equal(writes,1);condition='missing';assert.equal((await adapter.renameImported!(r,item,updated,async()=>true)).state,'missing');
});
test('migration preserves historical manually reviewed titles using guild-bound edit audits',async()=>{
 const isolated=new PGlite();try{
  await isolated.exec('CREATE TABLE resource_imports(id UUID);CREATE TABLE resource_import_items(id UUID,guild_id TEXT,title TEXT);CREATE TABLE audit_events(guild_id TEXT,event_type TEXT,details JSONB);');const a=randomUUID(),b=randomUUID();await isolated.query('INSERT INTO resource_import_items VALUES($1,$3,\'Curated title\'),($2,$3,\'Automatic title\')',[a,b,guild]);await isolated.query("INSERT INTO audit_events VALUES($1,'RESOURCE_IMPORT_CHANGED',$2::jsonb),($3,'RESOURCE_IMPORT_CHANGED',$4::jsonb)",[guild,JSON.stringify({action:'edit',item_id:a}),other,JSON.stringify({action:'edit',item_id:b})]);await isolated.exec(await readFile(new URL('../migrations/036_resource_titles.sql',import.meta.url),'utf8'));const result=await isolated.query<{id:string;title_manual:boolean}>('SELECT id,title_manual FROM resource_import_items');assert.equal(result.rows.find(i=>i.id===a)!.title_manual,true);assert.equal(result.rows.find(i=>i.id===b)!.title_manual,false);
 }finally{await isolated.close();}
});
test('staff revoked during metadata lookup cannot change unpublished titles',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('pause');const old=(await items())[0]!.title;deps.readTitle=async()=>{roles=[mod];return {state:'working',reason:'HTTP_OK',httpStatus:200,title:'Should not be written'};};await change('titles');await tick();assert.equal((await items())[0]!.title,old);assert.equal((await run()).title_refresh_active,false);assert.equal((await run()).error,'STAFF_REQUIRED');assert.equal(sent.length,0);
});
const limited=()=>new RateLimitError({global:false,hash:'fake',limit:1,majorParameter:guild,method:'GET',retryAfter:70000,timeToReset:60000,sublimitTimeout:0,route:'/private-route',url:'https://secret.invalid/?token=never-log-this',scope:'user'});
async function prepareTitles(){messages.set(source,[msg(1,'https://example.com/a'),msg(2,'https://example.com/b')]);await scan();await change('pause');deps.readTitle=async url=>({state:'working',reason:'HTTP_OK',httpStatus:200,title:'Corrected '+url.at(-1)});await change('titles');}
test('Resume continues saved pending titles without resetting completed items or starting publication',async()=>{
 await prepareTitles();await tick();assert.equal((await items())[0]!.title_job_state,'updated');await query("UPDATE resource_imports SET title_refresh_active=FALSE,resume_task=NULL,error='DISCORD_OR_DATABASE' WHERE guild_id=$1 AND id=$2",[guild,id]);const migration=await readFile(new URL('../migrations/037_resource_job_resume.sql',import.meta.url),'utf8');await db.exec(migration.slice(migration.indexOf('UPDATE resource_imports run')));assert.equal((await run()).resume_task,'titles');await change('resume');assert.equal((await run()).paused,true);assert.equal((await run()).title_refresh_active,true);assert.deepEqual((await items()).map(i=>i.title_job_state),['updated','pending']);await titlesFinish();assert.equal((await run()).paused,true);assert.equal((await run()).resume_task,null);assert.equal(sent.length,0);
});
test('Discord rate limits retry the saved title task after the provider delay, then clear the retry state',async()=>{
 await prepareTitles();inspectHook=async()=>{throw limited();};const logs:string[]=[],old=console.error;console.error=(value)=>logs.push(String(value));try{await tick();}finally{console.error=old;}const r=await run();assert.equal(r.paused,true);assert.equal(r.title_refresh_active,true);assert.equal(r.resume_task,'titles');assert.equal(r.retry_attempts,1);assert.equal(r.error,'DISCORD_RATE_LIMIT');const wait=(await query('SELECT EXTRACT(EPOCH FROM next_at-NOW()) AS seconds FROM resource_imports WHERE guild_id=$1 AND id=$2',[guild,id])).rows[0] as {seconds:number};assert.ok(Number(wait.seconds)>60);assert.match(logs.join('\n'),/stage=channel-inspection; code=DISCORD_RATE_LIMIT/);assert.doesNotMatch(logs.join('\n'),/secret|never-log|private-route/);assert.equal(sent.length,0);inspectHook=undefined;await tick();assert.equal((await run()).retry_attempts,0);assert.equal((await run()).error,null);await titlesFinish();assert.equal((await run()).paused,true);
});
test('three temporary retries are bounded, then Resume preserves the same queue and resets the budget',async()=>{
 await prepareTitles();inspectHook=async()=>{throw {code:'57014'};};for(let n=0;n<4;n++)await tick();const r=await run();assert.equal(r.title_refresh_active,false);assert.equal(r.resume_task,'titles');assert.equal(r.retry_attempts,4);assert.equal(r.error,'DATABASE_TIMEOUT');assert.ok((await items()).every(i=>i.title_job_state==='pending'));inspectHook=undefined;await change('resume');assert.equal((await run()).paused,true);assert.equal((await run()).title_refresh_active,true);assert.equal((await run()).retry_attempts,0);await titlesFinish();assert.equal(sent.length,0);
});
test('permission and unexpected errors stop without automatic retries and retain the title task',async()=>{
 await prepareTitles();inspectHook=async()=>{throw {code:50013};};await tick();assert.equal((await run()).title_refresh_active,false);assert.equal((await run()).resume_task,'titles');assert.equal((await run()).error,'PERMISSIONS');inspectHook=async()=>{throw Error('secret unexpected body');};await change('resume');await tick();assert.equal((await run()).title_refresh_active,false);assert.equal((await run()).error,'WORKER_ERROR');assert.equal(sent.length,0);
});
test('Pause during a retryable failure wins over retry scheduling',async()=>{
 await prepareTitles();inspectHook=async()=>{inspectHook=undefined;await change('pause');throw limited();};await tick();assert.equal((await run()).title_refresh_active,false);assert.equal((await run()).resume_task,'titles');assert.equal((await run()).retry_attempts,0);assert.equal((await run()).paused,true);await stepResourceImport(pool,guild,deps);assert.ok((await items()).every(i=>i.title_job_state==='pending'));assert.equal(sent.length,0);
});
test('Resume restores cleanup or recovery mode while keeping publication paused',async()=>{
 await prepareCleanup();deps.removeImported=async()=> 'removed';await change('cleanup');await change('pause');assert.equal((await run()).resume_task,'cleanup');await change('resume');assert.equal((await run()).cleanup_active,true);assert.equal((await run()).paused,true);checkHook=async()=>({state:'working',reason:'HTTP_OK',httpStatus:200});await cleanupFinish();assert.equal((await run()).resume_task,null);await change('recover');await change('pause');assert.equal((await run()).resume_task,'recovery');await change('resume');assert.equal((await run()).recovery_active,true);assert.equal((await run()).paused,true);await recoverFinish();assert.equal((await run()).resume_task,null);assert.equal(sent.length,2);
});
test('publication errors never receive automatic retry or a background mode',async()=>{
 messages.set(source,[msg(1,'https://example.com/a')]);await scan();await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='publishing')await tick();inspectHook=async()=>{throw limited();};await tick();assert.equal((await run()).paused,true);assert.equal((await run()).resume_task,null);assert.equal((await run()).error,'DISCORD_RATE_LIMIT');inspectHook=undefined;await stepResourceImport(pool,guild,deps);assert.equal(sent.length,0);
});
test('an interrupted title PATCH retries the same thread after reading its state, without a second completed write',async()=>{
 await prepareCleanup();const a=(await items())[0]!;await query('UPDATE resource_import_items SET title_manual=TRUE WHERE guild_id=$1 AND id<>$2',[guild,a.id]);let name=a.title,writes=0;deps.readTitle=async()=>({state:'working',reason:'HTTP_OK',httpStatus:200,title:'Current title'});deps.renameImported=async(_r,item,title)=>{assert.equal(item.id,a.id);if(name===title)return {state:'unchanged'};name=title;writes++;throw {code:'ECONNRESET'};};await change('titles');await tick();assert.equal((await run()).title_refresh_active,true);assert.equal((await items())[0]!.title_job_state,'sending');assert.equal(writes,1);await tick();await titlesFinish();assert.equal(writes,1);assert.equal((await items())[0]!.title,'Current title');assert.equal((await run()).paused,true);assert.equal(sent.length,2);
});
test('failure categories identify recoverable services and database schema problems without raw payloads',()=>{
 for(const [error,code,retry] of [[{code:'55P03'},'DATABASE_BUSY',true],[{code:'08006'},'DATABASE_CONNECTION',true],[Error('timeout exceeded when trying to connect'),'DATABASE_CONNECTION',true],[Error('Query read timeout'),'DATABASE_TIMEOUT',true],[{status:503},'SERVICE_TEMPORARY',true],[{code:42703},'DATABASE_SCHEMA',false],[{code:50035},'DISCORD_INVALID_REQUEST',false],[{code:10003},'DISCORD_CHANNEL_UNAVAILABLE',false],[Error('postgres://user:secret@db'),'WORKER_ERROR',false]] as const){const result=resourceFailure(error);assert.equal(result.code,code);assert.equal(result.retryable,retry);assert.doesNotMatch(JSON.stringify(result),/secret|postgres/);}
});
test('migration identifies the stopped 5532-title queue without activating it or changing 249 completed results',async()=>{
 const isolated=new PGlite();try{
  await isolated.exec("CREATE TABLE resource_imports(guild_id TEXT,id UUID,paused BOOLEAN);CREATE TABLE resource_import_items(guild_id TEXT,import_id UUID,title_manual BOOLEAN,status TEXT,title_job_state TEXT,cleanup_state TEXT,recovery_state TEXT);");await isolated.query('INSERT INTO resource_imports VALUES($1,$2,TRUE),($3,$2,TRUE)',[guild,id,other]);await isolated.query("INSERT INTO resource_import_items SELECT $1,$2,FALSE,'approved',CASE WHEN n<=5532 THEN 'pending' WHEN n<=5626 THEN 'unchanged' WHEN n<=5632 THEN 'missing' WHEN n<=5773 THEN 'unavailable' ELSE 'manual' END,'unchecked','unchecked' FROM generate_series(1,5781) n",[guild,id]);await isolated.exec(await readFile(new URL('../migrations/037_resource_job_resume.sql',import.meta.url),'utf8'));const runs=(await isolated.query<{guild_id:string;paused:boolean;resume_task:string|null}>('SELECT * FROM resource_imports')).rows;assert.equal(runs.find(r=>r.guild_id===guild)!.resume_task,'titles');assert.equal(runs.find(r=>r.guild_id===other)!.resume_task,null);assert.ok(runs.every(r=>r.paused));const counts=(await isolated.query<{title_job_state:string;n:number}>('SELECT title_job_state,COUNT(*)::int AS n FROM resource_import_items GROUP BY title_job_state')).rows;assert.equal(counts.find(c=>c.title_job_state==='pending')!.n,5532);assert.equal(counts.filter(c=>c.title_job_state!=='pending').reduce((n,c)=>n+c.n,0),249);
 }finally{await isolated.close();}
});
test('HTTP names the saved task and Resume cannot accidentally unpause publication',async()=>{
 await prepareTitles();await change('pause');const html=await(await request()).text();assert.match(html,/Resume title refresh/);const r=await run();const response=await post(form({action:'resume',revision:String(r.revision),csrf:formProof(token,`resource-import:${id}:${r.revision}::`)}));assert.equal(response.status,303);assert.equal((await run()).paused,true);assert.equal((await run()).title_refresh_active,true);assert.equal(sent.length,0);
});

async function prepareForumRead(){
 messages.set(source,[msg(1,'https://example.com/resource')]);await scan();active=[thread];messages.set(thread,[msg(90,'https://example.com/existing',{channel_id:thread})]);await change('publish_all',{confirmation:'IMPORT'});while((await run()).phase!=='forum-messages')await tick();
}
test('forum rate limits wait durably without pausing, losing the cursor, or sending posts',async()=>{
 await prepareForumRead();await tick();const before=(await query('SELECT before_id FROM resource_import_threads')).rows[0]!.before_id;assert.ok(before);const revision=(await run()).revision;readHook=async()=>{throw limited();};await tick();let r=await run();assert.equal(r.paused,false);assert.equal(r.publishing,true);assert.equal(r.error,'DISCORD_RATE_LIMIT');assert.equal(r.retry_attempts,1);assert.equal(r.revision,revision);assert.equal((await query('SELECT before_id FROM resource_import_threads')).rows[0]!.before_id,before);assert.equal(sent.length,0);
 const wait=(await query('SELECT EXTRACT(EPOCH FROM next_at-NOW()) AS seconds FROM resource_imports')).rows[0] as {seconds:number};assert.ok(Number(wait.seconds)>60);readHook=undefined;const readsBefore=reads.length;await stepResourceImport(pool,guild,deps);assert.equal(reads.length,readsBefore);assert.equal((await run()).error,'DISCORD_RATE_LIMIT');
 // A new worker invocation uses only persisted state, then advances the same page.
 await tick();r=await run();assert.equal(r.error,null);assert.equal(r.retry_attempts,0);assert.equal(reads.at(-1)!.before,before);assert.equal((await query('SELECT done FROM resource_import_threads')).rows[0]!.done,true);assert.equal(sent.length,0);await finish();assert.equal(sent.length,1);
});
test('repeated rate limits remain scheduled beyond three attempts and Pause stops retries',async()=>{
 await prepareForumRead();readHook=async()=>{throw limited();};for(let n=0;n<6;n++)await tick();assert.equal((await run()).paused,false);assert.equal((await run()).retry_attempts,4);assert.equal((await run()).error,'DISCORD_RATE_LIMIT');assert.equal(sent.length,0);await change('pause');readHook=undefined;const count=reads.length;await tick();assert.equal(reads.length,count);assert.equal((await run()).paused,true);await change('resume');await finish();assert.equal(sent.length,1);
});
test('manual Pause while a scan request fails wins over automatic retry scheduling',async()=>{
 await prepareForumRead();readHook=async()=>{readHook=undefined;await change('pause');throw limited();};await tick();assert.equal((await run()).paused,true);assert.equal((await run()).retry_attempts,0);assert.equal((await run()).error,null);const count=reads.length;await tick();assert.equal(reads.length,count);assert.equal(sent.length,0);
});
test('forum listing and source history reads retry and successful progress clears the budget',async()=>{
 await changeResourceImport(pool,input());inspectHook=async()=>{throw limited();};await tick();assert.equal((await run()).phase,'forum-list');assert.equal((await run()).paused,false);assert.equal((await run()).retry_attempts,1);inspectHook=undefined;await tick();assert.equal((await run()).retry_attempts,0);while((await run()).phase!=='source')await tick();messages.set(source,[msg(1,'https://example.com/a')]);readHook=async()=>{throw {status:429,rawError:{retry_after:125.5}};};await tick();assert.equal((await run()).paused,false);assert.equal((await run()).scanned,0);const wait=(await query('SELECT EXTRACT(EPOCH FROM next_at-NOW()) AS seconds FROM resource_imports')).rows[0] as {seconds:number};assert.ok(Number(wait.seconds)>120);readHook=undefined;await tick();assert.equal((await run()).retry_attempts,0);assert.equal((await run()).error,null);assert.equal((await run()).scanned,1);const pace=(await query('SELECT EXTRACT(EPOCH FROM next_at-NOW()) AS seconds FROM resource_imports')).rows[0] as {seconds:number};assert.ok(Number(pace.seconds)>3);assert.equal(sent.length,0);
});
test('scan network retries are bounded and permissions stop immediately without losing the page',async()=>{
 await prepareForumRead();readHook=async()=>{throw {code:'ECONNRESET'};};for(let n=0;n<4;n++)await tick();assert.equal((await run()).paused,true);assert.equal((await run()).error,'SERVICE_TEMPORARY');assert.equal((await run()).retry_attempts,4);assert.equal((await query('SELECT before_id FROM resource_import_threads')).rows[0]!.before_id,null);await change('resume');readHook=async()=>{throw {code:50013};};await tick();assert.equal((await run()).paused,true);assert.equal((await run()).error,'PERMISSIONS');assert.equal(sent.length,0);
});
test('forum retry display distinguishes scheduled waits from manual pauses and shows thread progress',async()=>{
 await prepareForumRead();readHook=async()=>{throw limited();};await tick();let html=await(await request()).text();assert.match(html,/waiting to retry/);assert.match(html,/scan will retry automatically/);assert.match(html,/0 \/ 1 threads checked/);assert.doesNotMatch(html,/forum-messages · paused/);await change('pause');html=await(await request()).text();assert.match(html,/forum-messages · paused/);assert.doesNotMatch(html,/scan will retry automatically/);
});
test('raw Discord 429 retry_after uses seconds and invalid provider values fall back safely',()=>{
 assert.equal(resourceFailure({status:429,rawError:{retry_after:125.5}}).delay,126);assert.equal(resourceFailure({code:429,retry_after:80}).delay,80);for(const retry_after of [undefined,-1,NaN,Infinity,'120'])assert.equal(resourceFailure({status:429,rawError:{retry_after}}).delay,30);
});
