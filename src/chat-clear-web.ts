import {randomUUID} from 'node:crypto';
import type {IncomingMessage} from 'node:http';
import type {Pool} from 'pg';
import {postUuid} from './announcements.js';
import {ChatClearError,saveChatClearSettings} from './chat-clear-settings.js';
import type {ChatClearResources,ChatClearSettings} from './chat-clear-settings.js';
import type {ChatClearRun} from './chat-clear-engine.js';
import {chatClearProof,equal,escapeHtml as e,logoutProof} from './web-security.js';
import {layout} from './web-pages.js';
export async function handleChatClearPage(request:IncomingMessage,o:{
 pool:Pick<Pool,'query'|'connect'>;guildId:string;actorId:string;token:string;origin:string;access:'admin'|'moderator';
 readRoles:(id:string)=>Promise<string[]|null>;readResources:()=>Promise<ChatClearResources>;
},views:{html:(status:number,render:(nonce:string)=>string)=>void;redirect:(path:string)=>void}){
 let error:string|undefined,status=200,submitted:URLSearchParams|undefined;
 if(request.method==='POST')try{
  if(o.access!=='admin')throw new ChatClearError('ADMIN_REQUIRED');
  if(request.headers.origin!==o.origin||request.headers['content-type']?.split(';')[0]?.trim()!=='application/x-www-form-urlencoded')throw new ChatClearError('REQUEST_REJECTED');
  let body='';for await(const chunk of request){body+=String(chunk);if(Buffer.byteLength(body)>8192)throw new ChatClearError('INVALID_INPUT');}
  const p=new URLSearchParams(body),required=['csrf','id','revision','enabled','channel','hours','reason','action'];submitted=p;
  if(required.some(k=>p.getAll(k).length!==1)||p.getAll('confirmation').length>1||[...p.keys()].some(k=>![...required,'confirmation'].includes(k))||
   !postUuid(p.get('id')!)||!/^(0|[1-9]\d{0,9})$/.test(p.get('revision')!)||!/^[1-9]\d{0,2}$/.test(p.get('hours')!)||!['true','false'].includes(p.get('enabled')!)||!['save','delete'].includes(p.get('action')!))throw new ChatClearError('INVALID_INPUT');
  const id=p.get('id')!,revision=Number(p.get('revision'));
  if(!equal(p.get('csrf')!,chatClearProof(o.token,revision,id)))throw new ChatClearError('REQUEST_REJECTED');
  await saveChatClearSettings(o.pool,{guildId:o.guildId,actorId:o.actorId,token:o.token,id,revision,enabled:p.get('enabled')==='true',channelId:p.get('channel')||null,intervalHours:Number(p.get('hours')),reason:p.get('reason')!,action:p.get('action') as 'save'|'delete',confirmation:p.get('confirmation')??'',readRoles:o.readRoles,readResources:o.readResources});
  views.redirect(p.get('action')==='delete'?'/chat-clear?deleted=1':`/chat-clear?saved=1#clear-${id}`);return;
 }catch(err){
  if(!(err instanceof ChatClearError))throw err;status=['ADMIN_REQUIRED','SESSION_EXPIRED','REQUEST_REJECTED'].includes(err.code)?403:409;
  error=({ADMIN_REQUIRED:'Only Admins and Mods with full access may manage schedules.',SESSION_EXPIRED:'Sign in again before saving.',REQUEST_REJECTED:'Reload and use this page’s controls.',STALE_SETTINGS:'This schedule changed. Copy unsaved values, then reload before saving.',BUSY:'This schedule is processing messages. Try saving again shortly.',CHANNEL_UNAVAILABLE:'Choose a text, announcement, or voice channel where Maru has View Channel, Read Message History, Send Messages, and Manage Messages.',INVALID_INPUT:'Choose a supported channel, a whole number of hours from 1 to 720, and a reason from 1 to 500 characters.',DUPLICATE_CHANNEL:'This channel already has a schedule. Edit that schedule instead.',SCHEDULE_LIMIT:'This server can keep up to 100 schedules.',CONFIRM_DELETE:'Type DELETE to remove this schedule. Existing messages will remain.'} as Record<string,string>)[err.code]??'The schedule could not be saved.';
 }
 const schedules=(await o.pool.query<ChatClearSettings>('SELECT * FROM chat_clear_settings WHERE guild_id=$1 AND NOT deleted ORDER BY updated_at,id LIMIT 100',[o.guildId])).rows;
 let resources:ChatClearResources={channels:[]};try{resources=await o.readResources();}catch{error=error||'Channel details are temporarily unavailable.';}
 const history=new URL(request.url??'/chat-clear',o.origin).searchParams.get('history'),historyId=postUuid(history??'')?history:null;
 const runs=(await o.pool.query<ChatClearRun>(`SELECT * FROM chat_clear_runs WHERE guild_id=$1 ${historyId?'AND schedule_id=$2':''} ORDER BY run_id DESC LIMIT 30`,historyId?[o.guildId,historyId]:[o.guildId])).rows;
 const notices=(await o.pool.query<{schedule_id:string;seconds_before:number;status:string}>(`SELECT n.schedule_id,n.seconds_before,n.status FROM chat_clear_notices n JOIN chat_clear_settings s ON s.guild_id=n.guild_id AND s.id=n.schedule_id AND s.revision=n.revision AND s.next_run_at=n.scheduled_at WHERE n.guild_id=$1 AND NOT s.deleted ORDER BY n.seconds_before DESC`,[o.guildId])).rows;
 const time=(v:Date|string|null)=>v?e(new Date(v).toISOString()):'None';
 const form=(s:ChatClearSettings)=>{
  const p=submitted?.get('id')===s.id?submitted:undefined,enabled=p?p.get('enabled')==='true':s.enabled,channel=p?.get('channel')??s.channel_id??'',hours=p?.get('hours')??s.interval_hours,revision=p?.get('revision')??String(s.revision);
  return `<section class="card" id="clear-${s.id}"><h2>${s.revision?e(resources.channels.find(c=>c.id===s.channel_id)?.name??s.channel_id??'Unconfigured channel'):'Add a clear schedule'}</h2>${s.revision?`<p><strong>${s.enabled?'On':'Off'}</strong> · Every ${s.interval_hours} hours · Next clear (UTC): ${time(s.next_run_at)}</p>`:''}<form method="post" action="/chat-clear"><input type="hidden" name="id" value="${s.id}"><input type="hidden" name="csrf" value="${e(chatClearProof(o.token,Number(revision),s.id))}"><input type="hidden" name="revision" value="${e(revision)}"><fieldset${o.access==='admin'?'':' disabled'}><legend>${s.revision?'Edit schedule':'New schedule'}</legend>
  <label>Schedule<select name="enabled"><option value="false"${!enabled?' selected':''}>Off</option><option value="true"${enabled?' selected':''}>On — delete unpinned messages on schedule</option></select></label>
  <label>Channel to clear<select name="channel"><option value="">Choose a text, announcement, or voice channel</option>${resources.channels.map(c=>`<option value="${e(c.id)}"${c.id===channel?' selected':''}>${e(c.name)}${c.usable?'':' (missing permissions)'}</option>`).join('')}${channel&&!resources.channels.some(c=>c.id===channel)?`<option value="${e(channel)}" selected>Unavailable channel ${e(channel)}</option>`:''}</select></label>
  <label>Clear every (hours)<input type="number" name="hours" min="1" max="720" step="1" required value="${e(hours)}"></label><label>Reason for this change<input name="reason" required maxlength="500" value="${e(p?.get('reason')??'')}"></label><button name="action" value="save">Save clear schedule</button>
  ${s.revision?'<details><summary>Delete this schedule</summary><p>This stops future clearing for this schedule and keeps its sweep history. Messages are not deleted by this control. Enter a reason above, type DELETE below, and confirm.</p><label>Confirmation<input name="confirmation" autocomplete="off"></label><button class="secondary" name="action" value="delete">Delete schedule</button></details>':''}</fieldset></form>${s.revision?`<p><a href="/chat-clear?history=${s.id}#clear-history">View this schedule’s sweep history</a></p><h3>Current countdown</h3>${notices.filter(n=>n.schedule_id===s.id).map(n=>`<p>${n.seconds_before===300?'5 minutes':n.seconds_before===60?'1 minute':'10 seconds'}: ${e(n.status)}</p>`).join('')||'<p>No countdown notices for the next clear yet.</p>'}`:''}</section>`;
 };
 const newId=submitted&&postUuid(submitted.get('id')??'')&&!schedules.some(s=>s.id===submitted!.get('id'))?submitted.get('id')!:randomUUID();
 const blank:ChatClearSettings={guild_id:o.guildId,id:newId,enabled:false,channel_id:null,interval_hours:6,next_run_at:null,revision:0,deleted:false};
 views.html(status,nonce=>layout('Scheduled chat clear',`<div class="hero"><div class="eyebrow">Channel housekeeping</div><h1>Scheduled chat clear</h1><p>Give each selected text channel, announcement channel, or voice channel’s text chat its own clearing interval. Pinned messages are preserved.</p></div>
 ${error?`<div class="notice" role="alert">${e(error)}</div>`:''}${new URL(request.url??'/chat-clear',o.origin).searchParams.has('saved')?'<div class="notice">Schedule saved.</div>':''}
 <p>Each schedule has its own On/Off switch, timer, next clear, and countdown. Only its selected channel is cleared. Each channel can have one saved schedule; up to 100 schedules can be configured.</p><p>Default: 6 hours. Choose 1–720 hours per channel. Enabling or changing one schedule starts its full interval; unchanged saves keep its deadline. Other schedules keep their existing timers.</p>
 <p>Each sweep removes all unpinned messages present when it starts, including staff and bot messages. Messages posted during the sweep wait for the next one. Voice participants stay connected. Deleted messages cannot be restored.</p>
 <p>Countdowns are posted about 5 minutes, 1 minute, and 10 seconds before clearing, without pings. A missed first warning starts a fresh five-minute countdown. An unconfirmed first warning blocks deletion for that schedule; switch it Off and save, then On and save to reset. Work is shared fairly across due schedules; busy channels or Discord delays can delay notices and clearing.</p>
 <p>Forum/media posts, threads, stage channels, and categories are not selectable. Pinned messages and system messages that cannot be deleted are preserved. Switching Off or deleting one schedule cancels its further batches; a deletion already dispatched may finish.</p>
 <h2>Your schedules</h2>${schedules.map(form).join('')||'<p>No clear schedules yet.</p>'}${form(blank)}
 <h2 id="clear-history">Recent sweeps${historyId?' for this schedule':''}</h2>${historyId?'<p><a href="/chat-clear#clear-history">Show all schedules</a></p>':''}<div class="table-wrap"><table><thead><tr><th>Channel / started UTC</th><th>Status</th><th>Removed or already absent</th><th>Preserved</th></tr></thead><tbody>${runs.map(r=>`<tr><td>${e(resources.channels.find(c=>c.id===r.channel_id)?.name??r.channel_id)}<div>${time(r.started_at)}</div></td><td>${e(r.status)} · ${e(r.note)}</td><td>${r.removed_or_absent}</td><td>${r.preserved}</td></tr>`).join('')||'<tr><td colspan="4">No sweeps recorded.</td></tr>'}</tbody></table></div>`,nonce,logoutProof(o.token)));
}
