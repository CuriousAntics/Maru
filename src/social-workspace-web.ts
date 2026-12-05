import {randomUUID} from 'node:crypto';
import type {IncomingMessage} from 'node:http';
import type {Pool} from 'pg';
import {AnnouncementError,postUuid} from './announcements.js';
import type {PostStaff} from './announcements.js';
import {ScheduleError} from './post-schedule.js';
import type {PostSchedule} from './post-schedule.js';
import {emptyCaptions,saveSocialDraft,socialNames,socialPlatforms,SocialWorkspaceError} from './social-workspace.js';
import type {SocialDraft,SocialMedia,SocialMediaInfo,SocialPlatform} from './social-workspace.js';
import {equal,escapeHtml as e,formProof,logoutProof} from './web-security.js';
import {layout} from './web-pages.js';

const hidden=(name:string,value:unknown)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
const field=(label:string,name:string,value:unknown,type='text')=>`<label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" value="${e(value)}">`;
const blank=():SocialDraft=>({id:randomUUID(),title:'',platforms:['bluesky','linkedin','instagram'],captions:emptyCaptions(),notes:'',schedule:null,state:'draft',revision:0,updated_by:'',updated_at:new Date()});
const errors:Record<string,string>={INPUT:'Enter a title, select at least one platform, and check field lengths. Captions can be saved up to 4,000 characters each; staff notes up to 2,000.',IMAGE:'Choose up to four JPEG or PNG images, at most 5 MiB each and 40 million pixels each. Saved images must belong to this draft. Image descriptions can use up to 1,000 characters.',STALE:'Another staff member changed or deleted this draft. Copy any unsaved text, then reload the saved version before editing again.',SESSION_EXPIRED:'Sign in again before saving.',STAFF_REQUIRED:'Only Admins and Mods with full access can change drafts.',PROOF:'Reload the page and use its controls.',CONFIRM:'Type DELETE to permanently delete this draft and its images.',NOT_FOUND:'This draft or image is unavailable.',LIMIT:'This server can keep up to 200 drafts, including archived drafts. Delete unused drafts before adding more.',BUSY:'Another change is in progress. Wait briefly and reload.'};

async function body(request:IncomingMessage,origin:string) {
  const type=request.headers['content-type']??'';
  if(request.headers.origin!==origin||!type.startsWith('multipart/form-data;')&&!type.startsWith('application/x-www-form-urlencoded'))throw new SocialWorkspaceError('PROOF');
  const chunks:Buffer[]=[];let bytes=0;
  for await(const chunk of request){const b=Buffer.from(chunk);bytes+=b.length;if(bytes>23068672)throw new SocialWorkspaceError('IMAGE');chunks.push(b);}
  try{return await new Response(Buffer.concat(chunks),{headers:{'content-type':type}}).formData();}
  catch{throw new SocialWorkspaceError('INPUT');}
}

// Static DOM code: draft content only enters textContent or safe image elements.
export const socialPreviewScript=`(() => {
  const form=document.getElementById('social-composer');
  if(!form)return;
  const platforms=['x','bluesky','linkedin','instagram'];
  let localImages=[];
  const refresh=()=>{
    for(const platform of platforms){
      const text=document.getElementById('caption_'+platform).value;
      document.getElementById('preview_'+platform).textContent=text||'No text drafted.';
      document.getElementById('count_'+platform).textContent=text.length+' characters in this draft';
      document.getElementById('card_'+platform).hidden=!form.querySelector('[name="platform"][value="'+platform+'"]').checked;
    }
    for(const image of document.querySelectorAll('[data-saved-image]')){
      const id=image.dataset.savedImage;
      image.hidden=!form.querySelector('[name="keep"][value="'+id+'"]').checked;
      image.alt=document.getElementById('alt_'+id).value;
    }
  };
  form.addEventListener('input',refresh);
  form.addEventListener('change',refresh);
  const upload=document.getElementById('images');
  upload.addEventListener('change',()=>{
    for(const url of localImages)URL.revokeObjectURL(url);
    localImages=[];
    const container=document.getElementById('local-images');container.replaceChildren();
    for(const file of Array.from(upload.files||[]).slice(0,4)){
      if(!['image/jpeg','image/png'].includes(file.type)||file.size>5242880)continue;
      const url=URL.createObjectURL(file);localImages.push(url);
      const img=document.createElement('img');img.src=url;img.alt='Unsaved image: '+file.name;img.className='social-image';container.append(img);
    }
  });
  const zone=document.getElementById('zone');
  if(zone&&!zone.value)zone.value=Intl.DateTimeFormat().resolvedOptions().timeZone;
  refresh();
})();`;

