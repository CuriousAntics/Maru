import {lookup} from 'node:dns/promises';
import {BlockList,isIP} from 'node:net';
import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {resourcePageTitle} from './resource-page-title.js';
import {resourceKey} from './resource-links.js';

export type ResourceLinkCheck={state:'working'|'broken'|'review';reason:string;httpStatus:number|null;title?:string};
type Address={address:string;family:number};
type Headers={status:number;location?:string;body?:string;contentType?:string};
type CheckOptions={readTitles?:boolean;resolve?:(host:string)=>Promise<Address[]>;request?:(url:URL,address:Address,signal:AbortSignal)=>Promise<Headers>;timeoutMs?:number};
const blocked=new BlockList();
for(const [address,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]] as const)blocked.addSubnet(address,prefix,'ipv4');
const globalV6=new BlockList();globalV6.addSubnet('2000::',3,'ipv6');
for(const [address,prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]] as const)blocked.addSubnet(address,prefix,'ipv6');
export function publicResourceAddress(address:string){const family=isIP(address);return family===4?!blocked.check(address,'ipv4'):family===6&&globalV6.check(address,'ipv6')&&!blocked.check(address,'ipv6');}
function target(value:string){
 const u=new URL(value);u.hash='';const host=u.hostname.replace(/^\[|\]$/g,'').toLowerCase().replace(/\.$/,'');
 if(value.length>2000||!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port||!host||!isIP(host)&&(!host.includes('.')||/(?:^|\.)(?:localhost|local|internal|invalid|test|example)$/.test(host)))throw Error('UNSAFE_TARGET');
 if(isIP(host)&&!publicResourceAddress(host))throw Error('UNSAFE_TARGET');return u;
}
// Connect to the validated address, retaining the original hostname for Host and TLS verification.
// Default checks stop at headers. Metadata mode reads at most 256 KiB of HTML/JSON;
// page scripts/assets and cookies are never requested.
export function requestResourceHeaders(url:URL,address:Address,signal:AbortSignal,readBody=false):Promise<Headers>{
 return new Promise((resolve,reject)=>{
  const req=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{method:'GET',agent:false,signal,maxHeaderSize:16384,headers:{'user-agent':'Maru-Resource-Link-Check/1.0',accept:'*/*','accept-encoding':'identity'},lookup:(_host,options,callback)=>{
   if(options.all)callback(null,[{address:address.address,family:address.family}]);else callback(null,address.address,address.family);
  }},res=>{
   const headers:Headers={status:res.statusCode??0,location:res.headers.location,contentType:res.headers['content-type']??''};
   res.on('error',()=>{resolve(headers);res.destroy();});
   if(!readBody||headers.status<200||headers.status>=300||!/^application\/(?:json|xhtml\+xml)|^text\/html/i.test(headers.contentType??'')||res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){resolve(headers);res.destroy();return;}
   const chunks:Buffer[]=[];let size=0;
   const finish=()=>{
    const match=/charset=["']?([^;"'\s]+)/i.exec(headers.contentType??'');
    try{headers.body=new TextDecoder(match?.[1]??'utf-8').decode(Buffer.concat(chunks));}catch{}
    resolve(headers);res.destroy();
   };
   res.on('data',(chunk:Buffer)=>{const available=262144-size;if(available>0){const part=Buffer.from(chunk).subarray(0,available);chunks.push(part);size+=part.length;}if(size>=262144)finish();});res.on('end',finish);
  });
  req.on('error',reject);req.end();
 });
}
// Do not infer ownership from a shared parent-domain suffix. Only exact hosts,
// their www form, and these explicit source aliases count as the same source.
export function sameResourceSource(original:URL,destination:URL){
 const host=(url:URL)=>url.hostname.toLowerCase().replace(/\.$/,'').replace(/^www\./,'');
 const a=host(original),b=host(destination);
 // Legacy Gumroad product URLs move to the creator's storefront. The product
 // slug must remain identical; never allow a different product or another host.
 const gumroad=(host:string)=>host==='gumroad.com'||/^[a-z0-9-]+\.gumroad\.com$/.test(host);
 if(a!==b&&gumroad(a)&&gumroad(b)&&(a==='gumroad.com'||b==='gumroad.com')){
  const product=(url:URL)=>/^\/l\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  return !!product(original)&&product(original)===product(destination);
 }
 const youtube=new Set(['youtu.be','youtube.com','m.youtube.com']);
 if(youtube.has(a)&&youtube.has(b)){
  const video=(url:URL)=>{const key=resourceKey(url.href);return key&&/^https:\/\/youtube\.com\/watch\?v=([\w-]{11})$/.exec(key)?.[1];};
  const id=video(original);return !id||video(destination)===id;
 }
 return a===b;
}
const result=(state:ResourceLinkCheck['state'],reason:string,httpStatus:number|null=null):ResourceLinkCheck=>({state,reason,httpStatus});
export function createResourceLinkChecker(options:CheckOptions={}){
 const resolve=options.resolve??(host=>lookup(host,{all:true,verbatim:true})),request=options.request??((url,address,signal)=>requestResourceHeaders(url,address,signal,options.readTitles));
 return async(value:string):Promise<ResourceLinkCheck>=>{
  const controller=new AbortController(),signal=controller.signal;
  const timer=setTimeout(()=>controller.abort(),options.timeoutMs??12000);
  // Bound DNS as well as HTTP; DNS itself has no AbortSignal API.
  const bounded=<T>(work:()=>Promise<T>)=>new Promise<T>((yes,no)=>{
   const abort=()=>no(Error('TIMEOUT'));if(signal.aborted){abort();return;}signal.addEventListener('abort',abort,{once:true});
   Promise.resolve().then(work).then(yes,no).finally(()=>signal.removeEventListener('abort',abort));
  });
  try{
   async function probe(start:string):Promise<ResourceLinkCheck>{
    let url=target(start);const original=url;const seen=new Set<string>();
    for(let n=0;n<=5;n++){
     if(seen.has(url.href))return result('review','REDIRECT_LOOP');seen.add(url.href);
     const host=url.hostname.replace(/^\[|\]$/g,''),literal=isIP(host);
     const addresses=literal?[{address:host,family:literal}]:await bounded(()=>resolve(host));
     if(!addresses.length||addresses.length>32||addresses.some(a=>a.family!==isIP(a.address)||!publicResourceAddress(a.address)))return result('review','UNSAFE_TARGET');
     const address=addresses.find(a=>a.family===4)??addresses[0]!;
     const headers=await bounded(()=>request(url,address,signal));
     if([301,302,303,307,308].includes(headers.status)){
      if(!headers.location||n===5)return result('review','REDIRECT_LIMIT',headers.status);
      const next=target(new URL(headers.location,url).href);if(!sameResourceSource(original,next))return result('broken','OFF_SOURCE_REDIRECT',headers.status);if(url.protocol==='https:'&&next.protocol==='http:')return result('review','UNSAFE_TARGET');url=next;continue;
     }
     if(headers.status===404||headers.status===410)return result('broken','HTTP_'+headers.status,headers.status);
     if(headers.status>=200&&headers.status<300){const ok=result('working','HTTP_OK',headers.status),title=options.readTitles?resourcePageTitle(headers.body??'',headers.contentType??'',url):null;return title?{...ok,title}:ok;}
     return result('review','HTTP_RESTRICTED_OR_ERROR',headers.status||null);
    }
    return result('review','REDIRECT_LIMIT');
   }
   const page=await probe(value);if(page.state!=='working')return page;
   // A removed/private YouTube video commonly returns HTTP 200 on its watch page.
   // Its public oEmbed endpoint also has to succeed before that video may be imported.
   const key=resourceKey(value),video=key&&/^https:\/\/youtube\.com\/watch\?v=([\w-]{11})$/.exec(key);
   if(video){const metadata=await probe('https://www.youtube.com/oembed?format=json&url='+encodeURIComponent(key!));if(metadata.state!=='working')return {...metadata,reason:metadata.state==='broken'?'YOUTUBE_UNAVAILABLE':metadata.reason};if(metadata.title)return {...page,title:metadata.title};}
   return page;
  }catch(error){return result('review',signal.aborted?'TIMEOUT':error instanceof Error&&error.message==='UNSAFE_TARGET'?'UNSAFE_TARGET':'NETWORK_OR_TLS');}
  finally{clearTimeout(timer);controller.abort();}
 };
}
export const checkResourceLink=createResourceLinkChecker();

export const checkResourceLinkWithTitles=createResourceLinkChecker({readTitles:true});
