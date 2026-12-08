import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {resourcePageTitle,titleText} from '../src/resource-page-title.js';
import {createResourceLinkChecker,requestResourceHeaders} from '../src/resource-link-check.js';
const product=new URL('https://cubebrush.co/pavlovich/products/ejf2tq');
test('Cubebrush example resolves the actual product name, not URL product ID or marketplace suffix',()=>{
 assert.equal(resourcePageTitle(`<title>ZBrush 4R8 What&#39;s New! · Cubebrush</title><h1>ZBrush 4R8 What's New!</h1>`,'text/html',product),"ZBrush 4R8 What's New!");
 assert.equal(resourcePageTitle(`<title>ZBrush 4R8 What&#39;s New! · Cubebrush</title>`,'text/html',product),"ZBrush 4R8 What's New!");
});
test('Open Graph and Twitter titles take precedence over generic document titles',()=>{
 assert.equal(resourcePageTitle(`<title>Marketplace</title><META content='Resource &amp; Tools' property='og:title'>`,'text/html',new URL('https://example.org/a')),'Resource & Tools');
 assert.equal(resourcePageTitle(`<meta name=twitter:title content="An Artist's Guide">`,'text/html',product),"An Artist's Guide");
});
test('HTML entities, nested heading markup, whitespace and Unicode are normalized without executing anything',()=>{
 assert.equal(resourcePageTitle('<h1>  <span>ZBrush</span> &#x34;R8\nWhat&#39;s&nbsp;New! </h1>','text/html',product),"ZBrush 4R8 What's New!");assert.equal(titleText('A &amp; B &mdash; &#x1F600;'),'A & B — 😀');assert.equal(titleText('&constructor;'),'&constructor;');assert.equal(resourcePageTitle('<script>İ</script><h1>İnsert Brush</h1>','text/html',product),'İnsert Brush');assert.ok(titleText('a'.repeat(99)+'😀').length<=100);assert.doesNotMatch(titleText('a'.repeat(99)+'😀'),/[\ud800-\udbff]$/);
});
test('comments and scripts containing fake metadata are ignored',()=>{
 assert.equal(resourcePageTitle(`<!-- <meta property="og:title" content="Wrong"> --><script>const html='<h1>Wrong</h1>'</script><h1>Actual resource</h1>`,'text/html',product),'Actual resource');
});
test('login, not-found, bot challenge and generic platform titles never replace resource titles',()=>{
 for(const title of ['Just a moment...','Access denied','Sign in','404 Not Found','Page not found','Cloudflare','Cubebrush'])assert.equal(resourcePageTitle(`<title>${title}</title>`,'text/html',product),null);
});
test('binary data, arbitrary JSON, malformed metadata, and over-limit bodies yield no title',()=>{
 for(const [body,type] of [['<title>Binary</title>','application/pdf'],['{"title":"Untrusted JSON"}','application/json'],['<meta property="og:title">','text/html'],['x'.repeat(262145),'text/html']])assert.equal(resourcePageTitle(body!,type!,product),null);
});
test('YouTube oEmbed title is accepted only on the known endpoint and suffix is removed from HTML fallback',()=>{
 assert.equal(resourcePageTitle('{"title":"ZBrush Lessons"}','application/json',new URL('https://www.youtube.com/oembed?format=json')),'ZBrush Lessons');assert.equal(resourcePageTitle('<title>ZBrush Lessons - YouTube</title>','text/html',new URL('https://youtube.com/watch?v=abcdefghijk')),'ZBrush Lessons');
});
test('metadata lookup uses the same pinned addresses and source restriction as availability checks',async()=>{
 let calls=0;const read=createResourceLinkChecker({readTitles:true,resolve:async()=>[{address:'8.8.8.8',family:4}],request:async(url,ip)=>{assert.equal(ip.address,'8.8.8.8');calls++;return calls===1?{status:301,location:'https://www.cubebrush.co/pavlovich/products/ejf2tq'}:{status:200,contentType:'text/html',body:"<h1>ZBrush 4R8 What's New!</h1>"};}});assert.equal((await read(product.href)).title,"ZBrush 4R8 What's New!");assert.equal(calls,2);
 calls=0;const bad=createResourceLinkChecker({readTitles:true,resolve:async()=>[{address:'8.8.8.8',family:4}],request:async()=>{calls++;return {status:302,location:'https://unrelated.org'};}});assert.equal((await bad(product.href)).reason,'OFF_SOURCE_REDIRECT');assert.equal(calls,1);
});
test('YouTube title comes from actual video oEmbed metadata',async()=>{
 const read=createResourceLinkChecker({readTitles:true,resolve:async()=>[{address:'8.8.8.8',family:4}],request:async url=>url.pathname==='/oembed'?{status:200,contentType:'application/json',body:'{"title":"Actual video title"}'}:{status:200,contentType:'text/html',body:'<title>YouTube</title>'}});assert.equal((await read('https://youtu.be/abcdefghijk')).title,'Actual video title');
});
test('transport reads bounded metadata only and closes large or binary responses',async()=>{
 const server=createServer((req,res)=>{
  if(req.url==='/pdf'){res.writeHead(200,{'content-type':'application/pdf'});res.flushHeaders();return;}
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'});res.end('<title>Bounded title</title>'+'x'.repeat(400000));
 });await new Promise<void>(yes=>server.listen(0,'127.0.0.1',yes));try{
  const base=`http://example.org:${(server.address() as AddressInfo).port}`;
  const r=await requestResourceHeaders(new URL(base+'/large'),{address:'127.0.0.1',family:4},AbortSignal.timeout(1000),true);assert.ok(Buffer.byteLength(r.body??'')<=262144);assert.equal(resourcePageTitle(r.body??'',r.contentType??'',new URL(base)),'Bounded title');
  const binary=await requestResourceHeaders(new URL(base+'/pdf'),{address:'127.0.0.1',family:4},AbortSignal.timeout(1000),true);assert.equal(binary.body,undefined);
 }finally{server.closeAllConnections();await new Promise<void>(yes=>server.close(()=>yes()));}
});
test('malformed repeated tags and unclosed script blocks are bounded and never supply fake titles',()=>{
 assert.equal(resourcePageTitle('<script>'+ '<meta property="og:title" content="fake">'.repeat(4000),'text/html',product),null);
 assert.equal(resourcePageTitle('<title>'.repeat(10000),'text/html',product),null);
 assert.equal(resourcePageTitle('<meta content="'.repeat(10000),'text/html',product),null);
});
