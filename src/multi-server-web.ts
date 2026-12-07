import {createHmac} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {Pool} from 'pg';
import {createDashboardHandler,html,message,redirect} from './dashboard.js';
import type {DashboardOptions} from './dashboard.js';
import {getStaffAccess} from './staff-access.js';
import {layout,loginPage} from './web-pages.js';
import {cookie,cookieName,readCookie,digest,formProof,logoutProof,equal,escapeHtml as e} from './web-security.js';
import type {DashboardConfig} from './web-security.js';
import {postId,postTx} from './announcements.js';

type Identity={user_id:string;display_name:string;preferred_guild_id:string;expires_at:Date|string};
type Choice={id:string;name:string;access:'admin'|'moderator'};
export function guildSessionToken(identityToken:string,guildId:string){return createHmac('sha256',identityToken).update('maru-server-session:'+guildId).digest('base64url');}
export function serverPath(guildId:string,path:string){return path.startsWith('/')&&!path.startsWith('//')?`/g/${guildId}${path}`:path;}
export function scopeServerHtml(source:string,guildId:string){
 // Only authored HTML tags are changed. Escaped member content and external URLs remain literal.
 return source.replace(/<(?:a|form|img|button|source)\b[^>]*>/gi,tag=>tag.replace(/(\s)(href|action|src|formaction)=(['"])(\/[^'"]*)\3/gi,(_,space:string,key:string,quote:string,path:string)=>`${space}${key}=${quote}${serverPath(guildId,path)}${quote}`));
}
function serverResponse(response:ServerResponse,guildId:string,name:string,selector:string):ServerResponse{
 let proxy:ServerResponse;
 proxy=new Proxy(response,{get(target,key){
  if(key==='setHeader')return (header:string,value:string|string[]|number)=>{if(header.toLowerCase()!=='set-cookie')target.setHeader(header,value);return proxy;};
  if(key==='writeHead')return (...args:any[])=>{const n=typeof args[1]==='string'?2:1,headers=args[n];if(headers&&typeof headers==='object'&&!Array.isArray(headers)){const changed={...headers};for(const k of Object.keys(changed)){if(k.toLowerCase()==='location')changed[k]=serverPath(guildId,String(changed[k]));if(k.toLowerCase()==='set-cookie')delete changed[k];}args[n]=changed;}(target.writeHead as Function).apply(target,args);return proxy;};
  if(key==='end')return (...args:any[])=>{if(String(target.getHeader('content-type')??'').startsWith('text/html')&&typeof args[0]==='string'){
   let page=scopeServerHtml(args[0],guildId).replace('Development workspace',e(name));
   page=page.replace('</header>','</header>'+selector);args[0]=page;
  }(target.end as Function).apply(target,args);return proxy;};
  const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
 }});return proxy;
}
export function createMultiServerDashboard(o:{pool:Pick<Pool,'query'|'connect'>;config?:DashboardConfig;guilds:DashboardOptions[]}){
 const {pool,config}=o,entries=new Map(o.guilds.map(g=>[g.guildId,g]));
 if(!o.guilds.length||entries.size!==o.guilds.length||o.guilds.some(g=>!postId(g.guildId)))throw Error('INVALID_SERVER_CONFIGURATION');
 const name=(g:DashboardOptions)=>g.guildName?.()||g.guildId;
 async function access(g:DashboardOptions,user:string,db:Pick<Pool,'query'>=pool){if(!g.isBotReady())return 'none';const roles=await g.readMemberRoles(user);return roles?getStaffAccess(db,g.guildId,user,roles):'none';}
 async function choices(user:string,known?:Choice){const result:Choice[]=[];for(const g of o.guilds){if(known?.id===g.guildId){result.push(known);continue;}try{const a=await access(g,user);if(a!=='none')result.push({id:g.guildId,name:name(g),access:a});}catch{console.error('A server access lookup is temporarily unavailable.');}}return result;}
 async function identity(token:string|undefined):Promise<Identity|undefined>{
  if(!token)return undefined;const hash=digest(token);
  const found=(await pool.query<Identity>('SELECT user_id,display_name,preferred_guild_id,expires_at FROM dashboard_identities WHERE token_hash=$1 AND expires_at>NOW()',[hash])).rows[0];if(found)return found;
  // Preserve existing sign-ins, after checking that the legacy server is still allowed and access remains current.
  return postTx(pool,async db=>{
   const legacy=(await db.query<Identity&{guild_id:string}>('SELECT user_id,display_name,guild_id,expires_at FROM dashboard_sessions WHERE token_hash=$1 AND expires_at>NOW() AND NOT is_scoped FOR UPDATE',[hash])).rows[0];
   const g=legacy&&entries.get(legacy.guild_id);if(!legacy||!g||await access(g,legacy.user_id,db)==='none')return undefined;
   await db.query(`INSERT INTO dashboard_identities(token_hash,user_id,display_name,preferred_guild_id,expires_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[hash,legacy.user_id,legacy.display_name,g.guildId,legacy.expires_at]);
   return (await db.query<Identity>('SELECT user_id,display_name,preferred_guild_id,expires_at FROM dashboard_identities WHERE token_hash=$1 AND expires_at>NOW()',[hash])).rows[0];
  });
 }
 async function revoke(token:string){
  await postTx(pool,async db=>{
   // The legacy/auth row lock also serializes first-use adoption against logout.
   await db.query('SELECT 1 FROM dashboard_sessions WHERE token_hash=$1 FOR UPDATE',[digest(token)]);
   await db.query('DELETE FROM dashboard_sessions WHERE token_hash=ANY($1::text[])',[[digest(token),...o.guilds.map(g=>digest(guildSessionToken(token,g.guildId)))]]);
   await db.query('DELETE FROM dashboard_identities WHERE token_hash=$1',[digest(token)]);
  });
 }
 const first=o.guilds[0]!;
 const auth=createDashboardHandler({...first,config,isBotReady:()=>o.guilds.some(g=>g.isBotReady()),resolveLoginGuild:async user=>{
  let failed=false;for(const g of o.guilds)try{if(await access(g,user)!=='none')return g.guildId;}catch{failed=true;}if(failed)throw Error('SERVER_LOOKUP_UNAVAILABLE');return null;
 },onSessionReplaced:revoke});
 const handlers=new Map(o.guilds.map(g=>[g.guildId,createDashboardHandler({...g,config})]));
 const selector=(token:string,list:Choice[],selected?:string)=>`<section class="card" aria-label="Server selector"><form method="post" action="/servers/select"><input type="hidden" name="csrf" value="${e(formProof(token,'server-select'))}"><label>Server<select name="guild">${list.map(g=>`<option value="${g.id}"${g.id===selected?' selected':''}>${e(g.name)} · ${g.id}</option>`).join('')}</select></label><button>Switch server</button> <a href="/servers">All my servers</a></form>${selected?`<p>Selected server: <strong>${e(list.find(g=>g.id===selected)?.name??selected)}</strong> · ${selected}. Every control below applies to this server.</p>`:''}</section>`;
 async function body(request:IncomingMessage,keys:string[]){
  if(request.headers.origin!==config!.origin||request.headers['content-type']?.split(';')[0]?.trim()!=='application/x-www-form-urlencoded')throw Error('REQUEST_REJECTED');
  const chunks:Buffer[]=[];let size=0;for await(const chunk of request){const b=Buffer.from(chunk);size+=b.length;if(size>2048)throw Error('REQUEST_REJECTED');chunks.push(b);}
  const p=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));if(keys.some(k=>p.getAll(k).length!==1)||[...p.keys()].some(k=>!keys.includes(k)))throw Error('REQUEST_REJECTED');return p;
 }
 return async(request:IncomingMessage,response:ServerResponse)=>{
  try{
   const url=new URL(request.url??'/',config?.origin??'http://localhost'),path=url.pathname;
   if(!config){message(response,503,'Dashboard setup pending','Dashboard sign-in has not been configured yet.');return;}
   if(['/auth/discord','/auth/discord/callback'].includes(path)){if(path==='/auth/discord')await pool.query('DELETE FROM dashboard_identities WHERE expires_at<=NOW()');await auth(request,response);return;}
   const token=readCookie(request,cookieName('session',config.secure)),who=await identity(token);
   if(!who||!token){if(path==='/')html(response,200,nonce=>loginPage(nonce).replace('Development workspace','Server workspace'));else if(request.method==='GET')redirect(response,'/');else message(response,403,'Sign-in required','Sign in again and reopen the selected server page.');return;}
   const matched=/^\/g\/(\d{17,20})(\/.*)?$/.exec(path),guildId=matched?.[1],entry=guildId?entries.get(guildId):undefined;
   if(path==='/auth/logout'||matched&&matched[2]==='/auth/logout'){
    if(request.method!=='POST'){message(response,405,'Method not allowed','Use the sign-out button.');return;}
    const p=await body(request,['csrf']),sessionKey=guildId?guildSessionToken(token,guildId):token;
    if(guildId&&!entry||!equal(p.get('csrf')!,logoutProof(sessionKey))){message(response,403,'Request rejected','Reload and use this page’s controls.');return;}
    await revoke(token);
    response.setHeader('Set-Cookie',cookie(cookieName('session',config.secure),'',0,config.secure));redirect(response,'/');return;
   }
   if(path==='/servers/select'){
    if(request.method!=='POST'){message(response,405,'Method not allowed','Use the server selector.');return;}
    const p=await body(request,['csrf','guild']),chosen=entries.get(p.get('guild')??'');
    if(!equal(p.get('csrf')!,formProof(token,'server-select'))||!chosen||await access(chosen,who.user_id)==='none'){message(response,403,'Server access denied','Choose a server where you have configured Maru staff access.');return;}
    await pool.query('UPDATE dashboard_identities SET preferred_guild_id=$2 WHERE token_hash=$1',[digest(token),chosen.guildId]);redirect(response,serverPath(chosen.guildId,'/dashboard'));return;
   }
   if(['/','/dashboard','/servers'].includes(path)){
    if(request.method!=='GET'){message(response,405,'Method not allowed','Open the server selector.');return;}
    const list=await choices(who.user_id);
    html(response,200,nonce=>layout('Choose a server',`<div class="hero"><div class="eyebrow">Emperor Maru</div><h1>Choose a server</h1><p>Signed in as ${e(who.display_name)}. Each server has separate settings, staff access, schedules, and history.</p></div>${list.length?selector(token,list,entries.has(who.preferred_guild_id)?who.preferred_guild_id:undefined):'<div class="notice">No available configured servers currently grant you Maru staff access. Check your staff mappings and the bot’s server membership.</div>'}`,nonce,logoutProof(token)).replace('Development workspace','Server workspace'));return;
   }
   if(matched){
    if(!entry){message(response,404,'Server unavailable','This server is not configured for this Maru instance.');return;}
    const a=await access(entry,who.user_id);if(a==='none'){message(response,403,'Server access denied','You do not currently have configured Maru staff access in this server.');return;}
    if(matched[2]?.startsWith('/auth/')){message(response,404,'Page not found','Use the shared website sign-in.');return;}
    const scoped=guildSessionToken(token,entry.guildId),saved=await pool.query(`INSERT INTO dashboard_sessions(token_hash,guild_id,user_id,display_name,expires_at,is_scoped) VALUES($1,$2,$3,$4,$5,TRUE)
      ON CONFLICT(token_hash) DO UPDATE SET expires_at=LEAST(dashboard_sessions.expires_at,EXCLUDED.expires_at) WHERE dashboard_sessions.guild_id=EXCLUDED.guild_id AND dashboard_sessions.user_id=EXCLUDED.user_id RETURNING token_hash`,[digest(scoped),entry.guildId,who.user_id,who.display_name,who.expires_at]);
    if(saved.rowCount!==1)throw Error('SESSION_SCOPE');
    const list=await choices(who.user_id,{id:entry.guildId,name:name(entry),access:a});
    const oldUrl=request.url,oldCookie=request.headers.cookie;
    try{
     request.url=(matched[2]||'/')+url.search;request.headers.cookie=`${cookieName('session',config.secure)}=${scoped}`;
     await handlers.get(entry.guildId)!(request,serverResponse(response,entry.guildId,name(entry),selector(token,list,entry.guildId)));
    }finally{request.url=oldUrl;request.headers.cookie=oldCookie;}return;
   }
   // Older bookmarks may redirect for viewing. Unscoped writes are never assigned to a default server.
   if(request.method==='GET'){const preferred=entries.get(who.preferred_guild_id);if(preferred&&await access(preferred,who.user_id)!=='none')redirect(response,serverPath(preferred.guildId,path+url.search));else redirect(response,'/servers');}
   else message(response,409,'Select a server first','Reopen this page from the server selector before saving. An older unscoped form was not applied.');
  }catch(error){
   const code=error&&typeof error==='object'&&'code'in error?String(error.code):error instanceof Error&&['REQUEST_REJECTED','SESSION_SCOPE'].includes(error.message)?error.message:'UNAVAILABLE';
   console.error(`Shared dashboard request failed; code=${/^[A-Z0-9_]{1,40}$/.test(code)?code:'UNAVAILABLE'}.`);
   if(!response.headersSent)message(response,code==='REQUEST_REJECTED'?403:503,'Request unavailable','Reload the page and check the saved state before retrying.');else response.end();
  }
 };
}
