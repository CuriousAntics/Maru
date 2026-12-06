import type {IncomingMessage} from 'node:http';
import type {Pool} from 'pg';
import {AnnouncementError} from './announcements.js';
import type {PostStaff} from './announcements.js';
import {actionTypes,actionNames} from './action-log-events.js';
import type {ActionType} from './action-log-events.js';
import {ActionLogError,actionDestination,readActionSettings,saveActionSettings} from './action-log.js';
import type {ActionSettings,ActionResources} from './action-log.js';
import {equal,escapeHtml as e,formProof,logoutProof} from './web-security.js';
import {layout} from './web-pages.js';
const errors:Record<string,string>={INPUT:'Select valid event types and channel exclusions. Choose at least one event type when enabled.',PROOF:'Reload and use the page controls.',STAFF_REQUIRED:'Only Admins and Mods with full access can change action logging.',SESSION_EXPIRED:'Sign in again.',STALE:'Another staff member changed these settings. Reload before saving.',CHANNEL:'Choose an available moderation log channel in Server settings. Maru needs View Channel, Send Messages, Embed Links, and Attach Files for full message text.',MEMBERS_DISABLED:'Member event access is not requested by this bot process. Enable ACTION_LOG_EVENTS_ENABLED=true in Railway and redeploy, with Server Members Intent enabled in Discord.',BUSY:'Another settings change is in progress. Reload and try again.'};
export async function handleActionLogPage(request:IncomingMessage,o:PostStaff&{pool:Pick<Pool,'query'|'connect'>;origin:string;access:'admin'|'moderator';resources:()=>Promise<ActionResources>},views:{html:(status:number,render:(nonce:string)=>string)=>void;redirect:(path:string)=>void}){
 let status=200,error='',draft:ActionSettings|undefined;
 if(request.method==='POST')try{
  if(o.access!=='admin')throw new ActionLogError('STAFF_REQUIRED');
  if(request.headers.origin!==o.origin||request.headers['content-type']?.split(';')[0]?.trim()!=='application/x-www-form-urlencoded')throw new ActionLogError('PROOF');
  const chunks:Buffer[]=[];let size=0;for await(const chunk of request){const b=Buffer.from(chunk);size+=b.length;if(size>30000)throw new ActionLogError('INPUT');chunks.push(b);}
  const p=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  for(const key of p.keys())if(!['csrf','revision','enabled','event','include_bots','exclude'].includes(key)||!['event','exclude'].includes(key)&&p.getAll(key).length!==1)throw new ActionLogError('INPUT');
  const revision=p.get('revision')??'';
  if(!/^(0|[1-9]\d{0,9})$/.test(revision)||!equal(p.get('csrf')??'',formProof(o.token,'action-log:'+revision)))throw new ActionLogError('PROOF');
  if(!['true','false'].includes(p.get('enabled')??'')||p.has('include_bots')&&p.get('include_bots')!=='true')throw new ActionLogError('INPUT');
  draft={revision:Number(revision),enabled:p.get('enabled')==='true',events:p.getAll('event') as ActionType[],include_bots:p.has('include_bots'),excluded_channel_ids:p.getAll('exclude')};
  await saveActionSettings(o.pool,{...o,...draft,includeBots:draft.include_bots,excluded:draft.excluded_channel_ids,resources:o.resources});views.redirect('/action-log?saved=1');return;
 }catch(err){if(err instanceof ActionLogError||err instanceof AnnouncementError){status=['PROOF','STAFF_REQUIRED','SESSION_EXPIRED'].includes(err.code)?403:409;error=errors[err.code]??'These settings could not be saved.';}else{status=503;error='Maru could not confirm this save. Reload and check the saved settings before retrying.';}}
 const s=draft??await readActionSettings(o.pool,o.guildId),channel=await actionDestination(o.pool,o.guildId);let r:ActionResources={memberEventsReady:false,channels:[]};
 try{r=await o.resources();}catch{error=error||'Discord channel details are temporarily unavailable.';}
 if(s.enabled&&(!channel||!r.channels.some(c=>c.id===channel&&c.usable)))error=error||'The saved log destination is unavailable or missing delivery permissions. Review Server settings and Discord permissions.';
 const params=new URL(request.url??'/action-log','http://localhost').searchParams;
 views.html(status,nonce=>layout('Action log settings',`<div class="hero"><h1>Action log settings</h1><p>Send server activity to the existing moderation log channel. Activity entries and message text are not displayed on this website.</p></div>
 ${error?`<div class="notice" role="alert">${e(error)}</div>`:''}${params.has('saved')?'<div class="notice" role="status">Action log settings saved.</div>':''}
 <section class="card"><h2>Destination and event access</h2><p>Log channel: ${channel?e(r.channels.find(c=>c.id===channel)?.name??'Unavailable channel')+' · '+e(channel):'Not configured'}. <a href="/settings">Change in Server settings</a>.</p><p>Member events: ${r.memberEventsReady?'Requested by this bot process':'Not requested — set ACTION_LOG_EVENTS_ENABLED=true and redeploy for joins/leaves, nicknames, and role changes'}. Discord must also grant the Server Members Intent. Message Content Intent is needed for available message text.</p><p>For long message text Maru attaches a text file: allow Attach Files in the log channel.</p></section>
 <section class="card"><h2>Activity settings</h2><form method="post" action="/action-log"><input type="hidden" name="csrf" value="${e(formProof(o.token,'action-log:'+s.revision))}"><input type="hidden" name="revision" value="${s.revision}"><fieldset${o.access==='admin'?'':' disabled'}><legend>Server action logging</legend>
 <label for="enabled">Action logging</label><select id="enabled" name="enabled"><option value="false"${!s.enabled?' selected':''}>Off</option><option value="true"${s.enabled?' selected':''}>On</option></select>
 <fieldset class="channel-choices"><legend>Events to log</legend>${actionTypes.map(type=>`<label class="channel-choice"><input type="checkbox" name="event" value="${type}"${s.events.includes(type)?' checked':''}>${actionNames[type]}</label>`).join('')}</fieldset>
 <label class="channel-choice"><input type="checkbox" name="include_bots" value="true"${s.include_bots?' checked':''}>Include other bots when their identity is known</label>
 <fieldset class="channel-choices"><legend>Exclude source channels (also excludes their threads)</legend>${s.excluded_channel_ids.filter(id=>!r.channels.some(c=>c.id===id)).map(id=>`<label class="channel-choice"><input type="checkbox" name="exclude" value="${e(id)}" checked>Unavailable channel ${e(id)}</label>`).join('')}${r.channels.map(c=>`<label class="channel-choice"><input type="checkbox" name="exclude" value="${c.id}"${s.excluded_channel_ids.includes(c.id)?' checked':''}>#${e(c.name)}</label>`).join('')}</fieldset>
 <p>Available message text is included. The log channel itself is always excluded. Staff are not exempt from activity logging. Member baselines warm after enabling/reconnecting; changes without an old baseline cannot be compared. Message text is observed while enabled and cached for up to two hours, with a size limit. Deleted content cannot be fetched afterward.</p>
 <button>Save action log settings</button></fieldset></form></section><section class="card"><h2>Delivery behavior</h2><p>Turning Off or changing these settings cancels pending old-version logs. Changing the log destination cancels old-destination logs instead of forwarding them. A send already dispatched may finish. Missed events while offline cannot be backfilled.</p><p>Long text is attached as a plain text file. Unknown prior text is marked unavailable. Message deletions, nickname changes, and role changes do not identify the person responsible. No pings are sent.</p></section>`,nonce,logoutProof(o.token)));
}
