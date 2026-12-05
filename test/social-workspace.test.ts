import assert from 'node:assert/strict';
import {test,before,beforeEach,after} from 'node:test';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {Pool} from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {createDashboardHandler} from '../src/dashboard.js';
import {digest,formProof,randomToken} from '../src/web-security.js';
import {emptyCaptions,saveSocialDraft,socialImage} from '../src/social-workspace.js';
import type {SocialDraft,SocialPlatform} from '../src/social-workspace.js';
import type {PostSchedule} from '../src/post-schedule.js';

const db=new PGlite(),guild='100000000000000001',otherGuild='100000000000000002',actor='200000000000000001',admin='300000000000000001',mod='300000000000000002',bot='500000000000000001';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1cAAAAASUVORK5CYII=','base64');
let id:string,token:string,roles:string[]|null,failAudit:boolean;
async function query(sql:string,params?:unknown[]){if(failAudit&&sql.includes('INSERT INTO audit_events'))throw new Error('audit unavailable');const r=await db.query(sql,params);return {rows:r.rows,rowCount:r.rows.length||r.affectedRows||0};}
const pool={query,connect:async()=>({query,release(){}})} as unknown as Pool;
const readRoles=async()=>roles;
const input=(patch={})=>({guildId:guild,actorId:actor,token,readRoles,id,revision:0,action:'save' as const,title:'Community update',platforms:['bluesky','linkedin','instagram'] as SocialPlatform[],captions:{...emptyCaptions(),bluesky:'Hello Bluesky',linkedin:'Hello LinkedIn',instagram:'Hello Instagram'},notes:'Internal review notes',schedule:null as PostSchedule|null,state:'draft' as const,keep:[] as {id:string;alt:string}[],uploads:[] as {id:string;filename:string;alt:string;data:Buffer}[],...patch});
const draft=async(draftId=id,guildId=guild)=>(await query('SELECT * FROM social_drafts WHERE guild_id=$1 AND id=$2',[guildId,draftId])).rows[0] as SocialDraft|undefined;
const media=async()=>(await query('SELECT * FROM social_draft_media WHERE guild_id=$1 AND draft_id=$2 ORDER BY position',[guild,id])).rows as any[];
const upload=(patch={})=>({id:randomUUID(),filename:'art.png',alt:'An illustration',data:png,...patch});
const schedule=(patch={}):PostSchedule=>({kind:'weekly',zone:'Europe/London',start:'2027-01-11T09:00',fold:'earlier',minutes:60,weekdays:[1,4],monthDay:1,...patch});
let handler:ReturnType<typeof createDashboardHandler>,base:string;
const server=createServer((req,res)=>void handler(req,res));
const request=(path='/social-workspace',init:RequestInit={})=>fetch(base+path,{...init,redirect:'manual',headers:{cookie:`maru_session=${token}`,connection:'close',...init.headers}});
const params=(patch:Record<string,string>={})=>{
 const p=new URLSearchParams({csrf:formProof(token,`social-workspace:${id}:0`),id,revision:'0',action:'save',title:'Website draft',state:'draft',notes:'Staff notes',caption_x:'',caption_bluesky:'Hello Bluesky',caption_linkedin:'LinkedIn text',caption_instagram:'Instagram text',...patch});
 p.append('platform','bluesky');p.append('platform','instagram');return p;
};
const post=(p:URLSearchParams|FormData=params(),origin=base)=>request('/social-workspace',{method:'POST',headers:{origin},body:p});
before(async()=>{
 for(const name of(await readdir(new URL('../migrations/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../migrations/'+name,import.meta.url),'utf8'));
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(async()=>{
 id=randomUUID();token=randomToken();roles=[admin];failAudit=false;
 await db.exec('TRUNCATE guild_settings CASCADE');await query('INSERT INTO guild_settings(guild_id) VALUES($1),($2)',[guild,otherGuild]);
 await query("INSERT INTO staff_roles(guild_id,role_id,access_level) VALUES($1,$2,'admin'),($1,$3,'moderator')",[guild,admin,mod]);
 await query("INSERT INTO dashboard_sessions(token_hash,guild_id,user_id,display_name,expires_at) VALUES($1,$2,$3,'Tester',NOW()+INTERVAL '1 hour')",[digest(token),guild,actor]);
 handler=createDashboardHandler({pool,guildId:guild,config:{origin:base,applicationId:bot,clientSecret:'fake',secure:false},isBotReady:()=>true,readMemberRoles:readRoles});
});
after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await db.close();});

test('saves and reopens independent captions, platform choices, notes and a planned schedule without queuing publication',async()=>{
 await saveSocialDraft(pool,input({schedule:schedule()}));const d=(await draft())!;
 assert.equal(d.captions.linkedin,'Hello LinkedIn');assert.equal(d.notes,'Internal review notes');assert.deepEqual(d.platforms,['bluesky','linkedin','instagram']);assert.equal(d.schedule?.zone,'Europe/London');
 assert.equal(d.revision,1);assert.equal(d.state,'draft');
 for(const table of ['announcement_runs','stream_alert_jobs'])assert.equal((await query('SELECT * FROM '+table)).rowCount,0);
 const html=await(await request('/social-workspace?edit='+id)).text();assert.match(html,/Hello LinkedIn/);assert.match(html,/Nothing is scheduled for delivery/);assert.match(html,/Europe\/London/);
 assert.doesNotMatch(html,/name="action" value="(?:send|publish|schedule)"/);
});
test('blank captions and missing accounts do not prevent saving a draft',async()=>{
 await saveSocialDraft(pool,input({captions:emptyCaptions(),platforms:['x']}));assert.equal((await draft())?.captions.x,'');
 const html=await(await request()).text();assert.match(html,/Account not connected/);assert.match(html,/Community update/);
});
test('updates captions and archive status without dropping unchecked platform text',async()=>{
 await saveSocialDraft(pool,input());await saveSocialDraft(pool,input({revision:1,platforms:['bluesky'],state:'archived',captions:{...emptyCaptions(),linkedin:'Keep for later',bluesky:'Updated'}}));
 const d=(await draft())!;assert.equal(d.revision,2);assert.equal(d.captions.linkedin,'Keep for later');assert.equal(d.state,'archived');
 assert.doesNotMatch(await(await request()).text(),/Community update/);
 assert.match(await(await request('/social-workspace?state=archived')).text(),/Community update/);
});
test('stale editors cannot overwrite or delete a newer revision',async()=>{
 await saveSocialDraft(pool,input());await assert.rejects(saveSocialDraft(pool,input({title:'Overwrite'})),/STALE/);
 await assert.rejects(saveSocialDraft(pool,input({action:'delete',confirmation:'DELETE'})),/STALE/);assert.equal((await draft())?.title,'Community update');
});
test('delete confirmation is required and deleting a draft cascades its private media',async()=>{
 const f=upload();await saveSocialDraft(pool,input({uploads:[f]}));
 await assert.rejects(saveSocialDraft(pool,input({revision:1,action:'delete',confirmation:''})),/CONFIRM/);
 await saveSocialDraft(pool,input({revision:1,action:'delete',confirmation:'DELETE'}));assert.equal(await draft(),undefined);assert.equal((await media()).length,0);
 assert.equal((await request('/social-workspace/media/'+f.id)).status,404);
});
test('audit failure rolls back draft and image creation together',async()=>{
 failAudit=true;await assert.rejects(saveSocialDraft(pool,input({uploads:[upload()]})),/audit unavailable/);assert.equal(await draft(),undefined);assert.equal((await media()).length,0);
});
test('deletion rolls back if audit storage fails',async()=>{
 await saveSocialDraft(pool,input({uploads:[upload()]}));failAudit=true;
 await assert.rejects(saveSocialDraft(pool,input({revision:1,action:'delete',confirmation:'DELETE'})),/audit unavailable/);assert.ok(await draft());assert.equal((await media()).length,1);
});
test('audits contain identifiers and state rather than captions, notes or images',async()=>{
 await saveSocialDraft(pool,input({uploads:[upload()]}));const text=JSON.stringify((await query('SELECT details FROM audit_events')).rows);
 assert.match(text,new RegExp(id));assert.doesNotMatch(text,/Hello|Internal review|An illustration|iVBOR/);
});
test('ordinary Mods cannot save, while an explicit full-access grant permits saving',async()=>{
 roles=[mod];await assert.rejects(saveSocialDraft(pool,input()),/STAFF_REQUIRED/);
 await query('INSERT INTO staff_access_grants(guild_id,user_id,granted_by) VALUES($1,$2,$3)',[guild,actor,actor]);
 await saveSocialDraft(pool,input());assert.ok(await draft());
});
test('expired sessions and departed staff cannot mutate drafts',async()=>{
 await query("UPDATE dashboard_sessions SET expires_at=NOW()-INTERVAL '1 second'");await assert.rejects(saveSocialDraft(pool,input()),/SESSION_EXPIRED/);
 await query("UPDATE dashboard_sessions SET expires_at=NOW()+INTERVAL '1 hour'");roles=null;await assert.rejects(saveSocialDraft(pool,input()),/STAFF_REQUIRED/);
});
test('cross-server access cannot reuse a session, draft or image',async()=>{
 await saveSocialDraft(pool,input({uploads:[upload()]}));await assert.rejects(saveSocialDraft(pool,input({guildId:otherGuild,revision:1})),/SESSION_EXPIRED/);
 assert.equal(await draft(id,otherGuild),undefined);
});
test('retained images must belong to this exact draft',async()=>{
 const other=randomUUID(),f=upload();await saveSocialDraft(pool,input({id:other,uploads:[f]}));
 await assert.rejects(saveSocialDraft(pool,input({keep:[{id:f.id,alt:'Stolen'}]})),/IMAGE/);assert.equal(await draft(),undefined);
});
test('image ordering, descriptions, removal and replacement persist',async()=>{
 const a=upload({filename:'first.png'}),b=upload({filename:'second.png'}),c=upload({filename:'third.png'});
 await saveSocialDraft(pool,input({uploads:[a,b]}));assert.deepEqual((await media()).map(f=>f.filename),['first.png','second.png']);
 await saveSocialDraft(pool,input({revision:1,keep:[{id:b.id,alt:'Updated description'}],uploads:[c]}));
 const rows=await media();assert.deepEqual(rows.map(f=>f.filename),['second.png','third.png']);assert.equal(rows[0].alt_text,'Updated description');assert.equal(rows[0].position,0);assert.equal(rows[1].position,1);
});
test('oversized, non-raster and malformed images are rejected without partial saves',async()=>{
 for(const data of [Buffer.from('<svg/>'),Buffer.from('<html>not an image</html>'),Buffer.alloc(5242881),Buffer.from([255,216,255,217])])await assert.rejects(saveSocialDraft(pool,input({uploads:[upload({data})]})),/IMAGE/);
 assert.equal(await draft(),undefined);
});
test('pixel and image-count bounds prevent oversized preview resources',async()=>{
 const large=Buffer.from(png);large.writeUInt32BE(20000,16);large.writeUInt32BE(20000,20);assert.throws(()=>socialImage(large),/IMAGE/);
 await assert.rejects(saveSocialDraft(pool,input({uploads:Array.from({length:5},()=>upload())})),/IMAGE/);
 assert.deepEqual(socialImage(png),{mime:'image/png',width:1,height:1});
});
test('JPEG dimensions are read from a supported SOF marker',()=>{
 const jpeg=Buffer.from([255,216,255,192,0,11,8,0,16,0,32,1,1,17,0,255,217]);assert.deepEqual(socialImage(jpeg),{mime:'image/jpeg',width:32,height:16});
});
for(const patch of [{title:''},{title:'x'.repeat(101)},{platforms:[]},{platforms:['bluesky','bluesky']},{platforms:['unknown']},{captions:{...emptyCaptions(),x:'x'.repeat(4001)}},{notes:'n'.repeat(2001)},{state:'published'},{notes:'bad\0notes'}])test('rejects invalid draft data: '+JSON.stringify(patch).slice(0,70),async()=>{
 await assert.rejects(saveSocialDraft(pool,input(patch)),/INPUT/);assert.equal(await draft(),undefined);
});
test('all planned schedule types are stored without an active schedule or job',async()=>{
 for(const kind of ['once','interval','weekly','monthly'] as const){const plan=schedule({kind,zone:kind==='monthly'?'Asia/Tokyo':'Europe/London'});await saveSocialDraft(pool,input({id:randomUUID(),schedule:plan}));}
 assert.equal((await query('SELECT * FROM social_drafts')).rowCount,4);assert.equal((await query('SELECT * FROM announcement_runs')).rowCount,0);
});
test('invalid timezones and DST-gap starts cannot be saved as plans',async()=>{
 await assert.rejects(saveSocialDraft(pool,input({schedule:schedule({zone:'invalid/zone'})})),/timezone/);
 await assert.rejects(saveSocialDraft(pool,input({schedule:schedule({zone:'America/Denver',start:'2027-03-14T02:30'})})),/does not exist/);
});
test('draft limit includes archived drafts but allows editing an existing draft',async()=>{
 await saveSocialDraft(pool,input());
 await query(`INSERT INTO social_drafts(guild_id,id,title,platforms,captions,state,revision,updated_by)
 SELECT $1,md5(n::text)::uuid,'Archived',ARRAY['bluesky'],'{"x":"","bluesky":"","linkedin":"","instagram":""}'::jsonb,'archived',1,$2 FROM generate_series(1,199) n`,[guild,actor]);
 await assert.rejects(saveSocialDraft(pool,input({id:randomUUID()})),/LIMIT/);await saveSocialDraft(pool,input({revision:1,title:'Still editable'}));assert.equal((await draft())?.title,'Still editable');
});
test('page is available without social credentials or provider dependencies and has no publishing action',async()=>{
 const res=await request('/social-workspace?new=1'),html=await res.text();assert.equal(res.status,200);
 assert.match(html,/Create draft/);assert.match(html,/Account setup is deferred/);assert.match(html,/Save draft and preview/);assert.match(html,/Staff notes \(excluded from post previews\)/);
 assert.doesNotMatch(html,/<button[^>]*>Publish/);assert.match(res.headers.get('content-security-policy')!,/img-src 'self' blob:/);
 const overview=await request('/dashboard');assert.doesNotMatch(overview.headers.get('content-security-policy')!,/img-src/);
});
test('website save stores every platform caption from one form and redirects to its saved preview',async()=>{
 const res=await post();assert.equal(res.status,303);assert.equal(res.headers.get('location'),'/social-workspace?edit='+id+'&saved=1');
 const html=await(await request(res.headers.get('location')!)).text();assert.match(html,/Hello Bluesky/);assert.match(html,/Instagram text/);assert.match(html,/Nothing was published or scheduled/);
});
test('multipart upload is private, served with raster MIME and not accessible without sign-in',async()=>{
 const p=new FormData();for(const [key,value] of params())p.append(key,value);p.append('images',new Blob([png],{type:'application/octet-stream'}),'picture.png');
 assert.equal((await post(p)).status,303);const f=(await media())[0];
 const res=await request('/social-workspace/media/'+f.id);assert.equal(res.status,200);assert.equal(res.headers.get('content-type'),'image/png');assert.equal(res.headers.get('cache-control'),'no-store');assert.equal(res.headers.get('x-content-type-options'),'nosniff');assert.deepEqual(Buffer.from(await res.arrayBuffer()),png);
 assert.equal((await request('/social-workspace/media/'+f.id,{headers:{cookie:''}})).status,303);
 roles=[];assert.equal((await request('/social-workspace/media/'+f.id)).status,403);
});
test('a different server cannot load draft detail or media by guessing its ID',async()=>{
 const f=upload();await saveSocialDraft(pool,input({uploads:[f]}));
 handler=createDashboardHandler({pool,guildId:otherGuild,config:{origin:base,applicationId:bot,clientSecret:'fake',secure:false},isBotReady:()=>true,readMemberRoles:readRoles});
 await query('UPDATE dashboard_sessions SET guild_id=$1',[otherGuild]);await query("INSERT INTO staff_roles(guild_id,role_id,access_level) VALUES($1,$2,'admin')",[otherGuild,admin]);
 assert.equal((await request('/social-workspace?edit='+id)).status,404);assert.equal((await request('/social-workspace/media/'+f.id)).status,404);
});
test('ordinary Mods can review private previews but cannot save or delete',async()=>{
 const f=upload();await saveSocialDraft(pool,input({uploads:[f]}));roles=[mod];
 const html=await(await request('/social-workspace?edit='+id)).text();assert.match(html,/fieldset disabled/);assert.doesNotMatch(html,/<h2>Delete draft/);assert.equal((await request('/social-workspace/media/'+f.id)).status,200);
 assert.equal((await post()).status,403);assert.equal((await draft())?.revision,1);
});
test('cross-origin requests, forged proofs and duplicate fields do not save',async()=>{
 assert.equal((await post(params(),'https://other.invalid')).status,403);
 assert.equal((await post(params({csrf:'forged'}))).status,403);
 const duplicate=params();duplicate.append('title','Second title');assert.equal((await post(duplicate)).status,409);
 const unknown=params();unknown.append('publish','true');assert.equal((await post(unknown)).status,409);assert.equal(await draft(),undefined);
});
test('HTML injection in captions, title, staff notes and descriptions remains text',async()=>{
 const text='<script>alert("unsafe")</script>',f=upload({alt:'"><img src=x onerror=alert(1)>'});await saveSocialDraft(pool,input({title:text,notes:text,captions:{...emptyCaptions(),bluesky:text},uploads:[f]}));
 const html=await(await request('/social-workspace?edit='+id)).text();assert.doesNotMatch(html,/<script>alert/);assert.doesNotMatch(html,/<img src=x/);assert.match(html,/&lt;script&gt;/);assert.match(html,/&quot;&gt;&lt;img/);
});
test('validation retains typed captions and existing media selections without saving a partial update',async()=>{
 const f=upload();await saveSocialDraft(pool,input({uploads:[f]}));
 const p=params({revision:'1',csrf:formProof(token,`social-workspace:${id}:1`),title:'',caption_bluesky:'Unsaved text worth keeping'});p.append('keep',f.id);p.append('alt_'+f.id,'Revised image description');
 const res=await post(p),html=await res.text();assert.equal(res.status,409);assert.match(html,/role="alert"/);assert.match(html,/Unsaved text worth keeping/);assert.match(html,/Revised image description/);assert.equal((await draft())?.revision,1);assert.equal((await media())[0].alt_text,'An illustration');
});
test('website deletes only the confirmed revision and returns to the workspace',async()=>{
 await saveSocialDraft(pool,input());const p=new URLSearchParams({id,revision:'1',csrf:formProof(token,`social-workspace:${id}:1`),action:'delete',confirmation:'DELETE'});
 const res=await post(p);assert.equal(res.status,303);assert.equal(res.headers.get('location'),'/social-workspace?deleted=1');assert.equal(await draft(),undefined);
});
test('missing drafts/images and non-GET media requests fail cleanly',async()=>{
 assert.equal((await request('/social-workspace?edit='+randomUUID())).status,404);assert.equal((await request('/social-workspace/media/'+randomUUID())).status,404);
 assert.equal((await request('/social-workspace/media/'+randomUUID(),{method:'POST'})).status,405);
});
test('saved draft lists paginate while direct editing can open older records',async()=>{
 for(let n=0;n<51;n++)await saveSocialDraft(pool,input({id:n===0?id:randomUUID(),title:'Draft '+n}));
 const first=await(await request()).text();assert.match(first,/Older drafts/);assert.doesNotMatch(first,/Draft 0<\/a>/);
 assert.match(await(await request('/social-workspace?page=1')).text(),/Draft 0<\/a>/);assert.match(await(await request('/social-workspace?edit='+id)).text(),/value="Draft 0"/);
});
