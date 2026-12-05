export type StreamProviderName='twitch'|'youtube';
export type StreamSource={id:string;name:string;url:string;playlist?:string};
export type StreamEvent={key:string;id:string;title:string;account:string;url:string;publishedAt:string;game:string};
export type StreamProvider={ready:boolean;resolve:(input:string)=>Promise<StreamSource>;poll:(source:StreamSource)=>Promise<StreamEvent[]>;current:(source:StreamSource,event:StreamEvent)=>Promise<boolean>};
export class StreamError extends Error{constructor(public readonly code:string){super(code);}}
export function streamAccount(provider:StreamProviderName,input:string):string{
 if(typeof input!=='string'||input.length>250)throw new StreamError('ACCOUNT');let value=input.trim();
 if(/^https?:\/\//.test(value)){
  let u:URL;try{u=new URL(value);}catch{throw new StreamError('ACCOUNT');}
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash)throw new StreamError('ACCOUNT');
  if(provider==='twitch'&&!['twitch.tv','www.twitch.tv'].includes(u.hostname)||provider==='youtube'&&!['youtube.com','www.youtube.com'].includes(u.hostname))throw new StreamError('ACCOUNT');
  value=u.pathname.replace(/^\//,'').replace(/\/$/,'');if(provider==='youtube')value=value.replace(/^channel\//,'');
 }
 if(provider==='twitch'){if(!/^[a-zA-Z0-9_]{1,25}$/.test(value))throw new StreamError('ACCOUNT');return value.toLowerCase();}
 if(!/^UC[A-Za-z0-9_-]{22}$/.test(value)&&!/^@[\p{L}\p{N}_.-]{3,40}$/u.test(value))throw new StreamError('ACCOUNT');return value;
}
const text=(v:unknown,max:number)=>typeof v==='string'?v.slice(0,max):'';
const timestamp=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
export function createStreamProviders(config:{twitchClientId?:string;twitchClientSecret?:string;youtubeKey?:string},fetcher:typeof fetch=fetch):Record<StreamProviderName,StreamProvider>{
 async function json(url:string,init:RequestInit={}):Promise<any>{
  try{const response=await fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(12000)});if(!response.ok){const code=response.status===401?'PROVIDER_AUTH':response.status===403?'PROVIDER_ACCESS':response.status===429?'PROVIDER_LIMIT':'PROVIDER_UNAVAILABLE';await response.body?.cancel();throw new StreamError(code);}
   if(Number(response.headers.get('content-length')??0)>2097152){await response.body?.cancel();throw new StreamError('PROVIDER_DATA');}
   if(!response.body)throw new StreamError('PROVIDER_DATA');let size=0;const chunks:Uint8Array[]=[];for await(const chunk of response.body){size+=chunk.byteLength;if(size>2097152)throw new StreamError('PROVIDER_DATA');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch(e){if(e instanceof StreamError)throw e;throw new StreamError('PROVIDER_UNAVAILABLE');}
 }
 let access='',expires=0,validated=0,tokenWork:Promise<string>|undefined;
 async function token():Promise<string>{
  if(!config.twitchClientId||!config.twitchClientSecret)throw new StreamError('NOT_READY');
  if(access&&Date.now()<expires&&Date.now()-validated<3500000)return access;
  if(tokenWork)return tokenWork;
  tokenWork=(async()=>{
   if(access&&Date.now()<expires){try{const v=await json('https://id.twitch.tv/oauth2/validate',{headers:{authorization:'OAuth '+access}});if(v.client_id!==config.twitchClientId||!Number.isFinite(v.expires_in))throw new StreamError('PROVIDER_AUTH');validated=Date.now();expires=Date.now()+Math.max(0,v.expires_in-60)*1000;return access;}catch(e){access='';if(!(e instanceof StreamError)||e.code!=='PROVIDER_AUTH')throw e;}}
   const r=await json('https://id.twitch.tv/oauth2/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:config.twitchClientId!,client_secret:config.twitchClientSecret!,grant_type:'client_credentials'})});
   if(typeof r.access_token!=='string'||!r.access_token||!Number.isFinite(r.expires_in)||r.expires_in<=60)throw new StreamError('PROVIDER_AUTH');const validatedToken=await json('https://id.twitch.tv/oauth2/validate',{headers:{authorization:'OAuth '+r.access_token}});if(validatedToken.client_id!==config.twitchClientId)throw new StreamError('PROVIDER_AUTH');access=r.access_token;validated=Date.now();expires=Date.now()+(r.expires_in-60)*1000;return access;
  })();try{return await tokenWork;}finally{tokenWork=undefined;}
 }
 async function twitch(path:string,params:Record<string,string>){const url=new URL('https://api.twitch.tv/helix/'+path);url.search=new URLSearchParams(params).toString();try{return await json(url.href,{headers:{'client-id':config.twitchClientId??'',authorization:'Bearer '+await token()}});}catch(e){if(e instanceof StreamError&&e.code==='PROVIDER_AUTH')access='';throw e;}}
 async function yt(path:string,params:Record<string,string>){if(!config.youtubeKey)throw new StreamError('NOT_READY');const url=new URL('https://www.googleapis.com/youtube/v3/'+path);url.search=new URLSearchParams(params).toString();return json(url.href,{headers:{'x-goog-api-key':config.youtubeKey}});}
 const providers:Record<StreamProviderName,StreamProvider>={twitch:{ready:!!config.twitchClientId&&!!config.twitchClientSecret,
  resolve:async input=>{const login=streamAccount('twitch',input),r=await twitch('users',{login}),u=r.data?.[0];if(!u||!/^\d{1,25}$/.test(u.id)||!/^[a-zA-Z0-9_]{1,25}$/.test(u.login)||u.login.toLowerCase()!==login)throw new StreamError('ACCOUNT_NOT_FOUND');return {id:u.id,name:text(u.display_name,100)||u.login,url:'https://www.twitch.tv/'+u.login.toLowerCase()};},
  poll:async source=>{if(!/^\d{1,25}$/.test(source.id))throw new StreamError('PROVIDER_DATA');const r=await twitch('streams',{user_id:source.id,first:'1'});if(!Array.isArray(r.data))throw new StreamError('PROVIDER_DATA');if(!r.data.length)return [];const s=r.data[0],at=timestamp(s.started_at);if(s.user_id!==source.id||!/^\d{1,25}$/.test(s.id)||!/^[a-zA-Z0-9_]{1,25}$/.test(s.user_login)||!at)throw new StreamError('PROVIDER_DATA');if(s.type!=='live')return [];return [{key:'twitch:'+source.id+':'+s.id,id:s.id,title:text(s.title,140),account:text(s.user_name,100)||source.name,url:'https://www.twitch.tv/'+s.user_login.toLowerCase(),publishedAt:at,game:text(s.game_name,100)}];},
  current:async(source,event)=>(await providers.twitch.poll(source)).some(e=>e.key===event.key),
 },youtube:{ready:!!config.youtubeKey,
  resolve:async input=>{const account=streamAccount('youtube',input),r=await yt('channels',{part:'snippet,contentDetails',...(account.startsWith('@')?{forHandle:account}:{id:account}),maxResults:'1'}),c=r.items?.[0];if(!c||!/^UC[A-Za-z0-9_-]{22}$/.test(c.id)||!account.startsWith('@')&&c.id!==account||!/^UU[A-Za-z0-9_-]{22}$/.test(c.contentDetails?.relatedPlaylists?.uploads))throw new StreamError('ACCOUNT_NOT_FOUND');return {id:c.id,name:text(c.snippet?.title,100)||c.id,url:'https://www.youtube.com/channel/'+c.id,playlist:c.contentDetails.relatedPlaylists.uploads};},
  poll:async source=>{if(!/^UC[A-Za-z0-9_-]{22}$/.test(source.id)||!/^UU[A-Za-z0-9_-]{22}$/.test(source.playlist??''))throw new StreamError('PROVIDER_DATA');const r=await yt('playlistItems',{part:'contentDetails',playlistId:source.playlist!,maxResults:'50'});if(!Array.isArray(r.items))throw new StreamError('PROVIDER_DATA');const ids=[...new Set<string>(r.items.map((i:any)=>i.contentDetails?.videoId).filter((id:unknown)=>typeof id==='string'&&/^[A-Za-z0-9_-]{11}$/.test(id)))];if(!ids.length)return [];return videos(source,ids);},
  current:async(source,event)=>(await videos(source,[event.id])).some(e=>e.key===event.key),
 }};
 async function videos(source:StreamSource,ids:string[]):Promise<StreamEvent[]>{if(ids.some(id=>!/^[A-Za-z0-9_-]{11}$/.test(id)))throw new StreamError('PROVIDER_DATA');const r=await yt('videos',{part:'snippet,status,liveStreamingDetails',id:ids.join(',')});if(!Array.isArray(r.items))throw new StreamError('PROVIDER_DATA');return r.items.flatMap((v:any)=>{const at=timestamp(v.snippet?.publishedAt);if(!ids.includes(v.id)||v.snippet?.channelId!==source.id||v.status?.privacyStatus!=='public'||!at||v.snippet?.liveBroadcastContent==='upcoming'||v.snippet?.liveBroadcastContent==='live'||v.liveStreamingDetails&&!v.liveStreamingDetails.actualEndTime)return [];return [{key:'youtube:'+source.id+':'+v.id,id:v.id,title:text(v.snippet.title,140),account:source.name,url:'https://www.youtube.com/watch?v='+v.id,publishedAt:at,game:''}];});}
 return providers;
}
