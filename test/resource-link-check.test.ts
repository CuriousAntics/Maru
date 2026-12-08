import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createResourceLinkChecker,publicResourceAddress,requestResourceHeaders} from '../src/resource-link-check.js';
const address={address:'93.184.215.14',family:4};
const resolve=async()=>[address];
for(const ip of ['0.0.0.0','10.1.1.1','100.100.100.200','127.0.0.1','169.254.169.254','172.31.2.3','192.168.1.1','192.0.2.1','198.18.1.1','198.51.100.1','203.0.113.2','224.1.2.3','255.255.255.255','::','::1','::ffff:127.0.0.1','::ffff:8.8.8.8','64:ff9b::a00:1','fe80::1','fc00::1','2001:db8::1','2002:7f00:1::','3fff::1','garbage'])test('blocks non-public address '+ip,()=>assert.equal(publicResourceAddress(ip),false));
for(const ip of ['8.8.8.8','1.1.1.1','93.184.215.14','2606:4700:4700::1111','2001:4860:4860::8888'])test('allows public address '+ip,()=>assert.equal(publicResourceAddress(ip),true));
test('successful GET headers permit a link and connection receives a validated address',async()=>{
 const urls:string[]=[];const check=createResourceLinkChecker({resolve,request:async(url,ip,signal)=>{assert.deepEqual(ip,address);assert.equal(signal.aborted,false);urls.push(url.href);return {status:200};}});
 assert.deepEqual(await check('https://example.org/resource#part'),{state:'working',reason:'HTTP_OK',httpStatus:200});assert.deepEqual(urls,['https://example.org/resource']);
});
for(const status of [404,410])test('confirmed missing response '+status+' is broken',async()=>{
 const check=createResourceLinkChecker({resolve,request:async()=>({status})});assert.deepEqual(await check('https://example.org/a'),{state:'broken',reason:'HTTP_'+status,httpStatus:status});
});
for(const status of [0,300,400,401,403,405,408,429,451,500,503])test('inconclusive response '+status+' is held for review',async()=>{
 const check=createResourceLinkChecker({resolve,request:async()=>({status})});assert.equal((await check('https://example.org/a')).state,'review');
});
test('follows bounded same-website redirects and checks each destination DNS',async()=>{
 const hosts:string[]=[],urls:string[]=[];const check=createResourceLinkChecker({resolve:async host=>{hosts.push(host);return [address];},request:async url=>{urls.push(url.href);return urls.length===1?{status:301,location:'/new'}:urls.length===2?{status:302,location:'https://www.example.org/end'}:{status:200};}});
 assert.equal((await check('http://example.org/old')).state,'working');assert.deepEqual(hosts,['example.org','example.org','www.example.org']);assert.deepEqual(urls,['http://example.org/old','http://example.org/new','https://www.example.org/end']);
});
for(const location of ['http://127.0.0.1/','https://[::1]/','http://169.254.169.254/latest/meta-data','https://private.org/','https://user:pass@example.org/','file:///etc/passwd','https://example.org:8443/','http://example.org/'])test('blocks unsafe redirect '+location,async()=>{
 let calls=0;const check=createResourceLinkChecker({resolve:async host=>host==='private.org'?[{address:'10.0.0.1',family:4}]:[address],request:async()=>{calls++;return {status:302,location};}});assert.notEqual((await check('https://example.org/a')).state,'working');assert.equal(calls,1);
});
for(const url of ['http://2130706433','http://0x7f000001','http://0177.0.0.1','http://[::ffff:127.0.0.1]','http://localhost','http://db.railway.internal','http://example.local','https://user:pass@example.org','ftp://example.org','http://example.org:8080'])test('does not request unsafe target '+url,async()=>{
 let calls=0;const check=createResourceLinkChecker({resolve,request:async()=>{calls++;return {status:200};}});assert.equal((await check(url)).state,'review');assert.equal(calls,0);
});
test('mixed DNS answers and IPv6 private answers fail closed, including redirect rebinding',async()=>{
 for(const answers of [[address,{address:'127.0.0.1',family:4}],[{address:'fd00::1',family:6}],[],[{address:'8.8.8.8',family:6}]]){
  const check=createResourceLinkChecker({resolve:async()=>answers,request:async()=>{throw Error('must not connect');}});assert.equal((await check('https://example.org')).state,'review');
 }
 let resolutions=0,requests=0;const check=createResourceLinkChecker({resolve:async()=>++resolutions===1?[address]:[{address:'10.0.0.1',family:4}],request:async()=>{requests++;return {status:302,location:'/elsewhere'};}});assert.equal((await check('https://example.org/a')).state,'review');assert.equal(requests,1);
});
test('redirect loops and excess hops terminate without permission to publish',async()=>{
 let n=0;let check=createResourceLinkChecker({resolve,request:async()=>({status:302,location:'/a'})});assert.equal((await check('https://example.org/a')).reason,'REDIRECT_LOOP');
 check=createResourceLinkChecker({resolve,request:async()=>({status:302,location:'/r'+ ++n})});assert.equal((await check('https://example.org/a')).reason,'REDIRECT_LIMIT');assert.equal(n,6);
});
test('DNS, TLS and connection errors are inconclusive without leaking error contents',async()=>{
 for(const options of [{resolve:async()=>{throw Error('secret internal DNS detail');}},{resolve,request:async()=>{throw Error('secret TLS detail');}}]){
  const check=createResourceLinkChecker(options);const r=await check('https://example.org');assert.equal(r.state,'review');assert.equal(r.reason,'NETWORK_OR_TLS');assert.doesNotMatch(JSON.stringify(r),/secret/);
 }
});
test('overall timeout bounds stalled DNS and stalled HTTP and aborts network work',async()=>{
 let signal:AbortSignal|undefined;for(const stage of ['dns','http']){
  const check=createResourceLinkChecker({timeoutMs:25,resolve:stage==='dns'?()=>new Promise(()=>{}):resolve,request:async(_u,_a,s)=>{signal=s;return new Promise(()=>{});}});const at=Date.now();assert.equal((await check('https://example.org')).reason,'TIMEOUT');assert.ok(Date.now()-at<1000);
 }assert.equal(signal?.aborted,true);
});
test('YouTube watch pages also require public video metadata availability',async()=>{
 for(const status of [200,404,401,403,429]){
  const urls:string[]=[];const check=createResourceLinkChecker({resolve,request:async url=>{urls.push(url.href);return {status:urls.length===1?200:status};}});const r=await check('https://youtu.be/abcdefghijk?t=5');assert.equal(r.state,status===200?'working':status===404?'broken':'review');assert.match(urls[1]!,/^https:\/\/www.youtube.com\/oembed\?/);assert.equal(new URL(urls[1]!).searchParams.get('url'),'https://youtube.com/watch?v=abcdefghijk');
 }
});
test('transport pins socket DNS while retaining Host, sends no credentials, and stops at headers',async()=>{
 let got=false;const server=createServer((req,res)=>{got=true;assert.equal(req.method,'GET');assert.match(req.headers.host??'',/^example\.org:/);assert.equal(req.headers.cookie,undefined);assert.equal(req.headers.authorization,undefined);res.writeHead(200);res.flushHeaders();});
 await new Promise<void>(yes=>server.listen(0,'127.0.0.1',yes));try{
  // Transport is tested separately with an injected local address. The checker
  // above never permits this address and never exposes an address override to users.
  const url=new URL(`http://example.org:${(server.address() as AddressInfo).port}/large-file`);const r=await requestResourceHeaders(url,{address:'127.0.0.1',family:4},AbortSignal.timeout(1000));assert.equal(r.status,200);assert.equal(got,true);
 }finally{server.closeAllConnections();await new Promise<void>(yes=>server.close(()=>yes()));}
});
test('unrelated redirects are automatically broken and destination is never requested',async()=>{
 for(const destination of ['https://parking.org/','https://example.org.evil.org/','https://some.example.org/','https://other.org/']){
  let calls=0;const check=createResourceLinkChecker({resolve,request:async()=>{calls++;return {status:302,location:destination};}});assert.deepEqual(await check('https://example.org/resource'),{state:'broken',reason:'OFF_SOURCE_REDIRECT',httpStatus:302});assert.equal(calls,1);
 }
});
test('YouTube short links keep their original video identity across source aliases',async()=>{
 for(const [destination,expected] of [['https://www.youtube.com/watch?v=abcdefghijk','working'],['https://m.youtube.com/watch?v=abcdefghijk','working'],['https://youtube.com/watch?v=zyxwvutsrqp','broken'],['https://youtube.com/','broken'],['https://other.org/watch?v=abcdefghijk','broken']] as const){
  let calls=0;const check=createResourceLinkChecker({resolve,request:async()=>++calls===1?{status:302,location:destination}:{status:200}});assert.equal((await check('https://youtu.be/abcdefghijk')).state,expected);
 }
});
test('an intermediate unrelated redirect is rejected even if it might return to the source later',async()=>{
 let calls=0;const check=createResourceLinkChecker({resolve,request:async()=>++calls===1?{status:301,location:'/moved'}:{status:302,location:'https://redirector.org/?to=https://example.org'}});assert.equal((await check('https://example.org/a')).reason,'OFF_SOURCE_REDIRECT');assert.equal(calls,2);
});
test('legacy Gumroad links follow the creator storefront for the exact same product',async()=>{
 const urls:string[]=[];const check=createResourceLinkChecker({resolve,request:async url=>{urls.push(url.href);return urls.length===1?{status:302,location:'https://mdunnam.gumroad.com/l/MonserMash_Tails_01'}:{status:200};}});assert.equal((await check('https://gumroad.com/l/MonserMash_Tails_01')).state,'working');assert.equal(urls.length,2);
});
test('Gumroad source matching rejects different products, creators, homepages and lookalike domains',async()=>{
 for(const [original,destination] of [
  ['https://gumroad.com/l/old','https://creator.gumroad.com/l/different'],
  ['https://gumroad.com/l/old','https://creator.gumroad.com/'],
  ['https://gumroad.com/l/old','https://creator.gumroad.com.evil.org/l/old'],
  ['https://gumroad.com/l/old','https://evilgumroad.com/l/old'],
  ['https://alice.gumroad.com/l/old','https://bob.gumroad.com/l/old'],
  ['https://gumroad.com/l/old','https://multi.creator.gumroad.com/l/old'],
 ]){const check=createResourceLinkChecker({resolve,request:async()=>({status:302,location:destination})});assert.equal((await check(original)).reason,'OFF_SOURCE_REDIRECT');}
});
