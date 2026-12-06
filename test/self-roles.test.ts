import assert from 'node:assert/strict';
import {test,before,beforeEach,after} from 'node:test';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {Pool} from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {PermissionsBitField,PermissionFlagsBits,ChannelType,MessageFlags} from 'discord.js';
import {saveRolePanel,publishRolePanel,toggleSelfRole,selfRolePost,roleButtonId,parseRoleButton,startSelfRoleWorker} from '../src/self-roles.js';
import type {RolePanel,RolePublication,RoleSnapshot,SelfRoleDependencies,SelfRoleResources} from '../src/self-roles.js';
import {selfRoleDependencies,matchingRolePost,handleSelfRoleButton} from '../src/self-role-discord.js';
import {saveCommunitySettings} from '../src/community-settings.js';
import {createDashboardHandler} from '../src/dashboard.js';
import {digest,formProof,randomToken} from '../src/web-security.js';

const db=new PGlite(),guild='100000000000000001',other='100000000000000002',actor='200000000000000001',user='200000000000000002',bot='200000000000000003',admin='300000000000000001',mod='300000000000000002',nomad='300000000000000003',community='300000000000000004',role='300000000000000005',role2='300000000000000006',channel='400000000000000001',channel2='400000000000000002',message='500000000000000001';
let id:string,token:string,staffRoles:string[]|null,resources:SelfRoleResources,memberRoles:string[],memberBot:boolean,absent:boolean,match:boolean,calls:{user:string;role:string;add:boolean}[],publications:RolePublication[],remote:string|null,publishError:unknown,native:'ok'|'lost-before'|'lost-after'|'denied',failSql:string|null,locked:boolean,failUnlock:boolean,discarded:boolean,transaction:boolean,roleHook:(()=>Promise<void>)|undefined;
async function query(sql:string,params?:unknown[]){
 if(locked&&sql.includes('pg_try_advisory_lock'))return {rows:[{locked:false}],rowCount:1};
 if(failUnlock&&sql.includes('pg_advisory_unlock'))throw new Error('unlock failed');
 if(failSql&&(sql.includes(failSql)||params?.includes(failSql)))throw new Error('Simulated persistence failure');
 const r=await db.query(sql,params);if(sql==='BEGIN')transaction=true;if(sql==='COMMIT'||sql==='ROLLBACK')transaction=false;return {rows:r.rows,rowCount:r.rows.length||r.affectedRows||0};
}
const pool={query,connect:async()=>({query,release(err?:Error){if(err)discarded=true;}})} as unknown as Pool;
const deps:SelfRoleDependencies={botId:()=>bot,resources:async()=>resources,readRoles:async()=>staffRoles,member:async()=>absent?null:{roles:[...memberRoles],bot:memberBot},matches:async()=>match,
 publish:async job=>{publications.push(job);remote=message;if(publishError)throw publishError;return message;},recover:async()=>remote,
 setRole:async(member,selected,add,guard)=>{assert.equal(transaction,false);await roleHook?.();await guard();calls.push({user:member,role:selected,add});if(native==='denied')throw {code:50013};if(native==='lost-before')throw new Error('lost');memberRoles=add?[...new Set([...memberRoles,selected])]:memberRoles.filter(r=>r!==selected);if(native==='lost-after')throw new Error('lost');},
};
const input=(patch={})=>({guildId:guild,actorId:actor,token,readRoles:async()=>staffRoles,id,revision:0,requestId:randomUUID(),action:'save' as const,title:'Choose your interests',description:'Click again to remove a role.',channel,options:[{roleId:role,label:'Blender'}],deps,...patch});
const panel=async()=>(await query('SELECT * FROM self_role_panels WHERE guild_id=$1 AND id=$2',[guild,id])).rows[0] as RolePanel|undefined;
const jobs=async()=>(await query('SELECT * FROM self_role_publications WHERE guild_id=$1 ORDER BY created_at,id',[guild])).rows as RolePublication[];
let interactionSequence=600000000000000000n;
const click=(patch={})=>({guildId:guild,userId:user,interactionId:String(++interactionSequence),panelId:id,revision:1,roleId:role,channelId:channel,messageId:message,deps,...patch});
async function published(){await saveRolePanel(pool,input({action:'publish'}));await publishRolePanel(pool,guild,deps);assert.equal((await panel())?.enabled,true);}
async function cooldown(){await query("UPDATE self_role_actions SET created_at=NOW()-INTERVAL '3 seconds'");}
let handler:ReturnType<typeof createDashboardHandler>,base:string;
const server=createServer((req,res)=>void handler(req,res));
const request=(path='/community',init:RequestInit={})=>fetch(base+path,{...init,redirect:'manual',headers:{cookie:`maru_session=${token}`,connection:'close',...init.headers}});
const form=(patch:Record<string,string>={})=>{const requestId=randomUUID();return new URLSearchParams({id,revision:'0',request:requestId,csrf:formProof(token,`self-roles:${id}:0:${requestId}`),action:'save',title:'Choose roles',description:'Select interests',channel,rows:'1',role_0:role,label_0:'Blender',...patch});};
const post=(body=form(),origin=base)=>request('/community/self-roles',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body});
before(async()=>{for(const name of(await readdir(new URL('../migrations/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../migrations/'+name,import.meta.url),'utf8'));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;});
beforeEach(async()=>{
 id=randomUUID();token=randomToken();staffRoles=[admin];memberRoles=[];memberBot=false;absent=false;match=true;calls=[];publications=[];remote=null;publishError=undefined;native='ok';failSql=null;locked=false;failUnlock=false;discarded=false;transaction=false;roleHook=undefined;
 resources={roles:[{id:role,name:'Blender',usable:true},{id:role2,name:'Houdini',usable:true},{id:admin,name:'Admin',usable:true},{id:nomad,name:'Nomad',usable:true},{id:community,name:'Community',usable:true}],channels:[{id:channel,name:'roles',usable:true},{id:channel2,name:'roles-two',usable:true}]};
 await db.exec('TRUNCATE guild_settings CASCADE');await query('INSERT INTO guild_settings(guild_id) VALUES($1),($2)',[guild,other]);
 await query("INSERT INTO staff_roles(guild_id,role_id,access_level) VALUES($1,$2,'admin'),($1,$3,'moderator')",[guild,admin,mod]);
 await query('INSERT INTO community_settings(guild_id,nomad_role_id,community_role_id,revision,updated_by) VALUES($1,$2,$3,1,$4)',[guild,nomad,community,actor]);
 await query("INSERT INTO dashboard_sessions(token_hash,guild_id,user_id,display_name,expires_at) VALUES($1,$2,$3,'Tester',NOW()+INTERVAL '1 hour')",[digest(token),guild,actor]);
 handler=createDashboardHandler({pool,guildId:guild,config:{origin:base,applicationId:bot,clientSecret:'fake',secure:false},isBotReady:()=>true,readMemberRoles:async()=>staffRoles,readCommunityResources:async()=>({eventsReady:false,roles:resources.roles,channels:[],voiceChannels:[]}),selfRoleDependencies:deps});
});
after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await db.close();});

