// #387: the /account page. One hash-pinned script (like the email page) lists the signed-in account's Orcies from
// GET /api/account/instances and posts release / unlink / signout with the session's CSRF token. Nothing from the API ever
// reaches innerHTML: every value goes in with textContent, and the only link (the address) must start with https://.
// #3242/#3243 [automapal-orcie-fe-3]: spaces the account is a member of (role "member") follow the owned ones, with a
// Member label, an Open link and connected state only; a row with no role is an owner row (before the API sends role).
// Author: automapal-orcie-fe-3
import { createHash } from "node:crypto";
import { ACCOUNT_MESSAGES } from "./i18n.js";
import { LOGO_SVG, PAGE_STYLE } from "./pageLook.js";

export const ACCOUNT_STYLE = [
  "body{align-items:stretch}",
  ".wide{max-width:640px;width:100%;margin:0 auto}",
  ".wide .brand{justify-content:center}",
  ".wide .card{max-width:none;margin:0}",
  ".who{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px;margin:0 0 16px}",
  ".who p{margin:0;color:var(--muted);overflow-wrap:anywhere}",
  ".who button{width:auto;margin:0}",
  "ul.list{list-style:none;margin:0;padding:0}",
  "ul.list>li{border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:0 0 12px}",
  "ul.list h2{font-size:16px;margin:0 0 4px;overflow-wrap:anywhere}",
  "ul.list h2 a{color:var(--accent)}",
  ".meta{color:var(--muted);font-size:13px;margin:0 0 10px}",
  ".dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;background:var(--muted)}",
  ".on .dot{background:#12a150}",
  ".row{display:flex;flex-wrap:wrap;gap:8px}",
  ".row button{width:auto;margin:0}",
  ".ask{margin-top:10px;padding-top:10px;border-top:1px solid var(--line)}",
  "button.danger{color:var(--bad);border-color:var(--bad)}",
  "button[disabled]{opacity:.6;cursor:default}",
  "#s{min-height:1.5em;color:var(--muted)}",
  ".tag{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:0 8px;color:inherit}",
  "a.open{display:inline-flex;align-items:center;min-height:44px;padding:0 4px;color:var(--accent)}",
  "@media (max-width:480px){.row button,.who button{width:100%}}",
].join("");

