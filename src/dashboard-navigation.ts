import {escapeHtml as e} from './web-security.js';

const groups=[
 {name:'Moderation',links:[['Moderation cases','/cases'],['AutoMod','/automod'],['Honeypot','/honeypot'],['Modmail','/modmail'],['Link protection','/links'],['Raid response','/raids']]},
 {name:'Community',links:[['Community roles','/community'],['Welcome messages','/welcome'],['Starboard','/starboards'],['Forms','/forms']]},
 {name:'Publishing',links:[['Announcements','/announcements'],['Stream alerts','/stream-alerts'],['Social workspace','/social-workspace']]},
 {name:'Automation',links:[['Custom commands','/custom-commands'],['Scheduled chat clear','/chat-clear']]},
 {name:'Administration',links:[['Server settings','/settings'],['Action log','/action-log']]},
] as const;

export function workspaceBrand(serverName?:string){
 return serverName===undefined?'<a class="brand" href="/" data-workspace-brand><span class="mark" aria-hidden="true">M</span><span>Maru</span></a>':`<a class="brand server-brand" href="/dashboard" data-workspace-brand>${e(serverName)}</a>`;
}
export function staffNavigation(currentPath=''){
 const path=currentPath.split(/[?#]/)[0]??'';
 const link=(label:string,href:string,css='')=>`<a href="${href}"${css?` class="${css}"`:''}${path===href||href!=='/dashboard'&&path.startsWith(href+'/')?' aria-current="page"':''}>${label}</a>`;
 return `<nav class="staff-nav" aria-label="Staff navigation" data-staff-navigation>${link('Overview','/dashboard','nav-overview')}${groups.map(group=>`<details class="nav-group" name="staff-navigation"><summary>${group.name}</summary><div class="nav-menu">${group.links.map(([label,href])=>link(label,href)).join('')}</div></details>`).join('')}</nav>`;
}
// Static enhancement only; native disclosure controls work with JavaScript disabled.
export const dashboardNavigationScript=`(() => {
 const nav=document.querySelector('[data-staff-navigation]');if(!nav)return;
 const groups=Array.from(nav.querySelectorAll('details'));
 const close=except=>{for(const group of groups)if(group!==except)group.open=false;};
 nav.addEventListener('toggle',event=>{if(groups.includes(event.target)&&event.target.open)close(event.target);},true);
 document.addEventListener('click',event=>{if(!nav.contains(event.target))close();});
 nav.addEventListener('click',event=>{if(event.target instanceof Element&&event.target.closest('.nav-menu a'))close();});
 document.addEventListener('keydown',event=>{if(event.key!=='Escape')return;const open=groups.find(group=>group.open);if(!open)return;close();open.querySelector('summary')?.focus();event.preventDefault();});
})();`;
