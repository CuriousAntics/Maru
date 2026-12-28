import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {workspaceBrand,staffNavigation,dashboardNavigationScript} from '../src/dashboard-navigation.js';
import {layout} from '../src/web-pages.js';
import {scopeServerHtml} from '../src/multi-server-web.js';

test('Moderation contains the requested six pages and each other staff page remains reachable once',()=>{
 const html=staffNavigation('/modmail'),moderation=html.match(/<summary>Moderation<\/summary><div class="nav-menu">([\s\S]*?)<\/div>/)![1]!;
 assert.deepEqual([...moderation.matchAll(/href="([^"]+)"/g)].map(m=>m[1]),['/cases','/automod','/honeypot','/modmail','/links','/raids']);
 const links=[...html.matchAll(/href="([^"]+)"/g)].map(m=>m[1]);assert.equal(links.length,18);assert.equal(new Set(links).size,18);
 for(const path of ['/dashboard','/community','/welcome','/starboards','/forms','/announcements','/stream-alerts','/social-workspace','/custom-commands','/chat-clear','/settings','/action-log'])assert.ok(links.includes(path),path);
 assert.doesNotMatch(html,/resource-import/);
});
test('current nested pages highlight their actual destination and do not mark similarly prefixed pages',()=>{
 assert.match(staffNavigation('/cases/42?tab=history'),/href="\/cases" aria-current="page"/);
 assert.match(staffNavigation('/forms/responses/abc'),/href="\/forms" aria-current="page"/);
 assert.equal((staffNavigation('/dashboard').match(/aria-current/g)??[]).length,1);
 assert.doesNotMatch(staffNavigation('/cases-not-a-page'),/aria-current/);
});
test('all dropdown destinations retain the selected server after scoping',()=>{
 const html=scopeServerHtml(staffNavigation('/modmail'),'166144857503432704');
 assert.ok([...html.matchAll(/href="([^"]+)"/g)].every(m=>m[1]!.startsWith('/g/166144857503432704/')));
 assert.match(html,/href="\/g\/166144857503432704\/modmail" aria-current="page"/);
});
test('server header escapes untrusted names and contains the server name without development badges',()=>{
 const html=workspaceBrand('Empire <script>alert(1)</script>');assert.match(html,/Empire &lt;script&gt;alert\(1\)&lt;\/script&gt;/);assert.doesNotMatch(html,/<script>|Development workspace|class="mark"/);
 assert.match(workspaceBrand(),/Maru/);
});
test('logged-in layout keeps navigation and both static scripts protected by the supplied nonce',()=>{
 const html=layout('Overview','<h1>Overview</h1>','test-nonce','proof');
 assert.match(html,/data-staff-navigation/);assert.equal((html.match(/<script nonce="test-nonce">/g)??[]).length,2);assert.match(html,/<style nonce="test-nonce">/);assert.doesNotMatch(layout('Sign in','<h1>Sign in</h1>','test-nonce'),/data-staff-navigation/);
});
function navigation(){
 const docEvents=new Map<string,(e:any)=>void>(),navEvents=new Map<string,(e:any)=>void>(),focused:number[]=[];
 class Element{inside=false;link=false;closest(){return this.link?this:null;}}
 const groups=[0,1,2].map(id=>({open:false,querySelector:()=>({focus:()=>focused.push(id)})}));
 const nav={querySelectorAll:()=>groups,contains:(el:Element)=>el?.inside===true,addEventListener:(key:string,fn:(e:any)=>void)=>navEvents.set(key,fn)};
 runInNewContext(dashboardNavigationScript,{Element,document:{querySelector:()=>nav,addEventListener:(key:string,fn:(e:any)=>void)=>docEvents.set(key,fn)}});
 return {groups,focused,docEvents,navEvents,Element};
}
test('opening another menu closes the previous menu, and outside clicks close navigation without intercepting the action',()=>{
 const b=navigation();b.groups[0]!.open=true;b.groups[1]!.open=true;b.navEvents.get('toggle')!({target:b.groups[1]});assert.equal(b.groups[0]!.open,false);assert.equal(b.groups[1]!.open,true);
 const outside=new b.Element();b.docEvents.get('click')!({target:outside});assert.ok(b.groups.every(g=>!g.open));
});
test('Escape closes the open menu and restores keyboard focus, while other keys and closed menus are untouched',()=>{
 const b=navigation();let prevented=0;b.groups[2]!.open=true;b.docEvents.get('keydown')!({key:'Tab',preventDefault:()=>prevented++});assert.equal(b.groups[2]!.open,true);b.docEvents.get('keydown')!({key:'Escape',preventDefault:()=>prevented++});assert.deepEqual(b.focused,[2]);assert.equal(prevented,1);b.docEvents.get('keydown')!({key:'Escape',preventDefault:()=>prevented++});assert.equal(prevented,1);
});
test('menu links close their disclosure without preventing normal page navigation and no-navigation pages need no script setup',()=>{
 const b=navigation();b.groups[0]!.open=true;const link=new b.Element();link.inside=true;link.link=true;b.navEvents.get('click')!({target:link});assert.equal(b.groups[0]!.open,false);
 assert.doesNotThrow(()=>runInNewContext(dashboardNavigationScript,{document:{querySelector:()=>null}}));
});