export const ACCOUNT_SCRIPT = `(()=>{const T=${JSON.stringify(ACCOUNT_MESSAGES)},lang=document.documentElement.lang,M=T[lang]||T.en;`
  + `const f=(k,v)=>M[k].replace(/\\{(\\w+)\\}/g,(a,x)=>v&&Object.prototype.hasOwnProperty.call(v,x)?String(v[x]):a);`
  + `const list=document.getElementById("list"),st=document.getElementById("s"),who=document.getElementById("who"),out=document.getElementById("out");let csrf="";`
  + `const say=t=>{st.textContent=t};`
  + `const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e};`
  + `const day=s=>{const d=new Date(s);return isNaN(d)?"":d.toLocaleString(lang)};`
  + `const call=async(p,m)=>{let r;try{r=await fetch(p,{method:m,credentials:"same-origin",headers:m==="POST"?{"x-orcie-csrf":csrf}:{}})}catch(x){return{s:0,j:{}}}`
  + `if(r.status===401){location.assign("/account/signin");return{s:401,j:{}}}return{s:r.status,j:await r.json().catch(()=>({}))}};`
  + `const busy=(box,on)=>{for(const b of box.querySelectorAll("button"))b.disabled=on};`
  + `const card=(i,n)=>{const own=i.role!=="member",web=typeof i.address==="string"&&i.address.startsWith("https://"),label=i.name||f("unnamed",{n}),li=el("li",i.connected?"on":"");`
  + `const h=el("h2");if(own&&i.name&&web){const a=el("a",0,i.name);a.href=i.address;a.rel="noopener noreferrer";h.append(a)}else h.textContent=i.name||f("no_name");li.append(h);`
  + `if(!i.name)h.append(el("span","meta"," ("+label+")"));`
  + `const m=el("p","meta"),dot=el("span","dot");dot.setAttribute("aria-hidden","true");m.append(dot,i.connected?M.connected:M.offline);if(!own){m.append(" · ",el("span","tag",M.member));li.append(m);`
  + `if(web){const row=el("div","row"),a=el("a","open",M.open);a.href=i.address;a.rel="noopener noreferrer";a.setAttribute("aria-label",f("open_for",{label}));row.append(a);li.append(row)}return li}`
  + `m.append(" · "+(i.last_seen?f("last_seen",{when:day(i.last_seen)}):M.never_seen));if(i.version)m.append(" · "+f("version",{v:i.version}));if(i.linked_at)m.append(" · "+f("linked",{when:day(i.linked_at)}));li.append(m);`
  + `const row=el("div","row"),box=el("div","ask");box.hidden=true;`
  + `const ask=(kind,btn)=>{box.textContent="";box.hidden=false;box.append(el("p",0,f(kind+"_ask",{name:i.name||""})));const r=el("div","row"),no=el("button",0,M.cancel),yes=el("button","danger",M[kind]);`
  + `no.type=yes.type="button";no.onclick=()=>{box.hidden=true;btn.focus()};`
  + `yes.onclick=async()=>{busy(li,true);say(M.working);const r2=await call("/api/account/instances/"+encodeURIComponent(i.instance_id)+"/"+kind,"POST");`
  + `if(r2.s===200){await load(kind==="release"?f("released",{name:r2.j.released||""}):M.unlinked);return}`
  + `busy(li,false);say(r2.s===409?M.already:r2.s===404?M.gone:M.failed);if(r2.s===404||r2.s===409)await load(r2.s===409?M.already:M.gone)};`
  + `r.append(no,yes);box.append(r);no.focus()};`
  + `if(i.name){const b=el("button",0,M.release);b.type="button";b.setAttribute("aria-label",f("release_for",{label}));b.onclick=()=>ask("release",b);row.append(b)}`
  + `{const b=el("button",0,M.unlink);b.type="button";b.setAttribute("aria-label",f("unlink_for",{label}));b.onclick=()=>ask("unlink",b);row.append(b)}`
  + `li.append(row,box);return li};`
  + `async function load(msg){const r=await call("/api/account/instances","GET");if(r.s===401)return;`
  + `if(r.s!==200||!Array.isArray(r.j.instances)){say(M.failed);return}csrf=String(r.j.csrf||"");who.textContent=f("signed_in",{email:r.j.account&&r.j.account.email||""});list.textContent="";`
  + `if(!r.j.instances.length)list.append(el("li","meta",M.empty));[...r.j.instances.filter(i=>i.role!=="member"),...r.j.instances.filter(i=>i.role==="member")].forEach((i,k)=>list.append(card(i,k+1)));say(msg||"");`
  + `if(msg){const h=document.getElementById("t");h.tabIndex=-1;h.focus()}}`
  + `out.onclick=async()=>{out.disabled=true;const r=await call("/api/account/signout","POST");if(r.s===200)location.assign("/account/signin");else{out.disabled=false;say(M.signout_failed)}};`
  + `say(M.loading);load();})();`;
export const ACCOUNT_SCRIPT_HASH = `sha256-${createHash("sha256").update(ACCOUNT_SCRIPT).digest("base64")}`;
export const ACCOUNT_CSP = `default-src 'none'; script-src '${ACCOUNT_SCRIPT_HASH}'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`;

/** The page shell; `title`, `who` and `signOut` are already translated and escaped by the caller. The list is filled in by the script. */
export const accountHtml = (lang: string, title: string, signOut: string): string =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
  + `<meta name="color-scheme" content="light dark"><title>${title}</title><style>${PAGE_STYLE}${ACCOUNT_STYLE}</style></head>`
  + `<body><div class="wide"><p class="brand">${LOGO_SVG}Orcie</p><main class="card"><h1 id="t">${title}</h1>`
  + `<div class="who"><p id="who"></p><button type="button" id="out">${signOut}</button></div>`
  + `<p id="s" role="status" aria-live="polite"></p><ul class="list" id="list"></ul></main></div><script>${ACCOUNT_SCRIPT}</script></body></html>`;
