// Deliberately parse only inert title metadata from a bounded response. Never
// execute scripts, fetch page assets, or treat HTML as instructions.
const entities:Record<string,string>={amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' ',rsquo:'’',lsquo:'‘',rdquo:'”',ldquo:'“',ndash:'–',mdash:'—',hellip:'…',copy:'©',reg:'®',trade:'™',bull:'•',times:'×'};
export function titleText(value:string){
 const text=value.slice(0,4096).replace(/<[^>]*>/g,' ').replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]+);/gi,(raw,key:string)=>{
  if(!key.startsWith('#'))return Object.hasOwn(entities,key.toLowerCase())?entities[key.toLowerCase()]!:raw;
  const n=key[1]?.toLowerCase()==='x'?Number.parseInt(key.slice(2),16):Number.parseInt(key.slice(1),10);
  return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):'';
 }).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
 let result='';for(const char of text){if(result.length+char.length>100)break;result+=char;}return result.trim();
}
function tagEnd(html:string,start:number){
 let quote='';for(let n=start;n<html.length&&n<start+8192;n++){
  const char=html[n]!;if(quote){if(char===quote)quote='';}else if(char==='"'||char==="'")quote=char;else if(char==='>')return n;
 }return -1;
}
function inertHtml(body:string){
 const lower=body.replace(/[A-Z]/g,char=>char.toLowerCase()),blocks=/<!--|<(script|style|template)\b/gi;let cursor=0,result='',match:RegExpExecArray|null;
 while((match=blocks.exec(body))){
  result+=body.slice(cursor,match.index);const comment=match[0]==='<!--',closing=comment?'-->':'</'+match[1]!.toLowerCase();
  const at=lower.indexOf(closing,blocks.lastIndex);if(at<0)return result;
  const end=comment?at+3:lower.indexOf('>',at)+1;if(end<=at)return result;
  cursor=end;blocks.lastIndex=end;
 }return result+body.slice(cursor);
}
function elementContent(html:string,name:string){
 const lower=html.replace(/[A-Z]/g,char=>char.toLowerCase()),match=new RegExp('<'+name+'\\b','i').exec(html);if(!match)return undefined;
 const open=tagEnd(html,match.index),close=lower.indexOf('</'+name,open+1);if(open<0||close<0||close-open>8192)return undefined;return html.slice(open+1,close);
}
export function resourcePageTitle(body:string,contentType:string,url:URL):string|null{
 if(body.length>262144)return null;
 const host=url.hostname.toLowerCase().replace(/^www\./,''),type=contentType.split(';')[0]?.trim().toLowerCase();
 let values:string[]=[];
 if(type==='application/json'&&['youtube.com','m.youtube.com'].includes(host)&&url.pathname==='/oembed'){
  try{const json=JSON.parse(body);if(typeof json?.title==='string')values=[json.title];}catch{}
 }else if(type==='text/html'||type==='application/xhtml+xml'){
  const html=inertHtml(body);
  const meta=new Map<string,string>();
  const starts=/<meta\b/gi;let start:RegExpExecArray|null,count=0;
  while(count++<256&&(start=starts.exec(html))){
   const end=tagEnd(html,start.index);if(end<0)continue;const tag=html.slice(start.index,end+1);starts.lastIndex=end+1;
   const attributes=new Map<string,string>();
   for(const a of tag.matchAll(/([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g))attributes.set(a[1]!.toLowerCase(),a[2]??a[3]??a[4]??'');
   const name=(attributes.get('property')??attributes.get('name')??'').toLowerCase(),content=attributes.get('content');if(content&&!meta.has(name))meta.set(name,content);
  }
  const title=elementContent(html,'title'),heading=elementContent(html,'h1');
  // Cubebrush's product heading excludes the marketplace suffix by design.
  values=[...(host==='cubebrush.co'&&/\/products\//.test(url.pathname)?[heading]:[]),meta.get('og:title'),meta.get('twitter:title'),title,heading].filter((v):v is string=>!!v);
 }
 for(const value of values){
  let text=titleText(value);
  const suffix=host==='cubebrush.co'?/\s+[·|–—-]\s+Cubebrush\s*$/i:host==='youtube.com'||host==='m.youtube.com'?/\s+-\s+YouTube\s*$/i:null;
  if(suffix)text=text.replace(suffix,'').trim();
  if(text&&!/^(?:just a moment|access denied|sign in|log in|login|robot check|page not found|not found|404(?:\b|\s)|service unavailable|attention required|security check|checking your browser|verify you are human)\b/i.test(text)&&!['youtube','cubebrush','gumroad','cloudflare'].includes(text.toLowerCase()))return text;
 }
 return null;
}