test('drafts persist under Community roles while automatic activity intake is Off',async()=>{
 await saveRolePanel(pool,input());const p=(await panel())!;assert.equal(p.enabled,false);assert.equal(p.revision,1);assert.equal(p.options[0]?.roleId,role);assert.equal((await jobs()).length,0);
 const html=await(await request('/community?role_panel='+id)).text();assert.match(html,/Self-assign role posts/);assert.match(html,/Choose your interests/);assert.match(html,/Activity tracking/);
});
test('publishing saves all entered buttons and activates the exact post only after confirmation',async()=>{
 await saveRolePanel(pool,input({action:'publish',options:[{roleId:role,label:'Blender'},{roleId:role2,label:'Houdini'}]}));assert.equal((await panel())?.enabled,false);await publishRolePanel(pool,guild,deps);
 const p=(await panel())!;assert.equal(p.enabled,true);assert.equal(p.message_id,message);assert.equal(p.live?.options.length,2);assert.equal(publications.length,1);
});
test('saving draft edits keeps the published snapshot and existing buttons unchanged',async()=>{
 await published();await saveRolePanel(pool,input({revision:1,title:'Next version',options:[{roleId:role2,label:'Houdini'}]}));
 assert.equal((await panel())?.live?.options[0]?.roleId,role);assert.equal((await panel())?.enabled,true);assert.equal((await panel())?.revision,2);assert.equal((await toggleSelfRole(pool,click())).status,'succeeded');
});
test('update uses the existing message, while a new channel or explicit copy posts a new message',async()=>{
 await published();await saveRolePanel(pool,input({revision:1,action:'publish'}));assert.equal((await jobs())[1]?.target_id,message);await publishRolePanel(pool,guild,deps);
 await saveRolePanel(pool,input({revision:2,action:'publish',channel:channel2}));assert.equal((await jobs())[2]?.target_id,null);await publishRolePanel(pool,guild,deps);
 await saveRolePanel(pool,input({revision:3,action:'publish_new',channel:channel2}));assert.equal((await jobs())[3]?.target_id,null);
});
test('repeat publication request IDs do not queue a second send',async()=>{
 const i=input({action:'publish'});await saveRolePanel(pool,i);await saveRolePanel(pool,i);assert.equal((await jobs()).length,1);await publishRolePanel(pool,guild,deps);await publishRolePanel(pool,guild,deps);assert.equal(publications.length,1);
});
test('pause and deletion reject subsequent clicks without stripping existing member roles',async()=>{
 await published();memberRoles=[role];await saveRolePanel(pool,input({revision:1,action:'pause'}));await assert.rejects(toggleSelfRole(pool,click()),/UNAVAILABLE/);assert.deepEqual(memberRoles,[role]);
 await assert.rejects(saveRolePanel(pool,input({revision:2,action:'delete',confirmation:''})),/CONFIRM/);await saveRolePanel(pool,input({revision:2,action:'delete',confirmation:'DELETE'}));assert.equal((await panel())?.deleted,true);assert.deepEqual(memberRoles,[role]);
});
test('staff powers, mapped staff roles, managed/unusable roles and Nomad/Community are rejected',async()=>{
 for(const roleId of [admin,nomad,community])await assert.rejects(saveRolePanel(pool,input({options:[{roleId,label:'Forbidden'}]})),/ROLE/);
 resources.roles[0]!.usable=false;await assert.rejects(saveRolePanel(pool,input()),/ROLE/);assert.equal(await panel(),undefined);
});
test('duplicate roles, empty panels, excess buttons and overlong labels fail validation',async()=>{
 for(const options of [[],[{roleId:role,label:''}],[{roleId:role,label:'A'},{roleId:role,label:'B'}],[{roleId:role,label:'x'.repeat(81)}],Array.from({length:26},()=>({roleId:role,label:'A'}))])await assert.rejects(saveRolePanel(pool,input({options})),/OPTIONS/);
});
test('normal Mods cannot configure panels, full-access grants work and sessions are scoped',async()=>{
 staffRoles=[mod];await assert.rejects(saveRolePanel(pool,input()),/ADMIN_REQUIRED/);await query('INSERT INTO staff_access_grants(guild_id,user_id,granted_by) VALUES($1,$2,$3)',[guild,actor,actor]);await saveRolePanel(pool,input());
 await assert.rejects(saveRolePanel(pool,input({guildId:other})),/SESSION_EXPIRED/);await query("UPDATE dashboard_sessions SET expires_at=NOW()-INTERVAL '1 second'");await assert.rejects(saveRolePanel(pool,input({revision:1})),/SESSION_EXPIRED/);
});
test('stale writes and missing destination permissions cannot replace a saved panel',async()=>{
 await saveRolePanel(pool,input());await assert.rejects(saveRolePanel(pool,input({title:'Overwrite'})),/STALE/);resources.channels[0]!.usable=false;await assert.rejects(saveRolePanel(pool,input({revision:1})),/CHANNEL/);assert.equal((await panel())?.revision,1);
});
test('audit failure rolls back draft and publication allocation',async()=>{
 failSql='SELF_ROLE_PANEL_CHANGED';await assert.rejects(saveRolePanel(pool,input({action:'publish'})),/Simulated/);failSql=null;assert.equal(await panel(),undefined);assert.equal((await jobs()).length,0);
});
test('automatic Community configuration cannot reuse a role offered by a self-assign panel',async()=>{
 await saveRolePanel(pool,input());await assert.rejects(saveCommunitySettings(pool,{guildId:guild,actorId:actor,token,revision:1,tracking:false,assignRoles:false,nomad:role,community:null,excluded:[],afk:[],messages:30,voiceSeconds:6000,days:30,reason:'Change',readRoles:async()=>staffRoles,readResources:async()=>({eventsReady:false,roles:resources.roles,channels:[],voiceChannels:[]})}),/INVALID_ROLES/);
});
test('members toggle only the selected role and retain unrelated roles',async()=>{
 await published();memberRoles=[role2];const added=await toggleSelfRole(pool,click());assert.equal(added.added,true);assert.deepEqual(memberRoles,[role2,role]);await cooldown();const removed=await toggleSelfRole(pool,click());assert.equal(removed.added,false);assert.deepEqual(memberRoles,[role2]);
 assert.deepEqual(calls.map(c=>c.role),[role,role]);
});
test('replayed interaction IDs never toggle a second time',async()=>{
 await published();const i=click();assert.equal((await toggleSelfRole(pool,i)).status,'succeeded');assert.equal((await toggleSelfRole(pool,i)).status,'succeeded');assert.equal(calls.length,1);assert.deepEqual(memberRoles,[role]);
});
test('copied posts, stale revisions, foreign guilds and roles not listed on the live panel are rejected',async()=>{
 await published();for(const patch of [{messageId:'500000000000000009'},{channelId:channel2},{revision:2},{guildId:other},{roleId:role2}])await assert.rejects(toggleSelfRole(pool,click(patch)),/UNAVAILABLE/);
 match=false;await assert.rejects(toggleSelfRole(pool,click()),/UNAVAILABLE/);assert.equal(calls.length,0);
});
test('bots and departed members cannot use buttons',async()=>{
 await published();memberBot=true;await assert.rejects(toggleSelfRole(pool,click()),/MEMBER/);memberBot=false;absent=true;await assert.rejects(toggleSelfRole(pool,click()),/MEMBER/);assert.equal(calls.length,0);
});
test('role becoming unsafe or mapped to staff after posting blocks assignment',async()=>{
 await published();resources.roles[0]!.usable=false;await assert.rejects(toggleSelfRole(pool,click()),/ROLE/);resources.roles[0]!.usable=true;await query("INSERT INTO staff_roles(guild_id,role_id,access_level) VALUES($1,$2,'moderator')",[guild,role]);await assert.rejects(toggleSelfRole(pool,click()),/ROLE/);assert.equal(calls.length,0);
});
test('late pause or staff-role promotion is rechecked immediately before the native mutation',async()=>{
 await published();roleHook=async()=>{await query('UPDATE self_role_panels SET enabled=FALSE WHERE guild_id=$1 AND id=$2',[guild,id]);};assert.equal((await toggleSelfRole(pool,click())).status,'failed');assert.equal(calls.length,0);assert.deepEqual(memberRoles,[]);
});
test('per-member lock and short cooldown stop overlapping toggles',async()=>{
 await published();locked=true;await assert.rejects(toggleSelfRole(pool,click()),/BUSY/);locked=false;await toggleSelfRole(pool,click());await assert.rejects(toggleSelfRole(pool,click()),/BUSY/);assert.equal(calls.length,1);
});
test('audit failure before the claim prevents every role API call',async()=>{
 await published();failSql='SELF_ROLE_REQUESTED';await assert.rejects(toggleSelfRole(pool,click()),/Simulated/);failSql=null;assert.equal(calls.length,0);assert.equal((await query('SELECT * FROM self_role_actions')).rowCount,0);
});
test('lost success response is reconciled from actual role state without a second mutation',async()=>{
 await published();native='lost-after';const i=click();assert.equal((await toggleSelfRole(pool,i)).status,'succeeded');assert.equal(calls.length,1);await toggleSelfRole(pool,i);assert.equal(calls.length,1);
});
test('lost request without changed state remains unknown and does not get blindly replayed',async()=>{
 await published();native='lost-before';const i=click();assert.equal((await toggleSelfRole(pool,i)).status,'unknown');await toggleSelfRole(pool,i);assert.equal(calls.length,1);assert.deepEqual(memberRoles,[]);
});
test('explicit Discord permission rejection is recorded as failed',async()=>{
 await published();native='denied';assert.equal((await toggleSelfRole(pool,click())).status,'failed');assert.deepEqual(memberRoles,[]);
});
test('lost action outcome storage leaves a durable claim and cannot repeat the same interaction',async()=>{
 await published();const i=click();failSql='SELF_ROLE_RESULT';await assert.rejects(toggleSelfRole(pool,i),/Simulated/);failSql=null;assert.deepEqual(memberRoles,[role]);assert.equal((await toggleSelfRole(pool,i)).status,'sending');assert.equal(calls.length,1);
});
test('failed advisory unlock discards the checked-out connection',async()=>{
 await published();failUnlock=true;await toggleSelfRole(pool,click());assert.equal(discarded,true);
});
test('publishing rechecks configuring staff access and current role safety',async()=>{
 await saveRolePanel(pool,input({action:'publish'}));staffRoles=[];await publishRolePanel(pool,guild,deps);assert.equal(publications.length,0);assert.equal((await jobs())[0]?.status,'cancelled');
});
test('unconfirmed publication reconciles its existing message and never sends twice',async()=>{
 await saveRolePanel(pool,input({action:'publish'}));publishError=new Error('response lost');await publishRolePanel(pool,guild,deps);assert.equal((await jobs())[0]?.status,'unknown');assert.equal((await panel())?.enabled,false);
 await query('UPDATE self_role_publications SET available_at=NOW()');await publishRolePanel(pool,guild,deps);assert.equal(publications.length,1);assert.equal((await panel())?.enabled,true);assert.equal((await jobs())[0]?.status,'sent');
});
test('publication outcome write failure recovers a durable attempt without another message',async()=>{
 await saveRolePanel(pool,input({action:'publish'}));failSql='SELF_ROLE_POST_RESULT';await assert.rejects(publishRolePanel(pool,guild,deps),/Simulated/);failSql=null;await query("UPDATE self_role_publications SET started_at=NOW()-INTERVAL '3 minutes'");await publishRolePanel(pool,guild,deps);assert.equal(publications.length,1);assert.equal((await panel())?.enabled,true);
});
test('pending publication is cancelled by a later draft save; in-flight publication blocks edits',async()=>{
 await saveRolePanel(pool,input({action:'publish'}));await saveRolePanel(pool,input({revision:1}));await publishRolePanel(pool,guild,deps);assert.equal(publications.length,0);assert.equal((await jobs())[0]?.status,'cancelled');
 await saveRolePanel(pool,input({revision:2,action:'publish'}));await query("UPDATE self_role_publications SET status='sending' WHERE status='pending'");await assert.rejects(saveRolePanel(pool,input({revision:3})),/BUSY/);
});
test('button payloads are bounded, non-pinging, and have one stable ID per role',()=>{
 const snapshot:RoleSnapshot={revision:1,jobId:randomUUID(),title:'Choose',description:'@everyone',options:Array.from({length:25},(_,n)=>({roleId:String(300000000000000100n+BigInt(n)),label:'Role '+n}))};const body=selfRolePost(id,snapshot);
 assert.equal(body.components?.length,5);assert.deepEqual(body.allowed_mentions?.parse,[]);assert.equal(body.enforce_nonce,true);for(const row of body.components as any[])for(const b of row.components){assert.ok(b.custom_id.length<=100);assert.equal(parseRoleButton(b.custom_id)?.panel,id);}
 assert.equal(parseRoleButton('maru:selfrole:bad:1:'+role),null);assert.equal(parseRoleButton(roleButtonId(id,0,role)),null);
});
test('HTTP publishes every newly added row atomically from one form',async()=>{
 const p=form({action:'publish',rows:'2',role_1:role2,label_1:'Houdini'});assert.equal((await post(p)).status,303);assert.equal((await panel())?.options.length,2);assert.equal((await jobs())[0]?.snapshot.options.length,2);
});
test('HTTP add-row fallback retains unsaved text and choices without saving or posting',async()=>{
 const res=await post(form({action:'add',title:'Unsaved title'})),html=await res.text();assert.equal(res.status,200);assert.match(html,/Unsaved title/);assert.match(html,/name="role_1"/);assert.equal(await panel(),undefined);assert.equal(publications.length,0);
});
test('HTTP defaults blank labels to the selected role name and rejects forged/duplicate fields',async()=>{
 assert.equal((await post(form({csrf:'forged'}))).status,403);const p=form();p.append('title','Duplicate');assert.equal((await post(p)).status,409);assert.equal((await post(form(),'https://other.invalid')).status,403);
 assert.equal((await post(form({label_0:''}))).status,303);assert.equal((await panel())?.options[0]?.label,'Blender');
});
test('HTTP ordinary Mods review but cannot change self-assign posts',async()=>{
 await saveRolePanel(pool,input());staffRoles=[mod];const html=await(await request('/community?role_panel='+id)).text();assert.match(html,/fieldset disabled/);assert.equal((await post()).status,403);
});
test('panel text and role names are escaped in the website',async()=>{
 resources.roles[0]!.name='<script>bad</script>';await saveRolePanel(pool,input({title:'<img src=x>',description:'<script>bad</script>'}));const html=await(await request('/community?role_panel='+id)).text();assert.doesNotMatch(html,/<img src=x>|<script>bad/);assert.match(html,/&lt;img src=x&gt;/);
});
test('Discord payload matcher rejects copied authors, tampered buttons and stale message text',()=>{
 const snapshot:RoleSnapshot={revision:1,jobId:randomUUID(),title:'Choose',description:'Hello',options:[{roleId:role,label:'Blender'}]},body=selfRolePost(id,snapshot),m={...body,id:message,content:'',channel_id:channel,author:{id:bot}} as any;
 assert.equal(matchingRolePost(m,bot,channel,id,snapshot),true);assert.equal(matchingRolePost({...m,author:{id:actor}},bot,channel,id,snapshot),false);assert.equal(matchingRolePost({...m,webhook_id:bot},bot,channel,id,snapshot),false);assert.equal(matchingRolePost({...m,content:'Changed'},bot,channel,id,snapshot),false);
 const changed=structuredClone(m);changed.components[0].components[0].label='Misleading';assert.equal(matchingRolePost(changed,bot,channel,id,snapshot),false);
});
test('Discord adapter only mutates one role, rechecks hierarchy/powers, and uses safe recovery',async()=>{
 let managed=false,danger=false,highest=1,manage=true;const nativeCalls:any[]=[],fakeRole={id:role,name:'Blender',get managed(){return managed;},get permissions(){return new PermissionsBitField(danger?PermissionFlagsBits.ManageRoles:0n);}},me={permissions:{has:()=>manage},roles:{highest:{comparePositionTo:()=>highest}}};
 const snapshot:RoleSnapshot={revision:1,jobId:randomUUID(),title:'Choose',description:'Hello',options:[{roleId:role,label:'Blender'}]},body=selfRolePost(id,snapshot),msg={...body,id:message,content:'',channel_id:channel,author:{id:bot}};
 const client={user:{id:bot},guilds:{fetch:async()=>({roles:{fetch:async()=>new Map([[role,fakeRole]])},members:{fetchMe:async()=>me},channels:{fetch:async()=>new Map([[channel,{id:channel,guildId:guild,type:ChannelType.GuildText,name:'roles',permissionsFor:()=>({has:()=>true})}]])}})}} as any;
 const rest={get:async(route:string)=>route.endsWith('/'+user)?{user:{id:user},roles:[role]}:route.endsWith('/messages')?[msg]:msg,post:async(_r:any,o:any)=>{nativeCalls.push(o);return msg;},patch:async(_r:any,o:any)=>{nativeCalls.push(o);return msg;},put:async(route:any)=>{nativeCalls.push(route);},delete:async(route:any)=>{nativeCalls.push(route);}};
 const d=selfRoleDependencies(client,guild,'fake',rest as any);assert.equal((await d.resources()).roles[0]?.usable,true);managed=true;assert.equal((await d.resources()).roles[0]?.usable,false);managed=false;danger=true;assert.equal((await d.resources()).roles[0]?.usable,false);danger=false;highest=0;assert.equal((await d.resources()).roles[0]?.usable,false);highest=1;manage=false;assert.equal((await d.resources()).roles[0]?.usable,false);manage=true;
 let guard=0;await d.setRole(user,role,true,async()=>{guard++;});assert.equal(guard,1);assert.match(nativeCalls[0],new RegExp('/members/'+user+'/roles/'+role));assert.deepEqual((await d.member(user))?.roles,[role]);
 const job={id:snapshot.jobId,guild_id:guild,panel_id:id,snapshot,channel_id:channel,target_id:null} as RolePublication;assert.equal(await d.publish(job),message);assert.deepEqual(nativeCalls[1].body.allowed_mentions.parse,[]);assert.equal(await d.recover(job),message);
});
test('button interactions acknowledge privately before database work and never act for another user',async()=>{
 await published();const replies:any[]=[];const interaction={isButton:()=>true,customId:roleButtonId(id,1,role),guildId:guild,channelId:channel,id:String(++interactionSequence),user:{id:user},message:{id:message,author:{id:bot},webhookId:null},deferReply:async(value:any)=>{replies.push(value);},editReply:async(value:any)=>{replies.push(value);}} as any;
 assert.equal(await handleSelfRoleButton(interaction,pool,guild,deps),true);assert.equal(replies[0].flags,MessageFlags.Ephemeral);assert.equal(replies[1].content,'Role added.');assert.equal(calls[0]?.user,user);assert.deepEqual(replies[1].allowedMentions.parse,[]);
 assert.equal(await handleSelfRoleButton({...interaction,customId:'forms:unrelated'} as any,pool,guild,deps),false);
});
test('worker does no publishing while bot is not ready and drains a running task on stop',async t=>{
 await saveRolePanel(pool,input({action:'publish'}));t.mock.timers.enable({apis:['setInterval']});const off=startSelfRoleWorker(pool,guild,deps,()=>false);t.mock.timers.tick(2000);await off.stop();assert.equal(publications.length,0);
 const on=startSelfRoleWorker(pool,guild,deps,()=>true);t.mock.timers.tick(2000);await on.stop();assert.equal(publications.length,1);
});