export async function handleSocialWorkspace(request:IncomingMessage,o:PostStaff&{
  pool:Pick<Pool,'query'|'connect'>; origin:string; access:'admin'|'moderator';
},views:{html:(status:number,render:(nonce:string)=>string)=>void;redirect:(path:string)=>void;image:(media:SocialMedia)=>void}) {
  const url=new URL(request.url??'/social-workspace','http://localhost');
  const imageId=/^\/social-workspace\/media\/([^/]+)$/.exec(url.pathname)?.[1];
  if(imageId) {
    const media=postUuid(imageId)?(await o.pool.query<SocialMedia>('SELECT id,filename,alt_text,mime_type,width,height,data FROM social_draft_media WHERE guild_id=$1 AND id=$2',[o.guildId,imageId])).rows[0]:undefined;
    if(media){views.image(media);return;}
    views.html(404,nonce=>layout('Image unavailable','<h1>Image unavailable</h1><p>This image is no longer available.</p>',nonce,logoutProof(o.token)));return;
  }
  let status=200,error='',editor:SocialDraft|undefined,chosen:Map<string,string>|undefined;
  if(request.method==='POST')try {
    if(o.access!=='admin')throw new SocialWorkspaceError('STAFF_REQUIRED');
    const p=await body(request,o.origin),get=(key:string)=>{const v=p.get(key);if(v!==null&&typeof v!=='string')throw new SocialWorkspaceError('INPUT');return v??'';};
    const allowed=['csrf','id','revision','action','title','platform','notes','state','planned','kind','zone','start','fold','minutes','month_day','weekday','keep','images','confirmation',...socialPlatforms.map(p=>'caption_'+p)];
    for(const key of p.keys())if(!allowed.includes(key)&&!/^alt_[0-9a-f-]{36}$/.test(key)||!['platform','weekday','keep','images'].includes(key)&&p.getAll(key).length!==1)throw new SocialWorkspaceError('INPUT');
    const id=get('id'),revision=get('revision');
    if(!postUuid(id)||!/^(0|[1-9]\d{0,9})$/.test(revision)||!equal(get('csrf'),formProof(o.token,`social-workspace:${id}:${revision}`)))throw new SocialWorkspaceError('PROOF');
    const action=get('action');if(!['save','delete'].includes(action))throw new SocialWorkspaceError('INPUT');
    if(action==='delete') {
      await saveSocialDraft(o.pool,{...o,id,revision:Number(revision),action:'delete',title:'',platforms:[],captions:emptyCaptions(),notes:'',state:'draft',schedule:null,keep:[],uploads:[],confirmation:get('confirmation')});
      views.redirect('/social-workspace?deleted=1');return;
    }
    const strings=(key:string)=>p.getAll(key).map(v=>{if(typeof v!=='string')throw new SocialWorkspaceError('INPUT');return v;});
    const captions=Object.fromEntries(socialPlatforms.map(platform=>[platform,get('caption_'+platform)])) as Record<SocialPlatform,string>;
    editor={...blank(),id,revision:Number(revision),title:get('title'),captions,notes:get('notes'),platforms:strings('platform') as SocialPlatform[],state:get('state') as SocialDraft['state']};
    if(p.has('planned')&&get('planned')!=='true')throw new SocialWorkspaceError('INPUT');
    if(p.has('planned')) {
      for(const value of [get('minutes'),get('month_day'),...strings('weekday')])if(!/^\d{1,6}$/.test(value))throw new SocialWorkspaceError('INPUT');
      editor.schedule={kind:get('kind') as PostSchedule['kind'],zone:get('zone'),start:get('start'),fold:get('fold') as PostSchedule['fold'],minutes:Number(get('minutes')),monthDay:Number(get('month_day')),weekdays:strings('weekday').map(Number)};
    }
    const keep=strings('keep').map(id=>({id,alt:get('alt_'+id)}));chosen=new Map(keep.map(f=>[f.id,f.alt]));
    const uploads:{id:string;filename:string;alt:string;data:Buffer}[]=[];
    for(const file of p.getAll('images')) {
      if(typeof file==='string'){if(file)throw new SocialWorkspaceError('IMAGE');continue;}
      if(!file.name&&!file.size)continue;
      if(uploads.length+keep.length>=4||file.size>5242880)throw new SocialWorkspaceError('IMAGE');
      uploads.push({id:randomUUID(),filename:file.name,alt:'',data:Buffer.from(await file.arrayBuffer())});
    }
    await saveSocialDraft(o.pool,{...o,...editor,action:'save',keep,uploads});
    views.redirect('/social-workspace?edit='+id+'&saved=1');return;
  }catch(err) {
    if(err instanceof SocialWorkspaceError||err instanceof AnnouncementError||err instanceof ScheduleError) {
      status=err instanceof ScheduleError?400:['PROOF','STAFF_REQUIRED','SESSION_EXPIRED'].includes(err.code)?403:err.code==='NOT_FOUND'?404:409;
      error=err instanceof ScheduleError?err.message:errors[err.code]??'This draft could not be saved.';
    }else{status=503;error='Maru could not confirm this save. Check the saved draft before retrying.';}
  }
  const state=['all','archived'].includes(url.searchParams.get('state')??'')?url.searchParams.get('state')!:'draft';
  const pageText=url.searchParams.get('page')??'0',page=/^\d{1,4}$/.test(pageText)?Number(pageText):0;
  const drafts=(await o.pool.query<SocialDraft>(`SELECT * FROM social_drafts WHERE guild_id=$1 AND ($2='all' OR state=$2) ORDER BY updated_at DESC,id LIMIT 51 OFFSET $3`,[o.guildId,state,page*50])).rows;
  if(!editor&&url.searchParams.has('edit')) {
    const id=url.searchParams.get('edit')!;
    editor=postUuid(id)?(await o.pool.query<SocialDraft>('SELECT * FROM social_drafts WHERE guild_id=$1 AND id=$2',[o.guildId,id])).rows[0]:undefined;
    if(!editor){status=404;error=errors.NOT_FOUND!;}
  }
  if(!editor&&url.searchParams.has('new')&&o.access==='admin')editor=blank();
  const media=editor?(await o.pool.query<SocialMediaInfo>('SELECT id,filename,alt_text,mime_type,width,height FROM social_draft_media WHERE guild_id=$1 AND draft_id=$2 ORDER BY position,id',[o.guildId,editor.id])).rows:[];
  let composer='';
  if(editor) {
    const d=editor,s=d.schedule,proof=hidden('csrf',formProof(o.token,`social-workspace:${d.id}:${d.revision}`))+hidden('id',d.id)+hidden('revision',d.revision);
    composer=`<section class="card"><h2>${d.revision?'Edit draft':'Create draft'}</h2><form method="post" action="/social-workspace" enctype="multipart/form-data" id="social-composer">${proof}<fieldset${o.access==='admin'?'':' disabled'}><legend>Social post draft</legend>
    <label for="title">Internal title</label><input id="title" name="title" value="${e(d.title)}" required maxlength="100">
    <fieldset class="channel-choices"><legend>Platforms to prepare</legend>${socialPlatforms.map(platform=>`<label class="channel-choice"><input type="checkbox" name="platform" value="${platform}"${d.platforms.includes(platform)?' checked':''}>${socialNames[platform]}</label>`).join('')}</fieldset>
    <p>Each platform has its own caption. Text for unchecked platforms stays in the draft. Saved captions can use up to 4,000 characters; this is a draft storage limit, not a publishing limit.</p>
    ${socialPlatforms.map(platform=>`<label for="caption_${platform}">${socialNames[platform]} caption</label><textarea id="caption_${platform}" name="caption_${platform}" maxlength="4000" rows="5">${e(d.captions[platform])}</textarea>`).join('')}
    <label for="images">Add images</label><input id="images" name="images" type="file" accept="image/jpeg,image/png" multiple><p>Up to four images, 5 MiB each. JPEG and PNG drafts are supported. Publishing may require a different format or size for a particular platform. Videos and other files are not supported here yet.</p>
    ${media.map(f=>`<div><label class="channel-choice"><input type="checkbox" name="keep" value="${f.id}"${!chosen||chosen.has(f.id)?' checked':''}>Keep ${e(f.filename)} (${f.width} × ${f.height})</label><label for="alt_${f.id}">Image description for ${e(f.filename)}</label><textarea id="alt_${f.id}" name="alt_${f.id}" maxlength="1000">${e(chosen?.get(f.id)??f.alt_text)}</textarea></div>`).join('')}
    <p>New uploads are saved with the draft. Add their image descriptions after saving. Reselect new uploads if validation fails.</p>
    <label for="notes">Staff notes (excluded from post previews)</label><textarea id="notes" name="notes" maxlength="2000" rows="3">${e(d.notes)}</textarea>
    <label for="state">Workspace status</label><select id="state" name="state"><option value="draft"${d.state==='draft'?' selected':''}>Draft</option><option value="archived"${d.state==='archived'?' selected':''}>Archived</option></select>
    <details${s?' open':''}><summary>Planned schedule</summary><p>This records your plan only. No publishing or automatic delivery is scheduled.</p><label class="channel-choice"><input name="planned" type="checkbox" value="true"${s?' checked':''}>Keep a planned schedule</label>
    <label for="kind">Schedule type</label><select id="kind" name="kind">${[['once','Once'],['interval','Fixed interval'],['weekly','Selected weekdays'],['monthly','Day of month']].map(([v,label])=>`<option value="${v}"${s?.kind===v?' selected':''}>${label}</option>`).join('')}</select>
    ${field('Timezone for this draft','zone',s?.zone??'')}<p>New drafts start with your browser timezone. You can choose another IANA timezone, such as America/Denver or Europe/London. Each draft keeps its own timezone.</p>
    ${field('First eligible local date and time','start',s?.start??'','datetime-local')}<label for="fold">When an hour repeats</label><select id="fold" name="fold"><option value="earlier">First occurrence</option><option value="later"${s?.fold==='later'?' selected':''}>Second occurrence</option></select>
    ${field('Interval in minutes (1–525600)','minutes',s?.minutes??60,'number')}
    <fieldset class="channel-choices"><legend>Weekdays</legend>${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day,n)=>`<label class="channel-choice"><input name="weekday" type="checkbox" value="${n}"${(s?.weekdays??[1]).includes(n)?' checked':''}>${day}</label>`).join('')}</fieldset>
    ${field('Monthly day (1–31)','month_day',s?.monthDay??1,'number')}</details>
    <p><button name="action" value="save">Save draft and preview</button></p></fieldset></form></section>
    <section class="card"><h2>Post previews</h2><p>Text and image drafts only. These are approximate previews; platform formatting and publishing checks will be available with account connections. Nothing is sent.</p>
    <div class="grid">${socialPlatforms.map(platform=>`<article class="card" id="card_${platform}"${d.platforms.includes(platform)?'':' hidden'}><h3>${socialNames[platform]}</h3><span class="status">Account not connected</span><p class="case-reason" id="preview_${platform}">${e(d.captions[platform]||'No text drafted.')}</p><p class="small" id="count_${platform}">${d.captions[platform].length} characters in this draft</p>${platform==='instagram'?'<p class="small">Instagram posts will need supported media.</p>':''}</article>`).join('')}</div>
    <h3>Shared draft images</h3><div class="social-images">${media.map(f=>`<img class="social-image" data-saved-image="${f.id}" src="/social-workspace/media/${f.id}" alt="${e(chosen?.get(f.id)??f.alt_text)}" width="${f.width}" height="${f.height}"${chosen&&!chosen.has(f.id)?' hidden':''}>`).join('')}</div><div class="social-images" id="local-images"></div>
    ${s?`<p>Planned only: ${e(s.kind)} from ${e(s.start.replace('T',' '))} (${e(s.zone)}). Nothing is scheduled for delivery.</p>`:''}</section>
    ${d.revision&&o.access==='admin'?`<section class="card"><h2>Delete draft</h2><form method="post" action="/social-workspace">${proof}<label for="confirmation">Type DELETE to permanently remove this draft and its saved images</label><input id="confirmation" name="confirmation" autocomplete="off" required pattern="DELETE"><button class="secondary" name="action" value="delete">Delete draft</button></form></section>`:''}`;
  }
  views.html(status,nonce=>layout('Social media workspace',`<div class="hero"><div class="eyebrow">Prepare now, connect accounts later</div><h1>Social media workspace</h1><p>Draft posts for X, Bluesky, LinkedIn personal profiles, and Instagram. Save captions, images, staff notes, and planned schedules together.</p></div>
    ${error?`<div class="notice" role="alert">${e(error)}</div>`:''}${url.searchParams.has('saved')?'<div class="notice" role="status">Draft saved. Nothing was published or scheduled for delivery.</div>':''}${url.searchParams.has('deleted')?'<div class="notice" role="status">Draft and its images deleted.</div>':''}
    <section class="card"><h2>Account connections</h2><p>Account setup is deferred. This workspace cannot publish, schedule delivery, or connect accounts yet. Keep app passwords and API keys out of drafts and staff notes.</p><ul>${socialPlatforms.map(p=>`<li>${socialNames[p]}: Account not connected</li>`).join('')}</ul></section>
    ${o.access==='admin'?'<p><a class="button" href="/social-workspace?new=1">Create social draft</a></p>':'<p>You can review drafts and previews. Admins and Mods with full access can change them.</p>'}${composer}
    <section class="card"><h2>Saved social drafts</h2><form method="get" action="/social-workspace"><label for="filter_state">Show</label><select id="filter_state" name="state">${[['draft','Drafts'],['archived','Archived'],['all','All']].map(([value,label])=>`<option value="${value}"${state===value?' selected':''}>${label}</option>`).join('')}</select><button>Filter drafts</button></form>
    <div class="table-wrap"><table><thead><tr><th>Title</th><th>Platforms</th><th>Status / plan</th><th>Saved UTC</th></tr></thead><tbody>${drafts.slice(0,50).map(d=>`<tr><td><a href="/social-workspace?edit=${d.id}">${e(d.title)}</a></td><td>${d.platforms.map(p=>e(socialNames[p])).join(', ')}</td><td>${e(d.state)}${d.schedule?`<div>Planned only: ${e(d.schedule.kind)}, ${e(d.schedule.start.replace('T',' '))} (${e(d.schedule.zone)})</div>`:''}</td><td>${e(new Date(d.updated_at).toISOString())}</td></tr>`).join('')||'<tr><td colspan="4">No drafts match this filter.</td></tr>'}</tbody></table></div>
    <div class="pagination">${page?`<a href="/social-workspace?state=${state}&page=${page-1}">Newer drafts</a>`:''}${drafts.length>50?`<a href="/social-workspace?state=${state}&page=${page+1}">Older drafts</a>`:''}</div></section>`,nonce,logoutProof(o.token)).replace('</head>',`<style nonce="${nonce}">.social-images{display:flex;gap:16px;flex-wrap:wrap}.social-image{width:auto;height:auto;max-width:100%;max-height:300px;object-fit:contain;border-radius:10px}.social-image[hidden]{display:none}.card[hidden]{display:none}fieldset{min-width:0}</style></head>`).replace('</body>',`<script nonce="${nonce}">${socialPreviewScript}</script></body>`));
}
