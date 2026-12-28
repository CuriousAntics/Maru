import {randomUUID} from 'node:crypto';
import {digest} from './web-security.js';
import type {APIMessage,RESTPostAPIGuildForumThreadsJSONBody} from 'discord.js';
export type ResourceTag={id:string;name:string;moderated?:boolean};
export type ResourceItem={id:string;guild_id:string;import_id:string;url_key:string;url:string;source_message:string;author_name:string;author_username:string;author_id:string;source_text:string;source_date:string;title:string;tags:string[];revision:number;status:string;thread_id:string|null;error:string|null;original_link_state?:string;original_link_reason?:string|null;original_restore_archive?:boolean;modo_state?:string;modo_reason?:string|null;archive_state?:string;archive_reason?:string|null;title_manual?:boolean;title_job_state?:string;title_job_previous?:string|null;title_job_title?:string|null;title_job_reason?:string|null;recovery_state?:string;recovery_reason?:string|null;cleanup_state?:string;cleanup_reason?:string|null;link_state?:string;link_reason?:string|null;link_http_status?:number|null;link_checked_at?:Date|string|null};
// Six calendar months in UTC, clamping month-end dates (e.g. Aug 31 -> Feb 28).
// The original source timestamp is authoritative, never the new forum snowflake.
export function resourceArchiveAge(sourceDate:string,now=new Date()):'old'|'recent'|'invalid'{
 const shared=Date.parse(sourceDate);if(!Number.isFinite(shared)||!Number.isFinite(now.getTime()))return 'invalid';
 const cutoff=new Date(now.getTime()),day=cutoff.getUTCDate();cutoff.setUTCDate(1);cutoff.setUTCMonth(cutoff.getUTCMonth()-6);
 const last=new Date(cutoff.getTime());last.setUTCMonth(last.getUTCMonth()+1);last.setUTCDate(0);cutoff.setUTCDate(Math.min(day,last.getUTCDate()));
 return shared<cutoff.getTime()?'old':'recent';
}
export function isModoResource(title:string,url:string):boolean{
 let decoded=url;try{decoded=decodeURIComponent(url);}catch{}
 return /(?:^|[^a-z0-9])modo(?:[ -]?\d{1,4}(?:\.\d+)?)?(?=$|[^a-z0-9])/i.test(title.normalize('NFKC')+'\n'+decoded);
}
export function excludedResourceReason(title:string,url:string):string|null{return excludedResourcePlatform(url)?'LINK_PLATFORM':isModoResource(title,url)?'LINK_MODO':null;}
export function excludedResourcePlatform(value:string):string|null{
 try{const u=new URL(value);if(!['http:','https:'].includes(u.protocol))return null;const host=u.hostname.toLowerCase().replace(/\.$/,'');
  for(const [name,domains]of [['Facebook',['facebook.com','fb.watch','fb.com']],['Twitch',['twitch.tv']],['ArtStation',['artstation.com']]] as const)if(domains.some(domain=>host===domain||host.endsWith('.'+domain)))return name;
 }catch{}return null;
}
export function resourceKey(value:string):string|null{
 try{
  const u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||value.length>2000)return null;
  u.protocol='https:';u.hostname=u.hostname.toLowerCase().replace(/^www\./,'');
  if(['youtube.com','m.youtube.com','youtu.be'].includes(u.hostname)){
   const video=u.hostname==='youtu.be'?u.pathname.split('/')[1]:u.searchParams.get('v')||/^\/(?:shorts|embed|live)\/([^/]+)/.exec(u.pathname)?.[1];
   if(video&&/^[\w-]{11}$/.test(video))return `https://youtube.com/watch?v=${video}`;
  }
  if(u.hostname==='twitter.com')u.hostname='x.com';
  for(const key of [...u.searchParams.keys()])if(/^(utm_.+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid)$/i.test(key))u.searchParams.delete(key);
  u.searchParams.sort();if(!/^#(?:\/|!)/.test(u.hash))u.hash='';u.pathname=u.pathname.replace(/\/+$/,'')||'/';return u.href;
 }catch{return null;}
}
export function resourceUrls(text:string){
 const urls=new Map<string,string>();
 for(const match of text.matchAll(/https?:\/\/[^\s<>"`\u0000-\u001f]+/gi)){
  let raw=match[0].replace(/[.,;:!?]+$/,'');
  for(const [open,close]of [['(',')'],['[',']'],['{','}']])while(raw.endsWith(close!)&&raw.split(close!).length>raw.split(open!).length)raw=raw.slice(0,-1);
  const key=resourceKey(raw);if(key&&!urls.has(key))urls.set(key,raw);
 }return [...urls].map(([key,url])=>({key,url}));
}
const tagRules:[string,RegExp][]=[
 ['Blender',/\bblender\b/i],['Unreal',/\b(unreal|ue[45])\b/i],['Unity',/\bunity(?:3d)?\b/i],
 ['Substance Designer',/\bsubstance(?:[\s_-]+3d)?[\s_-]*designer\b|\bdesigner\b.*\bsubstance\b/i],['Substance Painter',/\bsubstance(?:[\s_-]+3d)?[\s_-]*painter\b|\bpainter\b.*\bsubstance\b/i],
 ['Zbrush',/\bzbrush\b|\bpixologic\b/i],['3D Coat',/\b3d[\s_-]*coat\b/i],['Maya',/\bmaya\b/i],['Houdini',/\bhoudini\b|\bsidefx\b/i],
 ['Hardware',/\bhardware\b|\b(?:gpu|cpu|graphics card|workstation)\b/i],['Models',/\b(?:models?|meshes|sketchfab|polyhaven|3d[\s_-]*assets?)\b/i],
 ['Materials',/\b(?:materials?|textures?|shaders?|pbr|ambientcg)\b/i],['Plugins',/\b(?:plug[\s_-]*ins?|add[\s_-]*ons?|extensions?)\b/i],
 ['Tutorials',/\b(?:tutorials?|lessons?|courses?|how[\s_-]*to|learning|learn)\b/i],['References',/\b(?:references?|ref[\s_-]*sheets?|anatomy)\b/i],
 ['Workflow',/\b(?:workflows?|pipelines?|breakdowns?)\b/i],['Talks',/\b(?:talks?|lectures?|presentations?|gdc|siggraph)\b/i],['Article',/\b(?:articles?|blogs?|write[\s_-]*ups?)\b/i],
];
const tagName=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
export function suggestResourceTags(text:string,tags:ResourceTag[]){
 const result:string[]=[];for(const [name,pattern]of tagRules){const tag=tags.find(t=>tagName(t.name)===tagName(name));if(tag&&pattern.test(text))result.push(tag.id);if(result.length===5)break;}
 if(!result.length){const other=tags.find(t=>tagName(t.name)==='other');if(other)result.push(other.id);}return result;
}
export function resourceCandidate(m:APIMessage,url:{key:string;url:string},tags:ResourceTag[]):Omit<ResourceItem,'guild_id'|'import_id'|'revision'|'status'|'thread_id'|'error'> {
 const embed=m.embeds?.find(e=>e.url&&resourceKey(e.url)===url.key);
 const line=m.content.split('\n').find(s=>s.includes(url.url))?.replace(/https?:\/\/\S+/g,'').replace(/[<>\[\]()]/g,'').trim();
 let fallback='';try{const u=new URL(url.url);fallback=decodeURIComponent(u.pathname.split('/').filter(Boolean).pop()||u.hostname).replace(/[-_]+/g,' ');}catch{}
 const title=(embed?.title?.trim()||line||fallback||new URL(url.url).hostname).replace(/[\r\n\t\0]/g,' ').slice(0,100).trim()||'Resource';
 return {id:randomUUID(),url_key:digest(url.key),url:url.url,source_message:m.id,author_name:(m.author.global_name||m.author.username).slice(0,100),author_username:m.author.username.slice(0,100),author_id:m.author.id,source_text:m.content,source_date:m.timestamp,title,tags:suggestResourceTags(`${title}\n${url.url}\n${embed?.description??''}\n${m.content}`,tags)};
}
export const importMarker=(id:string)=>`Maru resource import · ${id}`;
const literal=(s:string)=>s.replace(/([\\*_~`|>\[\]])/g,'\\$1').replace(/@/g,'@\u200b');
export function resourcePost(item:ResourceItem,source:string){
 const long=item.source_text.length>4000;
 const body:RESTPostAPIGuildForumThreadsJSONBody={name:item.title,applied_tags:item.tags,message:{content:item.url,allowed_mentions:{parse:[],replied_user:false},embeds:[{description:long?'The full original message is attached as original-message.txt.':item.source_text||'(No accompanying text.)',fields:[{name:'Originally shared by',value:`${literal(item.author_name)} · @${literal(item.author_username)}\nUser ID: ${item.author_id}`},{name:'Original message',value:`https://discord.com/channels/${item.guild_id}/${source}/${item.source_message}`},{name:'Originally posted',value:item.source_date}],footer:{text:importMarker(item.id)},color:0xe6ad73}]}};
 return {body,files:long?[{name:'original-message.txt',data:Buffer.from(item.source_text,'utf8')}]:[]};
}
