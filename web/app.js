const BUILD = "__BUILD__"; 
let es = null, lastEv = Date.now(), stale = false, lastCatch = 0; 
try { const t = localStorage.orcieTheme || (matchMedia("(prefers-color-scheme: dark)").matches ? "graphite" : ""); if (t) document.documentElement.dataset.theme = t; } catch {}
const $ = (id) => document.getElementById(id);
const ic = (n, c = "") => `<svg class="ic ${c}"><use href="#i-${n}"/></svg>`;
let state = { agents: [], conversations: [] }, cur = null, conv = null, phoneChat = false, startedAtRoot = location.pathname === "/"; 
let typing = {}, live = {};            
let readAt = {}, closed = {}, drafts = {};          
let firstVisit = false;
try { firstVisit = !localStorage.orcieRead; readAt = JSON.parse(localStorage.orcieRead || "{}"); closed = JSON.parse(localStorage.orcieClosed || "{}"); drafts = JSON.parse(localStorage.orcieDrafts || "{}"); } catch {}
let wiping = false; 
const persist = () => { if (wiping) return; try { localStorage.orcieRead = JSON.stringify(readAt); localStorage.orcieClosed = JSON.stringify(closed); localStorage.orcieDrafts = JSON.stringify(drafts); } catch {} };
function saveDraft() { if (!cur) return; const v = txt.value; if (v.trim()) drafts[cur] = v; else delete drafts[cur]; persist(); }

const colors = ["#e01e5a","#2eb67d","#e8912d","#36c5f0","#7c3aed","#0b7285","#a61e4d","#5f6caf"];
const HUES = [350, 12, 28, 42, 142, 168, 190, 205, 225, 255, 280, 320]; 
const hue = (n) => n === "user" ? 245 : HUES[[...String(n)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % HUES.length];
const label = (n) => n === "user" ? "You" : n;
const isMine = (m) => m.sender && me?.id != null ? m.sender.id === me.id : m.from === "user" && me?.role !== "member";
const whoName = (m) => isMine(m) ? "You" : m.sender?.name || (m.from === "user" ? "Owner" : label(m.from));
const ROLE_TEXT = { owner: "Owner", contributor: "Contributor", viewer: "Viewer" }; 
const roleChip = (m) => m.sender?.role === "owner" ? '<span class="rolec own">Owner</span>' : m.sender?.role === "member" ? '<span class="rolec">Contributor</span>' : "";
const initialOf = (m) => String(m.sender?.name || (m.from === "user" ? (isMine(m) ? "Y" : "O") : m.from) || "?")[0].toUpperCase();
const av = (n, sz, initial) => `<div class="av ${sz}" style="--h:${hue(n)}">${esc((initial || n[0]).toUpperCase())}</div>`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const names = () => state.agents.map((a) => a.name);
const pairAv = (title) => `<span class="pair">${title.split(" \u2194 ").map((n) => `<span class="av tiny" style="--h:${hue(n)}">${esc(n[0].toUpperCase())}</span>`).join("")}</span>`;
const pairTitle = (t) => t.replace(" \u2194 ", " & "); 

function md(src) {
  const blocks = []; let s = esc(src).replace(/```[a-z]*\n?([\s\S]*?)```/g, (_, c) => (blocks.push(`<pre><button class="pcp" data-pcp title="Copy this block">Copy</button><code>${c.replace(/\n$/, "")}</code></pre>`), `\u0000${blocks.length - 1}\u0000`));
  const inline = (t) => t.replace(/`([^`\n]+)`/g, "<code>$1</code>").replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<i>$2</i>")
    .replace(/\bhttps?:\/\/[^\s<)\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]+/g, (u) => { const t = u.match(/(?:[.,;:!?*_'"\]}>。，、；：！？）」』]|&quot;|&#39;|&gt;)+$/)?.[0] ?? ""; const l = t ? u.slice(0, -t.length) : u; return `<a href="${l}" target="_blank" rel="noopener">${l}</a>${t}`; })
    .replace(/(^|\s)@([a-z][a-z0-9-]*)/g, (m, p, n) => (names().includes(n) || n === "user") ? `${p}<span class="at" style="--h:${hue(n)}">@${n}</span>` : m);
  let out = "", list = null;
  const close = () => { if (list) { out += `</${list}>`; list = null; } };
  const lines = s.split("\n"), cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\|.*\|?\s*$/.test(line) && line.includes("|")) { 
      const rows = []; let j = i;
      while (j < lines.length) { if (/^\s*\|/.test(lines[j])) { rows.push(lines[j]); j++; } else if (!lines[j].trim() && j + 1 < lines.length && /^\s*\|/.test(lines[j + 1]) && rows.length) j++; else break; }
      i = j - 1; close();
      const sep = (r) => cells(r).every((c) => /^:?-{2,}:?$/.test(c)), head = rows.length > 1 && sep(rows[1]), body = rows.filter((r, k) => !sep(r) && !(head && k === 0));
      out += `<div class="tbl"><table>${head ? `<thead><tr>${cells(rows[0]).map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>` : ""}<tbody>${body.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)/); if (h) { close(); out += `<p class="h h${h[1].length}">${inline(h[2])}</p>`; continue; }
    const b = line.match(/^\s*[-*•]\s+(.*)/), n = line.match(/^\s*\d+[.)]\s+(.*)/);
    if (b || n) { const t = b ? "ul" : "ol"; if (list !== t) { close(); out += `<${t}>`; list = t; } out += `<li>${inline((b || n)[1])}</li>`; }
    else { close(); if (/^\u0000\d+\u0000$/.test(line.trim())) out += line.trim(); else if (line.trim()) out += `<p>${inline(line)}</p>`; }
  }
  close(); return out.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[i]);
}

let me = null; 
const can = (k) => !me || !!me.permissions?.[k]; 
function showGate(kind) {
  const g = $("gate"), t = { mfa: ["", ""], login: ["Sign in to Orcie", "Use your Google account. New people wait for the owner to approve them."], pending: ["Waiting for approval", "You are signed in" + (me?.name ? " as " + me.name : "") + ". The owner has to approve your account before you can see anything."], disabled: ["Account disabled", "This account can no longer use Orcie. Ask the owner."] }[kind];
  $("gateTitle").textContent = t[0]; $("gateText").textContent = t[1];
  $("gateLogin").hidden = kind !== "login"; $("gateOut").hidden = kind === "login"; $("gateMfa").hidden = kind !== "mfa"; g.hidden = false;
  try { es.close(); } catch {} clearInterval(poll); 
  if (kind === "pending") setInterval(async () => { try { const r = await fetch("/api/me", { cache: "no-store" }); if (r.ok && (await r.json()).status === "approved") location.reload(); } catch {} }, 10000); 
}
let mfaMode = "verify"; 
function showMfa(kind) {
  if (!$("gate").hidden && !$("gateMfa").hidden && mfaMode === kind) return; 
  mfaMode = kind; showGate("mfa"); $("gateTitle").textContent = kind === "enroll" ? "Set up two-step sign-in" : "Enter your code";
  $("gateText").textContent = kind === "enroll" ? "The owner account needs a second step before orcie opens." : "Open your authenticator app and enter the current code. If it says the code is invalid right after you used it on another device, wait for the next code. Signing in here only ends sessions that have not entered a code.";
  $("gateMfa").hidden = false; $("mfaEnroll").hidden = kind !== "enroll"; $("mfaSwitch").hidden = kind === "enroll"; $("mfaCode").value = ""; $("mfaMsg").textContent = ""; $("mfaCode").focus();
  if (kind === "enroll") mfaCall("/mfa/enroll/start").then((r) => { $("mfaSecret").textContent = r.secret; $("mfaLink").href = String(r.otpauthUrl).startsWith("otpauth://") ? r.otpauthUrl : "#"; drawQr(r.otpauthUrl); }).catch((e) => { $("mfaMsg").textContent = e.message; });
}
function drawQr(text) { 
  const cv = $("mfaQr"); try {
    if (typeof qrcode !== "function" || !String(text).startsWith("otpauth://")) return;
    const q = qrcode(0, "M"); q.addData(String(text)); q.make(); const n = q.getModuleCount(), px = Math.max(3, Math.floor(220 / (n + 8))), size = (n + 8) * px; 
    cv.width = cv.height = size; const c = cv.getContext("2d"); c.fillStyle = "#fff"; c.fillRect(0, 0, size, size); c.fillStyle = "#000";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) c.fillRect((x + 4) * px, (y + 4) * px, px, px);
    cv.hidden = false;
  } catch { cv.hidden = true; }
}
async function mfaCall(path, body = {}) { 
  const r = await fetch("/api" + path, { method: "POST", headers: { "content-type": "application/json", "x-csrf": me?.csrf ?? "" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.statusText); return j;
}
function forgetLocal() { wiping = true; try { delete localStorage.orcieRead; delete localStorage.orcieClosed; delete localStorage.orcieDrafts; delete localStorage.orcieUser; } catch {} } 
async function signOut() { forgetLocal(); try { await fetch("/auth/logout", { method: "POST", headers: { "content-type": "application/json", "x-csrf": me?.csrf ?? "" }, body: "{}" }); } catch {} location.href = "/"; }
function applyMe() {
  document.body.classList.toggle("member", me.role !== "owner"); document.body.classList.toggle("readonly", !!me.readOnly);
  for (const [id, perm] of [["vaultBtn", "vault"], ["needsBtn", "manage"], ["compose", "manage"], ["accessBtn", "manage"], ["pauseAllBtn", "manage"]]) { const b = $(id); if (b) b.hidden = !can(perm); }
  if (me.role === "member") { $("attb").hidden = true; } 
  const so = $("signOutBtn"); so.hidden = !me.csrf; so.title = `Sign out ${me.name ?? ""}`.trim(); 
  if (me.mfaRequired && !me.mfaOk && me.role === "owner") return void showMfa(me.mfaEnrolled ? "verify" : "enroll");
  if (me.status === "pending") showGate("pending"); else if (me.status === "disabled") showGate("disabled");
}
fetch("/api/me", { cache: "no-store" }).then(async (r) => { if (r.status === 401) return showGate("login"); if (!r.ok) return; me = await r.json(); try { const was = localStorage.orcieUser; localStorage.orcieUser = String(me.id); if (was && was !== String(me.id)) { forgetLocal(); localStorage.orcieUser = String(me.id); location.reload(); return; } } catch {} applyMe(); if (can("manage")) loadOwnerData(); }).catch(() => {});
const api = async (path, method = "GET", body, ms = 0) => {
  const headers = { "content-type": "application/json" }; if (method !== "GET" && me?.csrf) headers["x-csrf"] = me.csrf;
  const ac = ms ? new AbortController() : null, t = ms ? setTimeout(() => ac.abort(), ms) : 0; let r; try { r = await fetch("/api" + path, { method, headers, body: body && JSON.stringify(body), signal: ac?.signal }); } catch (e) { throw e.name === "AbortError" ? new Error("no answer from the server") : e; } finally { clearTimeout(t); }
  if (r.status === 401) showGate("login");
  const j = await r.json(); if (r.status === 403 && j.error === "2fa required") showMfa(j.mfa === "enroll" ? "enroll" : "verify");
  if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { info: j, status: r.status, retryAfter: Number(r.headers.get("retry-after")) || 0 }); return j;
};
function toast(t, ms = 3500) { const d = document.createElement("div"); d.className = "toast"; d.textContent = t; document.body.append(d); setTimeout(() => d.remove(), ms); }

const unread = (c) => (c.id === cur ? 0 : (c.inbound ?? []).filter((s) => s > (readAt[c.id] ?? 0)).length);
const busyAgents = () => { const s = new Set(); for (const c in typing) for (const a in typing[c]) if (typing[c][a]) s.add(a); return s; };
const markRead = () => { if (!conv || document.hidden) return; readAt[cur] = conv.messages.at(-1)?.seq ?? 0; persist(); drawNav(); };

function section(id, title, addTitle, onAdd, items) {
  const el = document.createElement("div"); el.className = "sec" + (closed[id] ? " closed" : "");
  const n = items.reduce((a, i) => a + (i.badge || 0), 0);
  el.innerHTML = `<div class="hd"><button class="t">${ic("caret", "car")}<span>${title}</span></button>${onAdd ? `<button class="add" title="${addTitle}">${ic("plus")}</button>` : ""}</div><div class="list"></div>`;
  el.querySelector(".t").onclick = () => { closed[id] = !closed[id]; persist(); el.classList.toggle("closed"); };
  if (onAdd) el.querySelector(".add").onclick = onAdd;
  const list = el.querySelector(".list"), browsing = browsingConvs();
  items.forEach((i) => {
    const d = document.createElement("div"); d.className = "item" + (i.id === cur ? " on" : "") + (i.badge ? " unread" : "") + (i.busy ? " busy" : "");
    d.innerHTML = i.icon + `<span class="nm">${esc(i.text)}</span>` + (i.tag ? `<span class="tag" title="${i.tag === "mac" ? "Existing tmux session on the Mac, no container" : "External agent: bridged through the private API, no container"}">${i.tag}</span>` : "") + (i.busy ? '<span class="livedot" title="Working"></span>' : "") + (browsing[i.id] ? `<span class="bdot" title="${esc(browsing[i.id].join(", "))} browsing: open to watch"></span>` : "") + (i.id.startsWith("dm:") && !i.id.includes("+") && bsess[i.id.slice(3)]?.active ? `<span class="bico" data-ag="${esc(i.id.slice(3))}" title="${esc(i.id.slice(3))} is browsing: click to watch" role="button"><svg viewBox="0 0 20 16" width="20" height="16" aria-hidden="true"><rect x="1" y="1" width="18" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M1 5.2h18" stroke="currentColor" stroke-width="1.6"/><circle cx="4" cy="3.1" r=".9" fill="currentColor"/><circle cx="6.8" cy="3.1" r=".9" fill="currentColor"/></svg></span>` : "") + (drafts[i.id] && i.id !== cur ? `<span class="draftmark" title="Unsent draft">${ic("pencil")}</span>` : "") + (i.badge ? `<span class="badge ${i.soft ? "soft" : ""}">${i.badge > 99 ? "99+" : i.badge}</span>` : "");
    d.onclick = (ev) => { const j = ev.target.closest?.(".bico"); if (j) { ev.stopPropagation(); open(targetConv(j.dataset.ag)); } else open(i.id); }; list.append(d);
  });
  if (!items.length) { const e = document.createElement("div"); e.className = "item none"; e.textContent = "Nothing here yet"; list.append(e); }
  return el;
}
function drawNav() {
  if ($("q").value.trim().length >= 2 && document.activeElement === $("q")) return; 
  const busy = busyAgents(), convs = state.conversations, nav = $("nav"), scroll = nav.scrollTop;
  nav.innerHTML = "";
  nav.append(
    section("rooms", "Rooms", "Create a room", can("manage") ? openRoomDlg : null, convs.filter((c) => c.kind === "room").map((c) => ({
      id: c.id, text: c.title, icon: `<span class="ico hashc" style="--h:${hue(c.title)}">${ic("hash")}</span>`, badge: unread(c), soft: true, busy: c.members.some((m) => typing[c.id]?.[m]) }))),
    section("agents", "Agents", "Hire an agent", can("manage") ? hireClick : null, state.agents.map((a) => {
      const c = convs.find((x) => x.id === "dm:" + a.name) || { id: "dm:" + a.name };
      return { id: c.id, text: a.name, badge: unread(c), busy: busy.has(a.name),
        icon: `<span class="ico"><span class="av sm" style="--h:${hue(a.name)}">${esc(a.name[0].toUpperCase())}<span class="pres ${(a.kind === "external" || a.kind === "tmux") && !a.online ? "off" : ""}"></span></span></span>`, tag: a.kind === "external" ? "ext" : a.kind === "tmux" ? "mac" : "" }; })),
    section("aadm", "Agent DMs", "", null, convs.filter((c) => c.id.includes("+")).map((c) => ({ id: c.id, text: pairTitle(c.title), icon: `<span class="ico">${pairAv(c.title)}</span>`, badge: unread(c), soft: true }))),
  );
  nav.scrollTop = scroll;
  const n = convs.reduce((a, c) => a + unread(c), 0) + (state.requestsOpen || 0); 
  document.title = (n ? `(${n}) ` : "") + (conv ? `${conv.kind === "room" ? "#" : ""}${pairTitle(conv.title)} \u00b7 ` : "") + "Orcie"; 
  const b = busy.size; if (stale) return void ($("footText").textContent = "reconnecting…"); $("footText").textContent = `${state.agents.length} agent${state.agents.length === 1 ? "" : "s"}, ${b ? b + " working" : "all idle"}`;
}
function drawEmptyMember() { if (cur || me?.role !== "member" || state.conversations.length) return; const sc = $("scroller"); if (sc.dataset.empty === "member") return; sc.dataset.empty = "member"; sc.textContent = ""; sc.append(el("div", { class: "empty" }, el("div", {}, el("h2", { textContent: "Nothing here yet" }), "Ask the owner to add you to a room."))); }
async function refresh() { state = await api("/state"); drawEmptyMember(); drawNav(); drawHeader(); drawNeedsBadge(); drawInline(); if (typeof needsDlg !== "undefined" && needsDlg.open) drawNeeds().catch(() => {}); }

function drawHeader() {
  const h = $("hdr"); if (!conv) return;
  const c = state.conversations.find((x) => x.id === cur), ro = cur.includes("+"), room = conv.kind === "room"; 
  const members = room ? conv.members : (ro ? conv.title.split(" \u2194 ") : [conv.members[0]]);
  const working = members.filter((m) => typing[cur]?.[m]);
  const agent = state.agents.find((a) => a.name === members[0]);
  const ago = (iso) => { const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`; };
  const ext = agent?.kind === "tmux" ? [`Mac tmux session ${agent.session}`, agent.online ? "running" : "session not running", agent.lastReply ? `last reply ${ago(agent.lastReply)}` : "no reply yet"].join(", ") : agent?.kind === "external" ? ["External agent", agent.online ? "online" : agent.lastSeen ? `offline, last seen ${ago(agent.lastSeen)}` : "offline", agent.lastReply ? `last reply ${ago(agent.lastReply)}` : "no reply yet", agent.waiting ? `${agent.waiting} waiting` : ""].filter(Boolean).join(", ") : "";
  const sub = ext ? ext : working.length ? `${working.join(", ")} working`
    : room ? "" : ro ? "Agent-to-agent DM. Post here to resume it if it is paused." : ["Active", agent?.profile?.role, agent?.model.replace("claude-", "")].filter(Boolean).join(", ");
  h.style.setProperty("--h", hue(room ? conv.title : members[0]));
  h.innerHTML = `<div class="title">${room ? `<span class="ico">${ic("hash")}</span>` : ro ? pairAv(conv.title) : av(members[0], "sm")}<span>${esc(pairTitle(conv.title))}</span></div>
    <div class="status ${working.length ? "busy" : ""}" ${sub ? "" : "hidden"} style="${agent?.kind === "external" && !agent.online ? "--dot:var(--faint)" : ""}"><span class="sd"></span>${esc(sub)}</div><div class="sp"></div>`;
  const stopTargets = working.filter((n) => state.agents.find((a) => a.name === n));
  if (stopTargets.length && !me?.readOnly) { const b = document.createElement("button"); b.className = "btn sm stop"; b.textContent = "Stop"; b.title = "Cancel the current turn and clear the queue";
    b.onclick = async () => { b.disabled = true; try { for (const n of stopTargets) await api(`/agents/${encodeURIComponent(n)}/cancel`, "POST", {}); } catch (err) { toast(err.message); } }; h.append(b); }
  if (!room && !ro && agent?.kind === "claude" && can("restart")) { 
    const sel = document.createElement("select"); sel.className = "hsel"; sel.title = "Model for this agent's next turn";
    const opts = [...new Set([...(models || []), agent.model])]; sel.innerHTML = opts.map((m) => `<option value="${esc(m)}" ${m === agent.model ? "selected" : ""}>${esc(m.replace("claude-", ""))}</option>`).join("");
    sel.onchange = async () => { try { await api(`/agents/${encodeURIComponent(agent.name)}/model`, "POST", { model: sel.value }); toast("Model changed"); await refresh(); } catch (err) { toast(err.message); sel.value = agent.model; } };
    const rb = document.createElement("button"); rb.className = "btn sm"; rb.textContent = "Restart"; rb.title = "Restart this agent's process (stops running work; memory and files stay)";
    rb.onclick = async () => { if (!confirm(`Restart ${agent.name}? Running work is stopped.`)) return; rb.disabled = true; try { await api(`/agents/${encodeURIComponent(agent.name)}/restart`, "POST", {}); toast(`${agent.name} restarted`); } catch (err) { toast(err.message); } rb.disabled = false; };
    const bb = document.createElement("button"); bb.className = "btn sm"; bb.textContent = "Browser"; bb.title = "Show this agent's live browser in the conversation; take control when needed"; bb.onclick = () => openBrowser(agent.name);
    h.append(sel, rb, bb);
  }
  if (!room && !ro && agent && can("manage")) { 
    const w = document.createElement("div"); w.className = "relpop"; w.innerHTML = `<button class="btn sm">Manage</button>`;
    w.firstChild.onclick = (e) => { e.stopPropagation(); if (w.querySelector(".pop")) return closePops(); closePops(); const p = document.createElement("div"); p.className = "pop"; p.dataset.pop = "1"; p.style.cssText = "top:36px;right:0;min-width:210px";
      [["Edit profile", () => editProfile(agent)], ["Resources and model", () => showResources(agent.name)], ["Apps", () => showApps(agent.name)], ["Reminders", () => showReminders(agent.name)], ["Promises", () => showPromises(agent.name)], ...(me?.role === "owner" || !me ? [[agent.openRequests ? `Needs you (${agent.openRequests})` : "Needs you", () => showNeeds(agent.name).catch((err) => toast(err.message))], ["Autonomy", () => showAutonomy(agent.name)]] : []), ...(agent.canHire ? [] : [["Lay off…", () => removeAgent(agent.name), "danger"]])].forEach(([t, fn, cls]) => { const x = document.createElement("div"); x.className = "row"; if (cls) x.style.color = "var(--badge)"; x.textContent = t; x.onclick = () => { closePops(); fn(); }; p.append(x); }); w.append(p); };
    h.append(w);
  }
  if (!room) return;
  const st = document.createElement("div"); st.className = "stack"; st.title = conv.members.join(", ");
  st.innerHTML = `<span class="avs">${conv.members.slice(0, 4).map((m) => av(m, "xs")).join("")}</span><span>${conv.members.length} member${conv.members.length === 1 ? "" : "s"}</span>`; h.append(st);
  const roster = c?.roster; if (Array.isArray(roster) && roster.length) { const w = document.createElement("div"); w.className = "relpop"; const b = document.createElement("button"); b.className = "btn sm"; b.textContent = `Who's here (${roster.length})`; b.title = "Who is in this room"; w.append(b);
    b.onclick = (e) => { e.stopPropagation(); if (w.querySelector(".pop")) return closePops(); closePops(); const p = document.createElement("div"); p.className = "pop"; p.dataset.pop = "1"; p.style.cssText = "top:36px;right:0;min-width:230px";
      for (const r of roster) { const x = document.createElement("div"); x.className = "row"; x.textContent = `"${String(r.name).slice(0, 40)}" · #${r.id} · ${ROLE_TEXT[r.role] ?? "Member"}`; p.append(x); } w.append(p); }; h.append(w); }
  const seq = c?.mode === "sequential", seg = document.createElement("div"); seg.className = "seg"; seg.title = "How agents reply when a message is posted";
  seg.innerHTML = `<button data-m="parallel" class="${seq ? "" : "on"}" title="All agents reply at the same time">Parallel</button><button data-m="sequential" class="${seq ? "on" : ""}" title="Agents reply one at a time, each seeing earlier replies">In turn</button>`;
  seg.querySelectorAll("button").forEach((b) => (b.onclick = async () => { if ((b.dataset.m === "sequential") === seq) return; await api(`/rooms/${encodeURIComponent(cur)}/mode`, "POST", { mode: b.dataset.m }); refresh(); }));
  if (can("manage")) h.append(seg); 
  const del = document.createElement("button"); del.className = "btn sm danger"; del.textContent = "Delete room"; del.title = "Delete this room and its history";
  del.onclick = async () => { if (!confirm(`Delete #${conv.title} and all ${conv.total ?? conv.messages.length} of its messages? This cannot be undone. Agents keep their own memory notes.`)) return;
    try { await api(`/rooms/${encodeURIComponent(conv.id)}?confirm=${encodeURIComponent(conv.title)}`, "DELETE"); const t = conv.title; await refresh(); toast(`Deleted #${t}`); const d = defaultConv(); if (d) open(d.id, undefined, "replace"); } catch (e) { toast(e.message); } };
  if (can("delete")) h.append(del);
  if (can("manage")) { const w = document.createElement("div"); w.className = "relpop"; w.innerHTML = `<button class="btn sm">${ic("plus")}Agents (${conv.members.length})</button>`; 
    w.firstChild.onclick = (e) => { e.stopPropagation(); if (w.querySelector(".pop")) return closePops(); closePops(); const p = document.createElement("div"); p.className = "pop"; p.style.cssText = "top:36px;right:0;min-width:230px;max-height:60vh;overflow:auto"; p.dataset.pop = 1; p.onclick = (ev) => ev.stopPropagation();
      const room = cur; state.agents.forEach((a) => { const r = document.createElement("label"); r.className = "row"; r.style.cursor = "pointer"; const on = conv.members.includes(a.name);
        r.innerHTML = `<input type="checkbox" ${on ? "checked" : ""}>${av(a.name, "sm")}<span class="grow">${esc(a.name)}</span>`;
        r.querySelector("input").onchange = async (ev) => { const cb = ev.target, want = cb.checked; cb.disabled = true;
          try { await api(want ? `/rooms/${encodeURIComponent(room)}/members` : `/rooms/${encodeURIComponent(room)}/members/${encodeURIComponent(a.name)}`, want ? "POST" : "DELETE", want ? { name: a.name } : undefined); await refresh(); if (cur === room) { await open(room); [...h.querySelectorAll(".relpop .btn")].find((b) => b.textContent.startsWith("Agents"))?.click(); } }
          catch (err) { cb.checked = !want; toast(err.message); } cb.disabled = false; }; p.append(r); });
      w.append(p); }; h.append(w); }
}
const closePops = () => document.querySelectorAll("[data-pop]").forEach((p) => p.remove());
document.addEventListener("click", closePops);

const dayLabel = (d) => { const t = new Date(), y = new Date(Date.now() - 864e5), same = (a, b) => a.toDateString() === b.toDateString();
  return same(d, t) ? "Today" : same(d, y) ? "Yesterday" : d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }); };
const hm = (d) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function msgNode(m, prev, newFrom) {
  const f = document.createDocumentFragment(), d = new Date(m.at);
  if (!prev || new Date(prev.at).toDateString() !== d.toDateString()) { const x = document.createElement("div"); x.className = "day"; x.innerHTML = `<span>${dayLabel(d)}</span>`; f.append(x); }
  if (newFrom === m.seq) { const x = document.createElement("div"); x.className = "newdiv"; x.innerHTML = "<span>New</span>"; f.append(x); }
  if (m.from === "system") { const x = document.createElement("div"); x.className = "sys"; x.dataset.seq = m.seq; x.textContent = m.text; f.append(x); return f; }
  const grouped = prev && prev.from === m.from && new Date(prev.at).toDateString() === d.toDateString() && d - new Date(prev.at) < 5 * 60e3 && newFrom !== m.seq;
  const x = document.createElement("div"); x.dataset.seq = m.seq; x.style.setProperty("--h", hue(m.from)); x.className = "m" + (grouped ? "" : " first") + (m.text.startsWith("failed") ? " err" : "");
  x.innerHTML = (grouped ? `<div class="gut">${hm(d)}</div>` : av(m.from, "md", initialOf(m))) + `<div class="main">${grouped ? "" : `<div><span class="who">${esc(whoName(m))}</span>${roleChip(m)}<span class="when">${hm(d)}</span></div>`}<div class="body">${md(m.text)}</div></div><div class="cp"><button type="button" class="rp" data-rp="1" title="Reply in a thread">Reply</button><button data-cp="plain" title="Copy as plain text (no formatting)">Copy text</button><button data-cp="md" title="Copy the original Markdown">Markdown</button></div>`;
  if (m.files?.length) x.querySelector(".main").append(filesEl(m.files));
  { const n = Number(m.replyCount); if (Number.isInteger(n) && n > 0 && !m.parentId) x.querySelector(".main").append(countBtn(n)); } 
  if (m.activity?.length) x.querySelector(".main").append(actEl(m.activity, `${ic("tool")}<span>${m.activity.filter((i) => i.name !== "say").length ? `${m.activity.filter((i) => i.name !== "say").length} tool call${m.activity.filter((i) => i.name !== "say").length > 1 ? "s" : ""}` : "Work log"}</span>${ic("caret", "chev")}`, false));
  f.append(x); return f;
}
function plainText(src) {
  return src.replace(/```[a-z]*\n?([\s\S]*?)```/g, (_, c) => c.replace(/\n$/, "")).split("\n").map((l) => {
    if (/^\s*\|?[\s:|-]{3,}\|?\s*$/.test(l) && l.includes("-")) return null; 
    if (/^\s*\|.*\|\s*$/.test(l)) return l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).join("\t");
    return l.replace(/^\s{0,3}#{1,6}\s+/, "").replace(/^(\s*)[-*]\s+/, "$1- ").replace(/^>\s?/, "");
  }).filter((l) => l !== null).join("\n").replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1$2").replace(/`([^`\n]+)`/g, "$1");
}
async function copyText(t) { try { await navigator.clipboard.writeText(t); toast("Copied"); } catch { const a = document.createElement("textarea"); a.value = t; document.body.append(a); a.select(); document.execCommand("copy"); a.remove(); toast("Copied"); } }
document.addEventListener("click", async (e) => { const st = e.target.closest("[data-stop]"); if (st) { e.preventDefault(); e.stopPropagation(); st.disabled = true; st.textContent = "Stopping…"; try { await api(`/agents/${encodeURIComponent(st.dataset.stop)}/cancel`, "POST", {}); } catch (err) { toast(err.message); } return; } const q = e.target.closest("[data-pcp]"); if (q) { copyText(q.parentElement.querySelector("code").textContent); q.textContent = "Copied"; setTimeout(() => { q.textContent = "Copy"; }, 1500); return; } const b = e.target.closest("[data-cp]"); if (!b) return; const m = conv?.messages.find((x) => String(x.seq) === b.closest(".m")?.dataset.seq); if (m) copyText(b.dataset.cp === "md" ? m.text : plainText(m.text)); });
document.addEventListener("copy", (e) => { 
  const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.anchorNode?.parentElement?.closest(".sc, #scroller")) return;
  e.clipboardData.setData("text/plain", sel.toString()); e.preventDefault();
});
function toolEl(it) {
  if (it.name === "say") { const t = document.createElement("div"); t.className = "tool say"; t.textContent = it.input; return t; } 
  const t = document.createElement("div"); t.className = "tool" + (it.result === undefined ? " run" : "");
  t.innerHTML = `<span class="nm">${esc(it.name.replace(/^mcp__/, "").replace(/__/g, " / "))}</span> <span class="in">${esc(it.input)}</span>` + (it.result !== undefined ? `<div class="res${it.ok === false ? " bad" : ""}">${esc(it.result)}</div>` : "");
  return t;
}
function actEl(items, html, open) {
  const d = document.createElement("details"); d.className = "act"; d.open = open;
  const s = document.createElement("summary"); s.innerHTML = html; d.append(s); items.forEach((it) => d.append(toolEl(it))); return d;
}

let models = null;
function loadOwnerData() {
  loadGlobalPause(); 
  api("/browser/sessions").then((x) => { for (const [a, st] of Object.entries(x.sessions)) bsess[a] = { agent: a, ...st }; if (cur) { drawNav(); autoMount(); } }).catch(() => {});
  api("/models").then((r) => { models = r.models; }).catch(() => {});
}
const sc = $("scroller");
const nearBottom = () => sc.scrollHeight - sc.scrollTop - sc.clientHeight < 100;
function renderAll(newFrom, keepScroll) {
  sc.innerHTML = ""; 
  const pendRows = () => { for (const p of pending) if (p.conv === cur) sc.append(p.el); };
  if (!conv.messages.length) { sc.innerHTML = `<div class="empty"><div>${conv.kind === "room" ? "<h2>#" + esc(conv.title) + "</h2>This is the start of the room. Everyone in it sees every message." : "<h2>" + esc(pairTitle(conv.title)) + "</h2>This is the start of your conversation."}</div></div>`; pendRows(); return; }
  if (conv.hasMore) { const t = document.createElement("div"); t.className = "day"; t.innerHTML = "<span>Scroll up for older messages</span>"; sc.append(t); }
  conv.messages.forEach((m, i) => addNode(msgNode(m, conv.messages[i - 1], newFrom))); pendRows();
  if (keepScroll) return;
  const nd = sc.querySelector(".newdiv"); nd ? nd.scrollIntoView({ block: "center" }) : (sc.scrollTop = sc.scrollHeight);
}

const pathFor = (id) => (id.startsWith("room:") ? `/room/${encodeURIComponent(id.slice(5))}` : `/dm/${encodeURIComponent(id.slice(3)).replace(/%2B/gi, "+")}`);
const idFromPath = (p) => { const m = p.match(/^\/(room|dm)\/([^/]+)$/); if (!m) return null; let v; try { v = decodeURIComponent(m[2]); } catch { return null; } return m[1] === "room" ? `room:${v}` : `dm:${v}`; };
function syncUrl(id, focusSeq, how) { 
  if (how === "pop") return; const u = pathFor(id) + (focusSeq ? `?msg=${focusSeq}` : "");
  if (location.pathname + location.search !== u) history[how === "replace" ? "replaceState" : "pushState"]({ id }, "", u);
}
const defaultConv = () => state.conversations.find((c) => c.kind === "room") || state.conversations[0];
const PAGE = 60; 
async function open(id, focusSeq, how = "push") {
  if (thread && thread.conv !== id) closeThread();
  if (cur && id !== cur) { saveDraft(); drawNav(); }
  let loaded; try { loaded = await api("/conversations/" + encodeURIComponent(id) + `?top=1&limit=${PAGE}${focusSeq ? "&focus=" + focusSeq : ""}`); } catch (err) { 
    const d = defaultConv(); toast(`That conversation no longer exists${d && d.id !== id ? `. Showing ${pairTitle(d.title)}` : ""}.`); if (d && d.id !== id) return open(d.id, undefined, "replace"); return; }
  cur = id; conv = loaded; syncUrl(id, focusSeq, how); drawNav();
  if (!(how === "replace" && startedAtRoot && !phoneChat)) document.body.classList.add("inchat"); phoneChat = true;
  const newFrom = conv.messages.find((m) => m.seq > (readAt[id] ?? 0) && !isMine(m) && m.from !== "system")?.seq ?? null;
  const off = me?.role === "member" && me.memberSend === false, nosend = me?.role === "member" && me.canSend === false && !off, ro = !!me?.readOnly || off || nosend;
  $("comp").classList.toggle("off", ro); $("txt").disabled = ro; 
  $("txt").placeholder = off ? "Sending is not turned on for members yet." : nosend ? "The owner has not turned on sending for you yet." : ro ? "Read only: you can look at this conversation but not post in it." : id.includes("+") ? "Post here to resume a paused agent conversation" : conv.kind === "room" ? `Message #${conv.title}. Use @name to address one agent.` : `Message ${conv.title}`;
  txt.value = ro ? "" : drafts[id] ?? ""; drawChips(); renderAll(newFrom); restoreViews(); drawLive(); drawHeader(); drawInline(); markRead(); updSend(); if (!ro) txt.focus();
  $("jump").style.display = "none";
  if (focusSeq) { const el = sc.querySelector(`[data-seq="${focusSeq}"]`); if (el) { el.scrollIntoView({ block: "center" }); el.classList.add("flash"); } }
}

const shortTool = (n) => n.replace(/^mcp__/, "").replace(/__/g, " / ");
function drawLive() {
  const box = $("live"), open = {}; box.querySelectorAll("details[data-a]").forEach((d) => (open[d.dataset.a] = d.open));
  const stick = nearBottom(); box.innerHTML = "";
  for (const a of Object.keys(typing[cur] || {}).filter((a) => typing[cur][a])) {
    const items = live[cur]?.[a] || [], last = items.at(-1), running = last && last.result === undefined;
    const d = document.createElement("details"); d.className = "lv"; d.dataset.a = a; d.open = open[a] ?? false;
    d.innerHTML = `<summary><span class="livedot"></span><b>${esc(a)}</b><span class="st">${running ? `Running ${esc(shortTool(last.name))} <code>${esc(last.input.replace(/\s+/g, " ").slice(0, 80))}</code>` : "Thinking"}</span>${items.length ? `<span class="cnt">${items.length} tool call${items.length > 1 ? "s" : ""}</span>` : ""}<button class="btn sm stop lvstop" data-stop="${esc(a)}" title="Stop ${esc(a)}: cancel the current turn and clear its queue">Stop</button>${ic("caret", "chev")}</summary>`;
    if (items.length) { const p = document.createElement("div"); p.className = "panel"; items.forEach((it) => p.append(toolEl(it))); d.append(p); p.scrollTop = p.scrollHeight; }
    box.append(d);
  }
  if (stick) sc.scrollTop = sc.scrollHeight;
}
const addNode = (node) => sc.insertBefore(node, sc.querySelector(".pend")); 

function editProfile(agent) {
  const p = agent.profile || {}; $("profTitle").textContent = `Edit profile: ${agent.name}`;
  $("pRole").value = p.role || ""; $("pSummary").value = p.summary || ""; $("pTeam").value = p.team || ""; $("pDesc").value = p.description || ""; $("pResp").value = (p.responsibilities || []).join("\n");
  $("pPrompt").value = p.systemPrompt || ""; $("pSeed").value = p.memorySeed || "";
  $("pManager").innerHTML = `<option value="">(none)</option>` + state.agents.filter((a) => a.name !== agent.name).map((a) => `<option value="${esc(a.name)}" ${a.name === p.manager ? "selected" : ""}>${esc(a.name)}</option>`).join("");
  $("profForm").onsubmit = async (ev) => { ev.preventDefault();
    try { const r = await api(`/agents/${encodeURIComponent(agent.name)}/profile`, "POST", { profile: { role: $("pRole").value, summary: $("pSummary").value, team: $("pTeam").value, manager: $("pManager").value, description: $("pDesc").value, responsibilities: $("pResp").value, systemPrompt: $("pPrompt").value, memorySeed: $("pSeed").value } });
      profDlg.close(); toast(r.needsRecreate ? "Saved. Tool changes apply after a recreate." : "Profile saved"); await refresh(); drawHeader(); } catch (err) { toast(err.message); } };
  profDlg.showModal();
}
const AUTONOMY = [
  ["off", "Off", "Works only when you or a teammate asks. Nothing runs on its own."],
  ["supervised", "Supervised", "Works on its own and may merge in its own repos. Asks only for spending, deletions, access or secrets, and messages outside the team."],
  ["autonomous", "Autonomous", "Everything in Supervised, and it may also change its own prompts and runbooks. Same asks."],
];
async function showAutonomy(name) { 
  $("autoTitle").textContent = `Autonomy: ${name}`; const box = $("autoBody"); box.textContent = "Loading…";
  const path = `/agents/${encodeURIComponent(name)}/autonomy`;
  const draw = (level) => { box.textContent = "";
    for (const [v, label, copy] of AUTONOMY) {
      const r = el("input", { type: "radio", name: "autoLevel", value: v, checked: v === level });
      r.onchange = async () => { box.querySelectorAll("input").forEach((i) => (i.disabled = true));
        try { const j = await api(path, "PUT", { autonomy: v }); toast(`${name}: ${label.toLowerCase()}`); await refresh(); draw(j.autonomy ?? v); }
        catch (err) { toast(err.message); draw(level); } drawLimits(name); drawTasks(name); };
      box.append(el("label", { class: "prow pick" }, r, el("div", { class: "t" }, el("b", { textContent: label }), el("div", { class: "st plain", textContent: copy })))); } };
  try { const j = await api(path); draw(j.autonomy ?? "off"); } catch (err) { box.textContent = err.message; }
  if (!autoDlg.open) autoDlg.showModal();
  drawLimits(name); drawTasks(name);
}
const STOP_REASON = { "paused": "is paused", "global-pause": "is stopped by the global pause", "budget-tokens": "has used its daily token budget", "budget-actions": "has used its daily action budget" };
const num = (n) => Number(n).toLocaleString();
async function drawLimits(name) {
  const box = $("autoLimits"); box.textContent = "";
  let v; try { v = await api(`/agents/${encodeURIComponent(name)}/budget`); } catch (err) { box.append(el("p", { class: "sub", textContent: err.message })); return; }
  const on = v.autonomy !== "off", reset = v.resetsAt ? new Date(v.resetsAt).toLocaleString([], { hour: "numeric", minute: "2-digit" }) : "";
  box.append(el("h4", { class: "h4b", textContent: "Pause and daily limits" }));
  box.append(el("p", { class: "sub", textContent: !on ? "Pause and limits apply only when autonomy is on (Supervised or Autonomous). This agent is Off, so it only works when asked and neither the pause nor the limits affect it." : v.stopped ? `${name} ${STOP_REASON[v.reason] ?? "is stopped"}. It starts no new work${v.reason?.startsWith("budget") && reset ? ` until the budget resets at ${reset}` : ""}.` : `${name} is running within its limits. The budget resets at ${reset}.` }));
  const bar = (label, used, max) => el("div", { class: "usage" }, el("div", { class: "st plain", textContent: `${label}: ${num(used)} of ${num(max)}` }), el("progress", { max, value: Math.min(used, max) }));
  box.append(bar("Tokens today", v.usedTokens, v.effectiveDailyTokens), bar("Actions today", v.usedActions, v.effectiveDailyActions));
  const tk = el("input", { class: "fld", type: "number", min: "1", step: "1", inputMode: "numeric", placeholder: `Default ${num(v.effectiveDailyTokens)}`, value: v.dailyTokens ?? "" });
  const ac = el("input", { class: "fld", type: "number", min: "1", step: "1", inputMode: "numeric", placeholder: `Default ${num(v.effectiveDailyActions)}`, value: v.dailyActions ?? "" });
  box.append(el("label", { class: "l", textContent: "Daily token budget (blank = default)" }), tk, el("label", { class: "l", textContent: "Daily action budget (blank = default)" }), ac);
  const toIntOrNull = (x) => (x.value.trim() === "" ? null : Number(x.value));
  for (const i of [tk, ac]) i.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); save.click(); } }; 
  const save = el("button", { type: "button", class: "btn p", textContent: "Save limits", onclick: async () => {
    const t = toIntOrNull(tk), a = toIntOrNull(ac); if ([t, a].some((x) => x !== null && (!Number.isInteger(x) || x < 1))) return void toast("Limits must be whole numbers of 1 or more, or blank.");
    save.disabled = true; try { await api(`/agents/${encodeURIComponent(name)}/budget`, "PUT", { dailyTokens: t, dailyActions: a }); toast("Limits saved."); } catch (err) { toast(err.message); } drawLimits(name); } });
  const pause = el("button", { type: "button", class: v.paused ? "btn" : "btn danger", textContent: v.paused ? "Resume this agent" : "Pause this agent", onclick: async () => {
    pause.disabled = true; try { await api(`/agents/${encodeURIComponent(name)}/${v.paused ? "resume" : "pause"}`, "POST", {}); toast(v.paused ? `${name} resumed.` : `${name} paused.`); } catch (err) { toast(err.message); } drawLimits(name); } });
  box.append(el("div", { class: "acts between" }, pause, save));
  if (v.paused && v.pausedBy) box.append(el("p", { class: "sub", textContent: `Paused by ${v.pausedBy}.` }));
}
let needsTab = "open", needsAgent = null;
const KIND_TEXT = { decision: "Decision", approval: "Approval", input: "Input", fyi: "Update" };
function drawNeedsBadge() { const b = $("needsBtn"); if (!b) return; const n = state.requestsOpen || 0; b.querySelector(".cnt2").textContent = n > 99 ? "99+" : String(n); b.querySelector(".cnt2").hidden = n === 0; b.classList.toggle("alert", n > 0); b.title = n ? `${n} request${n === 1 ? "" : "s"} need you` : "Requests from agents (nothing waiting)"; b.setAttribute("aria-label", b.title); }
async function showNeeds(agent = null, tab = "open") { needsAgent = agent; needsTab = tab; needsDlg.showModal(); await drawNeeds(); }
const whenText = (iso) => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
async function needsCall(r, route, body) { try { await api(`/requests/${encodeURIComponent(r.id)}/${route}`, "POST", body); } catch (err) { toast(err.status === 409 ? "That request was already answered or closed." : err.message); } await refresh(); }
let inreqSeq = 0;
async function drawInline() {
  const box = $("inreq"); if (!box) return; const id = cur, mine = ++inreqSeq; box.hidden = true;
  const agent = id && /^dm:[^+]+$/.test(id) ? id.slice(3) : null;
  if (!id || !can("manage") || !(agent ? state.agents.find((a) => a.name === agent)?.openRequests : state.requestsOpen)) { box.textContent = ""; return; }
  let v; try { v = await api(`/requests?state=open${agent ? "&agent=" + encodeURIComponent(agent) : ""}`); } catch { return; }
  if (mine !== inreqSeq || id !== cur) return;
  const list = (v.requests || []).filter((r) => agent || r.ref === `conv:${id}`); box.textContent = ""; if (!list.length) return;
  box.append(el("div", { class: "rqn", textContent: `Needs you (${list.length}). Typing below does not answer it.` }), ...list.slice(0, 2).map(requestCard));
  if (list.length > 2) box.append(el("button", { type: "button", class: "btn sm", textContent: `Show all ${list.length}`, onclick: () => showNeeds(agent).catch((err) => toast(err.message)) }));
  box.hidden = false;
}
function requestCard(r) {
  const open = r.state === "open" || r.state === "snoozed", card = el("div", { class: "rq" + (r.tainted ? " tainted" : "") + (r.urgency === "high" ? " high" : "") });
  card.append(el("div", { class: "rqh" }, el("span", { class: "rqk", textContent: KIND_TEXT[r.kind] ?? r.kind }), r.urgency === "high" ? el("span", { class: "rqu", textContent: "Urgent" }) : null, r.state === "snoozed" ? el("span", { class: "st plain", textContent: `Snoozed until ${whenText(r.snoozedUntil)}` }) : null, el("span", { class: "grow" }), el("span", { class: "st plain", textContent: whenText(r.created) })));
  card.append(el("div", { class: "rqt", textContent: r.title }), el("div", { class: "rqn", textContent: `Written by ${r.agent}` }));
  if (r.body) card.append(el("div", { class: "rqb", textContent: r.body }));
  if (r.action) card.append(el("div", { class: "rqa" }, el("div", { class: "st plain", textContent: "Exact action to approve" }), el("pre", { textContent: r.action })));
  if (r.kind === "approval" && open) card.append(el("div", { class: "rqn", textContent: r.ref?.startsWith("task:") ? (r.tainted ? "Approving is recorded only. It does not release the task or give the agent a grant." : "Approving also releases that held task, once.") : "Recorded only: the platform does not enforce this approval. It tells the agent your decision; it is not a lock." }));
  if (r.tainted) card.append(el("div", { class: "rqw", textContent: "Made while this agent was handling a member's message. Read it carefully before you approve." }));
  if (r.ref) card.append(el("div", { class: "st plain", textContent: `About ${r.ref.replace(":", " ")}` }));
  if (!open && r.state !== "fyi") { const a = r.answer; card.append(el("div", { class: "rqr", textContent: r.state === "answered" ? `Answered${a ? ": " + (a.label ?? a.text ?? a.choice) : ""}${a?.at ? " · " + whenText(a.at) : ""}${{ used: " · grant used", expired: " · grant expired" }[r.approval] ?? ""}` : r.state === "expired" ? "Expired without an answer" : "Dismissed" })); return card; }
  if (r.state === "fyi") { card.append(el("div", { class: "acts" }, el("button", { type: "button", class: "btn p", textContent: "Got it", onclick: (e) => { e.target.disabled = true; needsCall(r, "dismiss", {}); } }))); return card; }
  const row = el("div", { class: "rqo" });
  for (const o of r.options || []) { const deny = o.id === "deny", weak = r.tainted && o.id === "approve"; row.append(el("button", { type: "button", class: weak ? "btn" : deny ? "btn danger" : "btn p", textContent: o.label, onclick: (e) => { row.querySelectorAll("button").forEach((b) => (b.disabled = true)); needsCall(r, "answer", { choice: o.id }); } })); }
  if (row.children.length) card.append(row);
  if (r.kind !== "approval") { 
    const t = el("textarea", { class: "field", rows: 2, maxLength: 2000, placeholder: r.options?.length ? "Or reply in your own words" : "Your answer", "aria-label": "Your answer" });
    const send = el("button", { type: "button", class: "btn" + (r.options?.length ? "" : " p"), textContent: "Send", onclick: () => { const v = t.value.trim(); if (!v) return void toast("Type an answer first."); send.disabled = true; needsCall(r, "answer", { text: v }); } });
    card.append(t, el("div", { class: "rqn", textContent: "Never paste passwords or keys here. Typing in the conversation does not answer this request." }), el("div", { class: "acts" }, send));
  }
  const sn = el("select", { class: "fld", "aria-label": "Snooze" }, ...[["", "Snooze…"], ["60", "1 hour"], ["240", "4 hours"], ["1440", "Tomorrow"]].map(([v, l]) => el("option", { value: v, textContent: l })));
  sn.onchange = () => { if (sn.value) needsCall(r, "snooze", { minutes: Number(sn.value) }); };
  card.append(el("div", { class: "rqs" }, sn, el("button", { type: "button", class: "btn sm", textContent: "Dismiss", onclick: (e) => { if (r.kind === "approval" || confirm("Dismiss this request without answering?")) { e.target.disabled = true; needsCall(r, "dismiss", {}); } } })));
  return card;
}
async function drawNeeds() {
  const box = $("needsBody"); for (const b of document.querySelectorAll("#needsTabs button")) b.classList.toggle("on", b.dataset.tab === needsTab);
  let v; try { v = await api(`/requests?state=${needsTab}${needsAgent ? "&agent=" + encodeURIComponent(needsAgent) : ""}`); } catch (err) { box.textContent = err.message; return; }
  $("needsTitle").textContent = needsAgent ? `Needs you: ${needsAgent}` : "Needs you";
  box.textContent = ""; if (needsAgent) box.append(el("button", { type: "button", class: "btn sm", textContent: "Show all agents", onclick: () => { needsAgent = null; drawNeeds(); } }));
  if (!v.requests.length) box.append(el("p", { class: "sub", textContent: { open: "Nothing needs you right now.", snoozed: "No snoozed requests.", fyi: "No updates from agents.", history: "Nothing answered or closed yet." }[needsTab] ?? "Nothing here." }));
  const agents = [...new Set(v.requests.map((r) => r.agent))];
  if (needsTab === "open" && !needsAgent && agents.length > 1) {  }
  for (const r of v.requests) box.append(requestCard(r));
  if (needsTab === "open" && needsAgent && v.requests.length > 1) box.append(el("div", { class: "acts" }, el("button", { type: "button", class: "btn danger sm", textContent: `Dismiss all ${v.requests.length} from ${needsAgent}`, onclick: async () => { if (!confirm(`Dismiss all ${v.requests.length} requests from ${needsAgent} without answering?`)) return; try { await api(`/agents/${encodeURIComponent(needsAgent)}/requests/dismiss-all`, "POST", {}); } catch (e) { alert(e.message || "Could not dismiss."); } await refresh(); } })));
}
const TASK_STATE = { queued: "Queued", running: "Running", done: "Done", failed: "Failed", blocked: "Blocked" };
const TASK_SRC = { user: "you", agent: "agent", schedule: "schedule", ci: "CI", pr: "pull request", reminder: "reminder" };
async function drawTasks(name) {
  const box = $("autoTasks"); box.textContent = "";
  let v; try { v = await api(`/agents/${encodeURIComponent(name)}/tasks`); } catch (err) { box.append(el("h4", { class: "h4b", textContent: "Tasks" }), el("p", { class: "sub", textContent: err.status === 403 ? "Tasks are available once this agent is Supervised or Autonomous." : err.message })); return; }
  box.append(el("h4", { class: "h4b", textContent: "Tasks" }));
  const act = (label, path, cls = "btn sm") => el("button", { type: "button", class: cls, textContent: label, onclick: async (e) => { e.target.disabled = true; try { await api(path, "POST", {}); } catch (err) { toast(err.message); } drawTasks(name); } });
  const tasks = (v.tasks || []).slice(0, 30); 
  if (!tasks.length) box.append(el("p", { class: "sub", textContent: "No tasks yet. Add one below, or the agent adds its own." }));
  for (const t of tasks) {
    const meta = [TASK_SRC[t.source] ?? t.source, `attempt ${t.attempts} of ${t.maxAttempts}`, t.due ? `due ${new Date(t.due).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : null].filter(Boolean).join(" · ");
    const body = el("div", { class: "t" }, el("b", { textContent: t.title || "(untitled)" }), " ", el("span", { class: "st task-" + t.state, textContent: TASK_STATE[t.state] ?? t.state }), el("div", { class: "st plain", textContent: meta }));
    if (t.held) body.append(el("div", { class: "st plain bad", textContent: `Held for your approval: ${t.held}` }));
    for (const [k, label] of [["text", "Details"], ["result", "Result"], ["evidence", "Evidence"]]) { const val = t[k]; if (val == null || val === "") continue; body.append(el("details", { class: "taskd" }, el("summary", { textContent: label }), el("pre", { textContent: typeof val === "string" ? val : JSON.stringify(val, null, 2) }))); }
    const row = el("div", { class: "prow" }, body);
    const id = encodeURIComponent(t.id);
    if (t.held) row.append(act("Approve", `/tasks/${id}/approve`, "btn sm p"));
    else if (t.state === "failed" || t.state === "blocked") row.append(act("Retry", `/tasks/${id}/retry`));
    if (t.state === "queued" || t.state === "running" || t.state === "blocked") row.append(act("Cancel", `/tasks/${id}/cancel`, "btn sm danger"));
    box.append(row);
  }
  const title = el("input", { class: "fld", type: "text", maxLength: 200, placeholder: "New task (short title)", "aria-label": "New task title" }), text = el("textarea", { class: "field", rows: 2, placeholder: "Details (optional)", "aria-label": "New task details" });
  const add = el("button", { type: "button", class: "btn p", textContent: "Add task", onclick: async () => {
    const ti = title.value.trim(); if (!ti) return void toast("Give the task a title.");
    add.disabled = true; try { await api(`/agents/${encodeURIComponent(name)}/tasks`, "POST", text.value.trim() ? { title: ti, text: text.value.trim() } : { title: ti }); toast("Task added."); } catch (err) { toast(err.message); } drawTasks(name); } });
  title.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); add.click(); } };
  box.append(el("label", { class: "l", textContent: "Add a task" }), title, text, el("div", { class: "acts" }, add));
}
let globalPaused = false;
function drawGlobalPause() { const b = $("pauseAllBtn"); if (!b) return; b.classList.toggle("on", globalPaused); b.title = globalPaused ? "Global pause is on for every Supervised and Autonomous agent. Agents that are Off are not affected. Click to resume." : "Pause every Supervised and Autonomous agent (agents that are Off are not affected)"; b.setAttribute("aria-pressed", String(globalPaused)); b.setAttribute("aria-label", b.title); }
async function loadGlobalPause() { try { globalPaused = !!(await api("/autonomy/global")).paused; } catch { return; } drawGlobalPause(); }
$("needsBtn").onclick = () => showNeeds().catch((err) => toast(err.message));
$("needsTabs").addEventListener("click", (e) => { const b = e.target.closest("button[data-tab]"); if (b) { needsTab = b.dataset.tab; drawNeeds(); } });
$("pauseAllBtn").onclick = async () => {
  if (!globalPaused && !confirm("Pause every Supervised and Autonomous agent now? Agents that are Off are not affected. Running turns are not cut, but no new work starts until you resume.")) return;
  try { await api(`/autonomy/global/${globalPaused ? "resume" : "pause"}`, "POST", {}); globalPaused = !globalPaused; toast(globalPaused ? "Paused all Supervised and Autonomous agents." : "Agents resumed."); drawGlobalPause(); } catch (err) { toast(err.message); } };
async function showApps(name) {
  $("appTitle").textContent = `Apps: ${name}`; const box = $("appList"); let timer = null;
  const draw = async () => { let r; try { r = await api(`/agents/${encodeURIComponent(name)}/apps`); } catch (err) { box.innerHTML = `<div class="rnote warn">${esc(err.message)}</div>`; return false; }
    box.innerHTML = r.browser ? "" : '<div class="rnote warn">This agent\'s browser is turned off, so it has no live screen. Turn the browser on in Edit profile first.</div>'; let busy = false;
    r.apps.forEach((a) => { const d = document.createElement("div"); d.className = "prow"; const job = a.job, working = job && job.state === "working"; busy = busy || working;
      const status = working ? `${job.action}...` : job ? "failed" : !a.installed ? "not installed" : a.running === null ? "installed" : a.running ? "running" : "installed, not running";
      d.innerHTML = `<div class="t"><b>${esc(a.label)}</b><div class="st plain">${esc(a.blurb)}</div>${a.experimental ? `<div class="st plain bad">${esc(a.experimental)}</div>` : ""}${job && job.state === "failed" ? `<div class="st plain bad">${esc(job.message)}</div>` : ""}</div><span class="st">${esc(status)}</span>`;
      const mk = (label, act, cls = "") => { const b = document.createElement("button"); b.type = "button"; b.className = `btn sm ${cls}`; b.textContent = label; b.disabled = working || !r.browser; b.onclick = async () => { try { await api(`/agents/${encodeURIComponent(name)}/apps/${a.id}`, "POST", { action: act }); } catch (err) { toast(err.message); } draw(); }; d.append(b); };
      if (!a.installed) mk(a.id === "wechat" ? "Install (about 200 MB)" : "Install", "install", "p");
      else { a.actions.filter((x) => x !== "install").forEach((x) => mk({ open: "Open", on: "Turn on", off: "Turn off" }[x] || x[0].toUpperCase() + x.slice(1), x)); }
      if (a.installed) { const b = document.createElement("button"); b.type = "button"; b.className = "btn sm"; b.textContent = "Show screen"; b.onclick = () => { appDlg.close(); openBrowser(name); }; d.append(b); }
      box.append(d); });
    return busy; };
  const loop = async () => { const busy = await draw(); clearTimeout(timer); if (appDlg.open && busy) timer = setTimeout(loop, 3000); };
  appDlg.addEventListener("close", () => clearTimeout(timer), { once: true }); await loop(); if (!appDlg.open) appDlg.showModal();
  box.addEventListener("click", () => setTimeout(() => { if (appDlg.open) loop(); }, 400));
}
async function showVault() {
  let editing = null;
  const agentsList = () => state.agents.filter((a) => a.kind !== "external").map((a) => a.name);
  const drawForm = (e) => { editing = e; $("vaultFormTitle").textContent = e ? `Edit ${e.service}` : "Add a login"; $("vService").value = e?.service ?? ""; $("vAccount").value = e?.account ?? ""; $("vPass").value = ""; $("vNotes").value = e ? [e.url, e.notes].filter(Boolean).join(" | ") : "";
    $("vKeep").textContent = e ? "(leave empty to keep the current one)" : ""; $("vCancelEdit").hidden = !e;
    $("vAgents").innerHTML = agentsList().map((n) => `<label class="vag"><input type="checkbox" value="${esc(n)}" ${e?.agents.includes(n) ? "checked" : ""}>${esc(n)}</label>`).join(""); };
  const draw = async () => { const { entries, log } = await api("/vault"); const box = $("vaultList"); box.innerHTML = entries.length ? "" : '<div class="prow"><div class="t">No logins yet.</div></div>';
    entries.forEach((e) => { const d = document.createElement("div"); d.className = "prow"; d.innerHTML = `<div class="t"><b>${esc(e.service)}</b>${e.account ? ` <span class="st">${esc(e.account)}</span>` : ""}<div class="st">${e.agents.length ? "Shared with " + esc(e.agents.join(", ")) : "Not shared with any agent yet"}</div></div>`;
      const mk = (label, fn) => { const b = document.createElement("button"); b.type = "button"; b.className = "btn sm"; b.textContent = label; b.onclick = fn; d.append(b); };
      mk("Edit", () => drawForm(e)); mk("Delete", async () => { if (!confirm(`Delete the saved login for ${e.service}?`)) return; await api(`/vault/${e.id}`, "DELETE"); if (editing?.id === e.id) drawForm(null); draw(); }); box.append(d); });
    $("vaultLog").innerHTML = log.length ? log.map((l) => `<div>${esc(new Date(l.at).toLocaleString())}: ${esc(l.agent)} asked for ${esc(l.service)}${l.ok ? "" : " (refused: not shared)"}</div>`).join("") : "No requests yet."; };
  $("vSave").onclick = async () => { const note = $("vNotes").value.trim(), body = { service: $("vService").value, account: $("vAccount").value, notes: note, agents: [...$("vAgents").querySelectorAll("input:checked")].map((x) => x.value) };
    if ($("vPass").value) body.password = $("vPass").value; else if (!editing) { toast("Enter a password"); return; }
    try { await api(editing ? `/vault/${editing.id}` : "/vault", "POST", body); $("vPass").value = ""; toast("Saved"); drawForm(null); draw(); } catch (err) { toast(err.message); } };
  $("vCancelEdit").onclick = () => drawForm(null);
  drawForm(null); await draw(); vaultDlg.showModal();
}
async function showReminders(name) {
  $("remTitle").textContent = `Reminders: ${name}`; const box = $("remList"), utc = (t) => new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const draw = async () => { const { reminders } = await api(`/reminders?agent=${encodeURIComponent(name)}`); const rows = reminders.filter((r) => r.status === "pending").concat(reminders.filter((r) => r.status !== "pending").sort((a, b) => b.due.localeCompare(a.due)).slice(0, 8));
    box.innerHTML = rows.length ? "" : '<div class="prow"><div class="t">No reminders yet.</div></div>';
    rows.forEach((r) => { const d = document.createElement("div"); d.className = "prow"; d.innerHTML = `<div class="t ${r.status !== "pending" ? "done" : ""}">${esc(r.note.length > 240 ? r.note.slice(0, 240) + "…" : r.note)}<div class="st">${utc(r.due)}${r.auto ? " · automatic" : ""}</div></div><span class="st">${esc(r.status)}</span>`;
      if (r.status === "pending") { const b = document.createElement("button"); b.type = "button"; b.className = "btn sm"; b.textContent = "Cancel"; b.onclick = async () => { await api(`/reminders/${r.id}`, "DELETE"); draw(); }; d.append(b); } box.append(d); }); };
  await draw(); remDlg.showModal();
}
async function showPromises(name) {
  $("promTitle").textContent = `Promises: ${name}`; const box = $("promList");
  const draw = async () => { const { promises } = await api(`/promises?agent=${encodeURIComponent(name)}`); box.innerHTML = promises.length ? "" : '<div class="prow"><div class="t">No promises yet.</div></div>';
    promises.forEach((p) => { const d = document.createElement("div"); d.className = "prow"; d.innerHTML = `<div class="t ${p.status !== "active" ? "done" : ""}">${esc(p.text)}${p.note ? `<div class="st">${esc(p.note)}</div>` : ""}</div><span class="st">${esc(p.status)}</span>`;
      const mk = (label, st) => { const b = document.createElement("button"); b.type = "button"; b.className = "btn sm"; b.textContent = label; b.onclick = async () => { await api(`/promises/${p.id}`, "POST", { status: st }); draw(); }; d.append(b); };
      if (p.status === "active") { mk("Done", "done"); mk("Cancel", "cancelled"); } else mk("Reopen", "active"); box.append(d); }); };
  await draw(); promDlg.showModal();
}
const gb = (b) => (b / 2 ** 30).toFixed(1);
async function showResources(name) {
  const dlg = resDlg; $("resTitle").textContent = `Resources and model: ${name}`; let info;
  try { info = await api(`/agents/${encodeURIComponent(name)}/resources`); } catch (err) { toast(err.message); return; }
  const bd = info.bounds, memGb = (mb) => mb / 1024;
  const setR = (id, min, max, step, v) => { const r = $(id + "R"), n = $(id); [r, n].forEach((x) => { x.min = min; x.max = max; x.step = step; x.value = v; }); r.oninput = () => (n.value = r.value, notes()); n.oninput = () => (r.value = n.value, notes()); };
  $("rsModel").innerHTML = [...new Set([...info.models, info.model])].map((m) => `<option value="${esc(m)}" ${m === info.model ? "selected" : ""}>${esc(m.replace("claude-", ""))}</option>`).join("");
  const legacy = info.res.diskGb === null, curDisk = legacy ? Math.max(5, Math.ceil(info.usage.diskUsedBytes / 2 ** 30 * 1.5) || 20) : info.res.diskGb;
  setR("rsCpu", bd.cpusMin, bd.cpusMax, 1, Math.max(bd.cpusMin, Math.round(info.res.cpus))); setR("rsMem", 1, Math.floor(memGb(bd.memMaxMb)), 1, Math.max(1, Math.round(memGb(info.res.memoryMb)))); setR("rsDisk", bd.diskMinGb, bd.diskMaxGb, 1, curDisk);
  $("rsPresets").innerHTML = ""; Object.entries(info.presets).forEach(([k, v]) => { const b = document.createElement("button"); b.type = "button"; b.className = "btn sm"; b.textContent = `${k[0].toUpperCase() + k.slice(1)}: ${v.cpus} CPU, ${memGb(v.memoryMb)} GB, ${v.diskGb} GB`;
    b.onclick = () => { $("rsCpu").value = $("rsCpuR").value = v.cpus; $("rsMem").value = $("rsMemR").value = memGb(v.memoryMb); $("rsDisk").value = $("rsDiskR").value = v.diskGb; notes(); }; $("rsPresets").append(b); });
  const u = info.usage, bar = (pct) => `<div class="ubar"><i class="${pct >= 99 ? "full" : pct >= 80 ? "warn" : ""}" style="width:${Math.min(100, pct)}%"></i></div>`;
  const diskPct = !legacy && u.diskSizeBytes ? Math.round((u.diskUsedBytes / u.diskSizeBytes) * 100) : 0;
  $("rsUsage").innerHTML = !u.running ? `<span>Usage</span><span>container is not running</span>` :
    `<span>CPU now</span><span>${u.cpuPct}% of ${info.res.cpus} core${info.res.cpus === 1 ? "" : "s"}${bar(Math.min(100, u.cpuPct / info.res.cpus))}</span>
     <span>Memory now</span><span>${esc(u.memory)} (${u.memoryPct}%)${bar(u.memoryPct)}</span>
     <span>Disk now</span><span>${legacy ? `${gb(u.diskUsedBytes)} GB used, <b>no size limit yet</b>` : `${gb(u.diskUsedBytes)} of ${gb(u.diskSizeBytes)} GB (${diskPct}%)${bar(diskPct)}`}</span>`;
  function notes() { const n = [], cpu = Number($("rsCpu").value), mem = Number($("rsMem").value), dk = Number($("rsDisk").value);
    const vm = info.vm; if (vm) { const over = []; if (vm.cpus && cpu > vm.cpus) over.push(`${vm.cpus} cores`); if (vm.memMb && mem * 1024 > vm.memMb) over.push(`${Math.floor(vm.memMb / 1024)} GB of memory`); if (vm.diskGb && dk > vm.diskGb) over.push(`${vm.diskGb} GB of disk`); if (over.length) n.push(["warn", `The Docker VM only has ${over.join(", ")}. The agent is capped at what you set but cannot use more than the VM has. To really give it more, resize the VM (colima stop; colima start --cpu 8 --memory 16 --disk 100), which restarts every agent.`]); }
    if (info.browser && mem < 2) n.push(["warn", "Under 2 GB the agent's browser may crash: Chromium shares this memory limit."]);
    if (legacy) n.push(["", `Disk: this agent has no size limit yet. Applying moves its workspace into a ${dk} GB limited volume. The agent restarts once; the old volume is kept as a backup.`]);
    else if (dk < info.res.diskGb) n.push(["warn", `Shrinking the disk restarts the agent. Data must fit (it uses ${gb(u.diskUsedBytes)} GB).`]);
    else if (dk > info.res.diskGb) n.push(["", "Growing the disk happens live."]);
    if (u.running && info.busy && (legacy || dk < info.res.diskGb)) n.push(["warn", "The agent is working right now; the restart waits until you stop it or it is idle."]);
    $("rsNotes").innerHTML = n.map(([c, t]) => `<div class="rnote ${c}">${esc(t)}</div>`).join(""); return n; }
  notes();
  const apply = async (confirmRestart) => { const body = { cpus: Number($("rsCpu").value), memoryMb: Math.round(Number($("rsMem").value) * 1024), diskGb: Number($("rsDisk").value), model: $("rsModel").value, confirmRestart };
    $("rsApply").disabled = true;
    try { const r = await api(`/agents/${encodeURIComponent(name)}/resources`, "POST", body); toast(r.restarted ? `${name} updated and restarted on the same volume` : `${name} updated`); await refresh(); drawHeader(); dlg.close(); }
    catch (err) { const j = err.info || {};
      if (j.needsRestart && !j.busy && !confirmRestart) { if (confirm(`This restarts ${name} (same volume, nothing is lost):\n- ${j.needsRestart.join("\n- ")}\n\nContinue?`)) return apply(true); }
      else toast(err.message); }
    $("rsApply").disabled = false; };
  $("resForm").onsubmit = (ev) => { ev.preventDefault(); apply(false); };
  $("rsLay").hidden = !!state.agents.find((a) => a.name === name)?.canHire; 
  $("rsLay").onclick = () => { dlg.close(); removeAgent(name); };
  dlg.showModal();
}
function removeAgent(name) { 
  $("layTitle").textContent = `Lay off ${name}`; $("laySub").textContent = `This deletes ${name}'s container and volume and removes it from every room. Conversation history is kept and its notes are archived. This cannot be undone, so keep the workspace archive.`;
  $("layName").value = ""; $("layGo").disabled = true; $("layArch").checked = true; $("layDl").href = `/api/agents/${encodeURIComponent(name)}/archive`; $("layDl").setAttribute("download", `${name}-workspace.tar.gz`);
  $("layName").oninput = () => ($("layGo").disabled = $("layName").value !== name);
  $("layForm").onsubmit = async (ev) => { ev.preventDefault(); if ($("layName").value !== name) return; $("layGo").disabled = true; $("layGo").textContent = "Archiving…";
    try { const r = await api(`/agents/${encodeURIComponent(name)}?confirm=${encodeURIComponent(name)}&archive=${$("layArch").checked ? 1 : 0}`, "DELETE"); layDlg.close(); toast(`${name} laid off${r.workspaceArchive ? `; workspace saved to ${r.workspaceArchive}` : ""}`, 8000); await refresh(); const first = state.conversations[0]; if (first) open(first.id); }
    catch (err) { toast(err.message); } $("layGo").textContent = "Lay off"; $("layGo").disabled = $("layName").value !== name; };
  layDlg.showModal();
}

const pendingFiles = {}; 
const kb = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
function drawChips() { const box = $("chips"); box.innerHTML = ""; (pendingFiles[cur] || []).forEach((f, i) => { const c = document.createElement("span"); c.className = "fchip"; c.innerHTML = `${esc(f.name)} (${kb(f.size)})`; const x = document.createElement("button"); x.type = "button"; x.textContent = "x"; x.setAttribute("aria-label", "Remove attachment"); x.onclick = () => { pendingFiles[cur].splice(i, 1); drawChips(); updSend(); }; c.append(x); box.append(c); }); }
$("attb").onclick = () => $("fileIn").click();
$("fileIn").onchange = async () => {
  const id = cur; for (const f of $("fileIn").files) {
    if (f.size > 25 * 1048576) { toast(`${f.name} is larger than 25 MB`); continue; }
    try { const data = await new Promise((res, rej) => { const rd = new FileReader(); rd.onload = () => res(String(rd.result).split(",")[1]); rd.onerror = rej; rd.readAsDataURL(f); });
      const ref = await api("/files", "POST", { name: f.name, data }); (pendingFiles[id] ||= []).push(ref); } catch (err) { toast(err.message); } }
  $("fileIn").value = ""; if (id === cur) { drawChips(); updSend(); }
};
const filesEl = (files) => { const w = document.createElement("div"); w.className = "files"; files.forEach((f) => { const a = document.createElement("a"); a.className = "fchip"; a.href = `/api/files/${f.id}`; a.download = f.name; a.textContent = `${f.name} (${kb(f.size)})`; w.append(a);
  if (/\.(png|jpe?g|gif|webp)$/i.test(f.name)) { const im = document.createElement("img"); im.src = `/api/files/${f.id}?inline=1`; im.alt = f.name; im.loading = "lazy"; w.append(im); } }); return w; };

const bsess = {};          
const bviews = [];         
let pipView = null;        
const bhost = (u) => { try { return new URL(u).host; } catch { return ""; } };
const liveView = (agent) => bviews.find((v) => v.agent === agent && !v.ended);
function targetConv(agent) { for (const c of [cur, ...Object.keys(typing)]) if (c && typing[c]?.[agent]) return c; return `dm:${agent}`; } 

function makeView(agent, mode) {
  const el = document.createElement("div"); el.className = `bv ${mode}`; el.dataset.agent = agent;
  el.innerHTML = `<div class="bvh"><span class="chip agent" data-r="chip">Connecting</span><span class="bvu" data-r="url"></span><span class="pl"></span>
      ${mode === "inline" ? '<button type="button" class="btn sm" data-r="pop" title="Open in a floating window">Pop out</button>' : ""}<button type="button" class="btn sm" data-r="max">Expand</button><button type="button" class="btn sm" data-r="close" title="${mode === "pip" ? "Close the window" : "Collapse (the agent keeps its browser)"}">${mode === "pip" ? "Close" : "Hide"}</button></div>
    <div class="bvb"><div class="cv" data-r="cv"></div><img data-r="shot" alt="" hidden><div class="pm" data-r="msg" hidden></div><div class="pm vm" data-r="vmsg" hidden></div></div>
    <div class="bvf"><button type="button" class="btn sm p" data-r="take">Take control</button><button type="button" class="btn sm" data-r="dismiss" hidden>Dismiss request</button>
      <input type="text" data-r="note" placeholder="Hand-back note (optional)" hidden><button type="button" class="btn sm p" data-r="back" hidden>Hand back</button>
      <input type="text" data-r="typ" placeholder="Type into the focused field, then Enter" hidden><button type="button" class="btn sm" data-r="reconnect" hidden>Reconnect</button><button type="button" class="btn sm" data-r="restart" title="Close pages and restart this browser">Restart browser</button></div>`;
  const v = { agent, mode, el, r: (n) => el.querySelector(`[data-r="${n}"]`), rfb: null, ctl: null, poll: null, shot: null, ended: false, manual: false, conv: cur, sid: bsess[agent]?.id ?? 0, seq: null, ph: null, idle: null };
  const r = v.r;
  r("max").onclick = () => { el.classList.toggle("max"); r("max").textContent = el.classList.contains("max") ? "Shrink" : "Expand"; };
  r("close").onclick = () => (mode === "pip" ? pipClose() : endView(v));
  if (r("pop")) r("pop").onclick = () => pipOpen(agent);
  r("take").onclick = () => vCall(v, "take"); r("dismiss").onclick = () => vCall(v, "cancel");
  r("back").onclick = async () => { await vCall(v, "release", { note: r("note").value.trim() }); r("note").value = ""; };
  r("reconnect").onclick = () => vVnc(v);
  r("restart").onclick = async () => { if (confirm("Restart this browser? Open pages are closed; logins are kept.")) { await vCall(v, "restart"); setTimeout(() => vVnc(v), 2500); } };
  r("typ").onkeydown = async (ev) => { if (ev.key !== "Enter" || !r("typ").value) return; const text = r("typ").value; r("typ").value = ""; try { await api(`/agents/${encodeURIComponent(agent)}/browser/type`, "POST", { text, submit: false }); } catch (err) { toast(err.message); r("typ").value = text; } };
  return v;
}
async function vStart(v) { await vControl(v); vVnc(v); v.poll = setInterval(() => vControl(v), 2000); }
function vStop(v) { clearInterval(v.poll); clearInterval(v.shot); clearTimeout(v.frameTimer); clearTimeout(v.idle); try { v.rfb?.disconnect(); } catch {} v.rfb = null; }
async function vCall(v, action, body = {}) { try { v.ctl = await api(`/agents/${encodeURIComponent(v.agent)}/browser/${action}`, "POST", body); vDraw(v); } catch (err) { toast(err.message); } }
async function vControl(v) { try { v.ctl = await api(`/agents/${encodeURIComponent(v.agent)}/browser/control`); } catch { v.ctl = null; } vDraw(v); }
function vDraw(v) {
  if (v.ended) return; const { r, ctl } = v, human = ctl?.holder === "human", ask = ctl?.pending;
  r("chip").className = "chip " + (human ? "human" : ask ? "ask" : "agent");
  r("chip").textContent = !ctl ? "Unavailable" : human ? "You have control" : ask ? "Needs your help" : "Agent has control";
  const bs = bsess[v.agent]; r("url").textContent = bs?.url && bs.url !== "about:blank" ? bs.url : "";
  r("take").hidden = human; r("dismiss").hidden = !ask; r("note").hidden = r("back").hidden = !human; r("typ").hidden = !human;
  const m = r("msg"); m.hidden = !(ask && ctl.reason) || human; m.textContent = ask && ctl.reason ? `${v.agent} asks: ${ctl.reason}` : "";
  if (v.rfb) v.rfb.viewOnly = !human; 
}
const buildId = () => (typeof BUILD === "string" && !BUILD.startsWith("__") ? BUILD : "dev");
async function vVnc(v) { 
  const { r } = v; try { v.rfb?.disconnect(); } catch {} v.rfb = null; clearInterval(v.shot); clearTimeout(v.frameTimer);
  const log = []; let frames = 0, connected = false, gaveUp = false;
  const say = (t, bad) => { const m = r("vmsg"); m.classList.toggle("ok", !bad); m.textContent = t ? `${t} [page ${buildId()}${log.length ? "; " + log.join(", ") : ""}]` : ""; m.hidden = !t; r("url").title = t ? `${t} (page ${buildId()}; ${log.join(", ")})` : `page ${buildId()}; ${log.join(", ")}`; };
  const fail = (why) => { if (gaveUp) return; gaveUp = true; clearTimeout(v.frameTimer); r("reconnect").hidden = false; say(`Live view could not connect: ${why}. Showing screenshots; Reconnect to retry.`, true); vShots(v); };
  try {
    const { default: RFB } = await import("/novnc/core/rfb.js");
    r("cv").innerHTML = ""; r("shot").hidden = true; say("Connecting…");
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/agents/${encodeURIComponent(v.agent)}/browser/vnc-ws`); ws.binaryType = "arraybuffer";
    ws.addEventListener("message", () => { if (!connected || v.rfb?.ws !== ws) return; frames++; if (frames === 1) { 
      log.push("first frame"); clearTimeout(v.frameTimer); if (gaveUp) { clearInterval(v.shot); r("shot").hidden = true; gaveUp = false; r("reconnect").hidden = true; } say(""); } });
    ws.addEventListener("close", (e) => { log.push(`ws closed ${e.code}${e.reason ? " " + e.reason : ""}`); });
    const rfb = new RFB(r("cv"), ws, { shared: true }); rfb.ws = ws;
    rfb.scaleViewport = true; rfb.background = "#111"; rfb.viewOnly = v.ctl?.holder !== "human"; v.rfb = rfb; r("reconnect").hidden = true;
    v.frameTimer = setTimeout(() => { if (!connected && v.rfb === rfb) { log.push("no answer in 10 s"); v.rfb = null; try { rfb.disconnect(); } catch {} fail("no answer from the server in 10 s"); } }, 10000); 
    rfb.addEventListener("connect", () => { if (v.rfb !== rfb) return; connected = true; clearTimeout(v.frameTimer); log.push("connect"); say("Connected, waiting for the first picture…");
      v.frameTimer = setTimeout(() => { if (frames) return; log.push("no frame in 8 s"); gaveUp = true; r("reconnect").hidden = false; say("No picture after 8 s. Showing screenshots; Reconnect to retry.", true); vShots(v); }, 8000); });
    rfb.addEventListener("desktopname", (e) => { log.push("desktopname"); });
    rfb.addEventListener("securityfailure", (e) => { log.push("securityfailure"); if (v.rfb === rfb) { v.rfb = null; fail(`security failure${e.detail?.reason ? " (" + e.detail.reason + ")" : ""}`); } });
    rfb.addEventListener("disconnect", (e) => { log.push(e.detail?.clean ? "disconnect (clean)" : "disconnect (unclean)"); if (v.rfb !== rfb) return; v.rfb = null; fail(e.detail?.clean ? "the connection was closed" : "the connection dropped or was refused"); });
  } catch (err) { fail(String(err?.message || err).slice(0, 80)); }
}
function vShots(v) {
  const { r } = v; if (!v.rfb) r("cv").innerHTML = ""; const img = r("shot"); img.hidden = false; clearInterval(v.shot);
  const tick = async () => { try { const res = await fetch(`/api/agents/${encodeURIComponent(v.agent)}/browser/screenshot?t=${Date.now()}`); if (res.ok) { const u = URL.createObjectURL(await res.blob()); const old = img.src; img.src = u; if (old.startsWith("blob:")) URL.revokeObjectURL(old); } } catch {} };
  tick(); v.shot = setInterval(tick, 1000);
}

function placeView(v) {
  if (v.mode !== "inline" || v.conv !== cur) return;
  const stick = nearBottom(); 
  let host = null;
  if (v.seq != null) host = sc.querySelector(`.m[data-seq="${v.seq}"] .main`);
  if (!host) {
    const last = sc.lastElementChild, lm = conv.messages.at(-1);
    if (last && last.matches(".m") && lm && lm.from === v.agent && last.dataset.seq == lm.seq && !last.querySelector(".bv, details.browser-ended") && Date.now() - Date.parse(lm.at) < 600e3) { host = last.querySelector(".main"); v.seq = lm.seq; v.ph = null; }
    else {
      const ph = msgNode({ seq: -1, from: v.agent, text: "", at: new Date().toISOString() }, lm, null), row = ph.querySelector(".m"); row.dataset.placeholder = "browser"; delete row.dataset.seq;
      sc.append(ph); host = row.querySelector(".main"); v.ph = row; v.seq = null;
    }
  }
  host.append(v.el); if (stick) sc.scrollTop = sc.scrollHeight;
}
function relocateViews(msg, node) { 
  const main = sc.querySelector(`.m[data-seq="${msg.seq}"] .main`); 
  if (main) for (const v of bviews) if (v.conv === cur && v.agent === msg.from && v.ph && document.contains(v.ph)) { main.append(v.el); v.seq = msg.seq; v.ph.remove(); v.ph = null; }
}
function restoreViews() { for (const v of bviews) if (v.conv === cur) { v.ph = null; placeView(v); } autoMount(); }

function mountInline(agent, manual = false) {
  const old = liveView(agent);
  if (old) { if (old.conv === cur) { if (!document.contains(old.el)) placeView(old); return old; } if (manual) { endView(old, true); } else return old; }
  const v = makeView(agent, "inline"); v.manual = manual; v.conv = manual ? cur : targetConv(agent); v.sid = bsess[agent]?.id ?? 0; bviews.push(v);
  if (v.conv === cur) placeView(v);
  vStart(v); drawNav(); return v;
}
async function endView(v, quiet) { 
  if (v.ended) return; v.ended = true; vStop(v);
  if (!quiet) { try { const res = await fetch(`/api/agents/${encodeURIComponent(v.agent)}/browser/screenshot?t=${Date.now()}`); if (res.ok) v.frame = URL.createObjectURL(await res.blob()); } catch {} }
  const bs = bsess[v.agent], when = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), host = bhost(bs?.url);
  const row = document.createElement("details"); row.className = "browser-ended"; row.dataset.agent = v.agent;
  row.innerHTML = `<summary>Browser session ended ${esc(when)}${host ? `, ${esc(host)}` : ""}${v.frame ? "" : " (no frame captured)"}</summary><div class="bvfrozen">${v.frame ? `<img src="${v.frame}" alt="Last frame of the browser session">` : ""}</div>`;
  if (v.el.parentNode) v.el.replaceWith(row); v.el = row; drawNav(); drawHeader();
}
function autoMount() { for (const a of Object.keys(bsess)) if (bsess[a]?.active && targetConv(a) === cur && !liveView(a)) mountInline(a); }
function sessionEvent(e) {
  bsess[e.agent] = e; const v = liveView(e.agent);
  if (e.active) {
    if (v) { clearTimeout(v.idle); if (!v.manual && v.sid && v.sid !== e.id) endView(v); else v.sid = e.id; }
    if (targetConv(e.agent) === cur && !liveView(e.agent)) mountInline(e.agent);
    for (const x of [...bviews, pipView].filter(Boolean)) if (x.agent === e.agent) vDraw(x);
  } else if (v && !v.manual) { clearTimeout(v.idle); v.idle = setTimeout(() => { if (!v.ended && v.ctl?.holder !== "human") endView(v); }, 4000); } 
  drawNav(); drawHeader();
}
function browserEvent(e) { 
  if (e.event === "request") toast(`${e.agent} needs your help in its browser`);
  for (const x of [...bviews.filter((v) => !v.ended), pipView].filter(Boolean)) if (x.agent === e.agent) { if (e.control) x.ctl = e.control; vDraw(x); }
}
const browsingConvs = () => { const m = {}; for (const [a, s] of Object.entries(bsess)) if (s?.active) { const t = targetConv(a); (m[t] ||= []).push(a); } return m; }; 
function openBrowser(agent) { const v = liveView(agent); if (v && v.conv === cur) { v.el.scrollIntoView({ block: "center" }); return; } mountInline(agent, true); }

function pipOpen(agent) {
  pipClose(); const v = makeView(agent, "pip"); pipView = v; document.body.append(v.el);
  const hd = v.el.querySelector(".bvh"); let drag = null;
  const clamp = () => { if (!v.el.style.left) return; const b = v.el.getBoundingClientRect(); v.el.style.left = Math.min(Math.max(0, b.left), Math.max(0, innerWidth - b.width)) + "px"; v.el.style.top = Math.min(Math.max(0, b.top), Math.max(0, innerHeight - 48)) + "px"; }; 
  hd.onpointerdown = (ev) => { if (ev.target.closest("button") || v.el.classList.contains("max")) return; const b = v.el.getBoundingClientRect(); drag = { x: ev.clientX - b.left, y: ev.clientY - b.top }; hd.setPointerCapture(ev.pointerId); ev.preventDefault(); };
  hd.onpointermove = (ev) => { if (!drag) return; v.el.style.left = Math.max(0, ev.clientX - drag.x) + "px"; v.el.style.top = Math.max(0, ev.clientY - drag.y) + "px"; v.el.style.right = v.el.style.bottom = "auto"; clamp(); };
  hd.onpointerup = hd.onpointercancel = () => { drag = null; };
  v.mm = clamp; addEventListener("resize", v.mm); vStart(v);
}
function pipClose() { const v = pipView; if (!v) return; vStop(v); removeEventListener("resize", v.mm); v.el.remove(); pipView = null; }

const txt = $("txt");
const MAX_MEMBER_TEXT = 8000; 
const updSend = () => { const c = $("txtCnt"); if (c) { const left = MAX_MEMBER_TEXT - txt.value.length; c.hidden = me?.role !== "member" || left > 1000; c.textContent = left < 0 ? `${-left} too many characters` : `${left} left`; c.classList.toggle("bad", left < 0); } $("send").disabled = (!txt.value.trim() && !(pendingFiles[cur] || []).length) || !cur || !!me?.readOnly || (me?.role === "member" && me.memberSend === false) || (me?.role === "member" && txt.value.length > MAX_MEMBER_TEXT); txt.style.height = "auto"; txt.style.height = Math.min(txt.scrollHeight, 240) + "px"; };
function sendError(err) { 
  if (err.status === 429) { const s = err.retryAfter; return s ? `You are sending too fast. Try again in ${s >= 90 ? Math.ceil(s / 60) + " minutes" : s + " seconds"}.` : "You are sending too fast. Try again in a moment."; }
  if (err.message === "member sending is off" || err.message === "member sending is not enabled yet") return "Sending is not turned on for members yet.";
  if (err.message === "read-only") return "You have read-only access here, so you cannot post.";
  if (err.message === "not granted") return "You do not have access to post in this conversation.";
  if (err.message === "too long") return `That message is too long (limit ${MAX_MEMBER_TEXT} characters).`;
  return err.message;
}

let thread = null; 
const countLabel = (n) => (n === 1 ? "1 reply" : `${n} replies`);
function countBtn(n) { const b = document.createElement("button"); b.type = "button"; b.className = "rcount"; b.dataset.rc = "1"; b.textContent = countLabel(n); return b; }
function setCount(seq, n) { 
  n = Number(n); if (!Number.isInteger(n) || n < 0 || !conv) return; const pm = conv.messages.find((x) => x.seq === seq); if (pm) pm.replyCount = n;
  const node = sc.querySelector(`.m[data-seq="${seq}"]`); if (!node) return; const old = node.querySelector(".rcount"); if (!n) return void old?.remove();
  if (old) old.textContent = countLabel(n); else node.querySelector(".main").append(countBtn(n));
}
const threadRo = () => !!me?.readOnly || (me?.role === "member" && (me.memberSend === false || me.canSend === false));
function threadAdd(msg) { 
  const body = $("threadBody"); if (body.querySelector(`[data-seq="${msg.seq}"]`)) return;
  const last = [...body.querySelectorAll(".m")].at(-1); body.append(msgNode(msg, last ? { from: last.dataset.from, at: last.dataset.at } : null, null)); const m = body.lastElementChild; if (m) { m.dataset.from = msg.from; m.dataset.at = msg.at; }
  const dv = body.querySelector(".tdiv"), n = body.querySelectorAll(".m").length - 1; if (dv && n > 0) dv.textContent = countLabel(n); 
  body.scrollTop = body.scrollHeight;
}
async function openThread(seq) {
  if (!cur || !conv) return; thread = { conv: cur, seq, loading: false, buf: [] }; $("thread").hidden = false; $("threadBody").textContent = "Loading…";
  $("threadTxt").disabled = $("threadSend").disabled = threadRo(); $("threadTxt").placeholder = threadRo() ? "You cannot post here." : "Reply in thread";
  await loadThread();
}
async function loadThread() {
  const t = thread; if (!t || t.loading) return; t.loading = true; t.buf = []; const body = $("threadBody");
  let j; try { j = await api(`/conversations/${encodeURIComponent(t.conv)}/threads/${encodeURIComponent(t.seq)}`); } catch { if (thread !== t) return; t.loading = false; if (t.shown) { for (const m of t.buf) threadAdd(m); t.buf = []; toast("Could not refresh the thread."); } else body.textContent = "That thread is not available."; return; } 
  if (thread !== t) return;
  const bySeq = new Map(); for (const r of Array.isArray(j.replies) ? j.replies : []) bySeq.set(r.seq, r); for (const r of t.buf) bySeq.set(r.seq, r);
  const replies = [...bySeq.values()].sort((x, y) => x.seq - y.seq); t.loading = false; t.buf = [];
  body.textContent = ""; body.append(msgNode(j.parent, null, null)); { const pn = body.lastElementChild; if (pn) { pn.dataset.from = j.parent.from; pn.dataset.at = j.parent.at; } }
  const d = document.createElement("div"); d.className = "tdiv"; d.textContent = replies.length ? countLabel(replies.length) : "No replies yet"; body.append(d);
  for (const r of replies) threadAdd(r); body.scrollTop = body.scrollHeight; $("threadTitle").textContent = "Thread"; t.shown = true;
}
function closeThread() { thread = null; $("thread").hidden = true; $("threadBody").textContent = ""; $("threadTxt").value = ""; }
function threadEvent(e) { 
  const pm = e.msg.parentId; if (e.conv === cur) { if (e.thread && e.thread.replyCount != null) setCount(pm, e.thread.replyCount); }
  if (thread && thread.conv === e.conv && thread.seq === pm) { if (thread.loading) thread.buf.push(e.msg); else threadAdd(e.msg); }
}
async function threadSubmit() {
  if (!thread || threadRo()) return; const text = $("threadTxt").value.trim(); if (!text) return; const t = thread, btn = $("threadSend"); btn.disabled = true;
  try { const m = await api(`/conversations/${encodeURIComponent(t.conv)}/messages`, "POST", { text, parentId: t.seq }, 20000); $("threadTxt").value = ""; if (thread && thread.conv === t.conv && thread.seq === t.seq && m?.seq) { if (thread.loading) thread.buf.push(m); else threadAdd(m); } }
  catch (err) { toast(err instanceof TypeError ? "Not sent: no connection" : sendError(err)); }
  btn.disabled = threadRo();
}
document.addEventListener("click", (e) => { const b = e.target.closest("[data-rp], [data-rc]"); if (!b || b.closest("#thread")) return; const m = b.closest(".m"); const seq = Number(m?.dataset.seq); if (Number.isInteger(seq) && seq > 0) openThread(seq); });
$("threadClose").onclick = closeThread; $("threadSend").onclick = threadSubmit;
$("threadTxt").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); threadSubmit(); } if (e.key === "Escape") closeThread(); });
const pending = []; 
function addMsg(msg, convId = cur) { 
  if (convId !== cur || !conv || conv.messages.some((x) => x.seq === msg.seq)) return false;
  const stick = nearBottom() || isMine(msg), prev = conv.messages.at(-1);
  conv.messages.push(msg); if (sc.querySelector(".empty")) sc.innerHTML = "";
  const mn = msgNode(msg, prev, null); addNode(mn); relocateViews(msg, mn);
  if (stick) sc.scrollTop = sc.scrollHeight; else $("jump").style.display = "block";
  markRead(); return true;
}
function pendDraw(p, failed) {
  p.el.textContent = ""; p.el.className = "sys pend" + (failed ? " fail" : "");
  const t = document.createElement("span"); t.textContent = (p.text.length > 120 ? p.text.slice(0, 120) + "…" : p.text) || "(attachment)"; p.el.append(t, document.createTextNode(failed ? " \u00b7 Not sent: " + failed + " " : " \u00b7 sending…"));
  if (failed) { const r = document.createElement("button"); r.type = "button"; r.className = "btn sm"; r.textContent = "Retry"; r.onclick = () => pendSend(p);
    const d = document.createElement("button"); d.type = "button"; d.className = "btn sm"; d.textContent = "Discard"; d.onclick = () => { pending.splice(pending.indexOf(p), 1); p.el.remove(); }; p.el.append(r, d); }
}
async function pendSend(p) {
  pendDraw(p, ""); let m;
  try { m = await api(`/conversations/${encodeURIComponent(p.conv)}/messages`, "POST", p.payload, 20000); } catch (err) { pendDraw(p, err instanceof TypeError ? "no connection" : sendError(err)); return; }
  pending.splice(pending.indexOf(p), 1); p.el.remove(); if (m?.seq) addMsg(m, p.conv); 
}
async function submit() {
  const text = txt.value.trim(), files = pendingFiles[cur] || []; if ((!text && !files.length) || !cur) return; txt.value = ""; pendingFiles[cur] = []; drawChips(); saveDraft(); updSend(); hideMention();
  const p = { conv: cur, text, el: document.createElement("div"), payload: me?.role === "member" ? { text } : { text, files: files.map((f) => f.id) } };
  pending.push(p); sc.querySelector(".empty")?.remove(); sc.append(p.el); sc.scrollTop = sc.scrollHeight; pendSend(p);
}
$("send").onclick = submit;
document.querySelectorAll("[data-wrap]").forEach((b) => (b.onclick = () => { const w = b.dataset.wrap, s = txt.selectionStart, e = txt.selectionEnd;
  txt.setRangeText(w + txt.value.slice(s, e) + w, s, e, "select"); txt.focus(); updSend(); }));
$("atb").onclick = () => { txt.setRangeText("@", txt.selectionStart, txt.selectionEnd, "end"); txt.focus(); mention(); };

let msel = 0, mlist = [];
function hideMention() { $("mpop").style.display = "none"; mlist = []; }
function mention() {
  const before = txt.value.slice(0, txt.selectionStart), m = before.match(/(^|\s)@([a-z0-9-]*)$/);
  if (!m || !conv) return hideMention();
  const pool = conv.kind === "room" ? conv.members : [];
  mlist = pool.filter((n) => n.startsWith(m[2])); if (!mlist.length) return hideMention();
  msel = Math.min(msel, mlist.length - 1);
  const p = $("mpop"); p.style.display = "block"; p.innerHTML = "";
  mlist.forEach((n, i) => { const r = document.createElement("div"); r.className = "row" + (i === msel ? " sel" : ""); r.innerHTML = av(n, "sm") + esc(n);
    r.onmousedown = (e) => { e.preventDefault(); pick(n); }; p.append(r); });
}
function pick(n) { const pos = txt.selectionStart, before = txt.value.slice(0, pos).replace(/@[a-z0-9-]*$/, "@" + n + " ");
  txt.value = before + txt.value.slice(pos); txt.selectionStart = txt.selectionEnd = before.length; hideMention(); txt.focus(); updSend(); }
txt.oninput = () => { updSend(); mention(); saveDraft(); };
txt.onkeydown = (e) => {
  if (mlist.length) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); msel = (msel + (e.key === "ArrowDown" ? 1 : mlist.length - 1)) % mlist.length; return mention(); }
    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); return pick(mlist[msel]); }
    if (e.key === "Escape") return hideMention();
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
};

function openRoomDlg() {
  $("rTitle").value = "";
  $("rMembers").innerHTML = state.agents.map((a) => `<label class="chk"><input type="checkbox" value="${esc(a.name)}">${av(a.name, "sm")}${esc(a.name)}</label>`).join("") || "<i>Hire an agent first.</i>";
  roomDlg.showModal();
}
function renderOrg() {
  const ag = state.agents, names = new Set(ag.map((a) => a.name)), kids = {}, roots = [];
  const mgr = (a) => { const m = a.profile?.manager; return m && names.has(m) && m !== a.name ? m : null; };
  const seen = new Set(); 
  for (const a of ag) { let cur = a, hops = 0; while (cur && mgr(cur) && hops++ < 60) cur = ag.find((x) => x.name === mgr(cur)); (hops >= 60 ? roots : mgr(a) ? (kids[mgr(a)] ??= []) : roots).push(a); }
  const node = (a) => {
    if (seen.has(a.name)) return ""; seen.add(a.name);
    const ext = a.kind === "external" || a.kind === "tmux", off = ext && !a.online, tag = a.kind === "tmux" ? "Mac" : a.kind === "external" ? "external" : a.canHire ? "default" : "";
    const sub = [a.profile?.role, a.profile?.team ? `team ${a.profile.team}` : ""].filter(Boolean).map(esc).join(" · ");
    const c = (kids[a.name] ?? []).map(node).join("");
    return `<li><button type="button" class="onode" data-agent="${esc(a.name)}">${av(a.name, "sm")}<span><b>${esc(a.name)}</b>${sub ? `<small>${sub}</small>` : ""}${tag ? `<span class="t">${tag}</span>` : ""}</span><span class="dot ${off ? "off" : ""}" title="${off ? "offline" : "online"}"></span></button>${c ? `<ul>${c}</ul>` : ""}</li>`;
  };
  const top = roots.map(node).join("");
  $("orgBody").innerHTML = `<ul><li><div class="onode you">${av("user", "sm")}<span><b>You</b><small>${ag.length} agent${ag.length === 1 ? "" : "s"}</small></span></div>${top ? `<ul>${top}</ul>` : ""}</li></ul>`;
  $("orgSub").textContent = ag.length ? "Who reports to whom. Set the manager in an agent's profile (Manage, Edit profile). Click an agent to open its DM." : "No agents yet.";
  $("orgBody").querySelectorAll(".onode[data-agent]").forEach((b) => { b.onclick = () => { orgDlg.close(); open(`dm:${b.dataset.agent}`); }; });
}
$("orgBtn").onclick = () => { renderOrg(); orgDlg.showModal(); };
function hireClick() { const hr = state.agents.find((a) => a.canHire); if (hr) open(`dm:${hr.name}`); else openWizard(); }
$("compose").onclick = hireClick;
$("signOutBtn").onclick = signOut;
let useRecovery = false;
$("mfaSwitch").onclick = () => { useRecovery = !useRecovery; $("mfaSwitch").textContent = useRecovery ? "Use the authenticator code instead" : "Use a recovery code instead"; $("mfaCode").placeholder = useRecovery ? "Recovery code" : "6-digit code"; $("mfaCode").removeAttribute("inputmode"); $("mfaCode").focus(); };
$("mfaForm").onsubmit = async (e) => { e.preventDefault(); const v = $("mfaCode").value.trim(); if (!v) return;
  if (mfaMode === "verify" && !useRecovery && !/^[0-9]{6}$/.test(v)) return void ($("mfaMsg").textContent = "Enter the 6-digit code from your authenticator app.");
  if (mfaMode === "enroll" && !/^[0-9]{6}$/.test(v)) return void ($("mfaMsg").textContent = "Enter the 6-digit code from your authenticator app.");
  if (mfaMode === "verify" && useRecovery && !/^[a-z2-7]{4}-[a-z2-7]{4}$/i.test(v)) return void ($("mfaMsg").textContent = "Enter a recovery code like abcd-efgh."); $("mfaGo").disabled = true; $("mfaMsg").textContent = "";
  try {
    if (mfaMode === "enroll") { const r = await mfaCall("/mfa/enroll/confirm", { code: v }); $("mfaForm").hidden = true; $("mfaEnroll").hidden = true; $("mfaSecret").textContent = ""; $("mfaLink").removeAttribute("href"); try { const q = $("mfaQr"); q.getContext("2d").clearRect(0, 0, q.width, q.height); q.width = q.height = 0; q.hidden = true; } catch {}  $("mfaCodeList").textContent = (r.recoveryCodes || []).join("\n"); $("mfaCodes").hidden = false; $("gateText").textContent = "Two-step sign-in is on."; }
    else { await mfaCall("/mfa/verify", useRecovery ? { recovery: v } : { code: v }); location.reload(); }
  } catch (err) { $("mfaMsg").textContent = err.message; } $("mfaGo").disabled = false; };
$("mfaCopy").onclick = async () => { try { await navigator.clipboard.writeText($("mfaCodeList").textContent); toast("Copied."); } catch { toast("Copy failed: select the codes and copy by hand."); } };
$("mfaSave").onclick = () => { const u = URL.createObjectURL(new Blob([$("mfaCodeList").textContent + "\n"], { type: "text/plain" })); const a = Object.assign(document.createElement("a"), { href: u, download: "orcie-recovery-codes.txt" }); a.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); };
$("gateOut").onclick = signOut; 
$("mfaDone").onclick = () => location.reload(); 
let wiz = { started: false, history: [], profile: null, busy: false };
const bub = (cls, t) => { const d = document.createElement("div"); d.className = "bub " + cls; d.textContent = t; $("hrchat").append(d); $("hrchat").scrollTop = 1e9; return d; };
function openWizard() {
  wiz = { started: false, history: [], profile: null, busy: false };
  $("aName").value = ""; $("aName").disabled = false; $("wstart").style.display = ""; $("hrchat").innerHTML = ""; $("hrin").value = "";
  bub("hr", "Hi! Pick a name and model above, then press Start. I'll ask what this agent is for, and we'll shape its role, tools and skills together. The plan on the right updates as we talk, and you can edit it directly too.");
  renderPlan(null); setBusy(false); agentDlg.showModal(); $("aName").focus();
}
function setBusy(b) {
  wiz.busy = b; $("hrsend").disabled = b || !wiz.started; $("hrin").disabled = !wiz.started;
  const fs = $("plan").querySelector("fieldset"); if (fs) fs.disabled = b;
  $("aGo").disabled = b || !wiz.profile; $("wstat").textContent = b ? "HR is updating the plan" : wiz.profile ? "Edit anything, or keep talking to HR" : "Draft appears as you talk to HR";
  $("wnote").textContent = wiz.profile ? "Happy with it? Hire the agent. You can also keep iterating." : "";
}
function collectPlan() {
  const p = wiz.profile; if (!p || !$("pRole")) return p;
  const skills = [...document.querySelectorAll("#pSkills .skill")].filter((d) => d.querySelector(".inc").checked).map((d) => ({ name: d.querySelector(".sn").value.trim(), description: d.querySelector(".sd").value.trim(), instructions: d.querySelector("textarea").value }));
  return { ...p, role: $("pRole").value, summary: $("pSum").value, systemPrompt: $("pPrompt").value, resources: $("pRes").value, tools: { browser: $("pBrowser").checked }, skills, memorySeed: $("pMem").value };
}
function skillEl(k) {
  const d = document.createElement("div"); d.className = "skill"; d.dataset.key = k.name + "\u0000" + k.description + "\u0000" + k.instructions;
  d.innerHTML = `<div class="top"><input type="checkbox" class="inc" checked title="Include this skill"><input type="text" class="sn" value="${esc(k.name)}" aria-label="Skill name"></div>
    <input type="text" class="sd" value="${esc(k.description)}" placeholder="When should the agent use this skill?" aria-label="Skill description"><details><summary>Instructions</summary><textarea class="field" rows="6">${esc(k.instructions)}</textarea></details>`;
  return d;
}
function renderPlan(p, prev) {
  const box = $("plan"), keep = box.scrollTop;
  if (!p) { box.innerHTML = '<div class="plan-empty">The agent\'s role, instructions, tools and skills will take shape here as you talk with HR. You can edit anything directly, and HR will see your edits.</div>'; return; }
  box.innerHTML = `<fieldset>
    <div class="grid2"><div><label class="l">Role</label><input type="text" id="pRole"></div>
      <div><label class="l">Resources</label><select id="pRes"><option value="small">Small · 1 CPU, 2 GB</option><option value="standard">Standard · 2 CPUs, 4 GB</option><option value="large">Large · 4 CPUs, 8 GB</option></select></div></div>
    <label class="l">Summary</label><input type="text" id="pSum">
    <label class="l">Instructions (becomes the agent's CLAUDE.md)</label><textarea class="field" id="pPrompt" rows="9"></textarea>
    <label class="l">Tools</label>
    <div class="chk"><input type="checkbox" id="pBrowser"><span><b>Headless browser</b> (Playwright): browse and interact with websites</span></div>
    <div class="chk"><input type="checkbox" checked disabled><span><b>Shell, files, persistent memory</b>: always on</span></div>
    <label class="l">Skills</label><div id="pSkills"></div>
    <label class="l">Starting memory</label><textarea class="field" id="pMem" rows="4"></textarea></fieldset>`;
  $("pRole").value = p.role; $("pSum").value = p.summary; $("pPrompt").value = p.systemPrompt; $("pRes").value = p.resources; $("pBrowser").checked = p.tools.browser; $("pMem").value = p.memorySeed;
  const sk = $("pSkills"); if (!p.skills.length) sk.innerHTML = '<i class="mute">No skills yet. Ask HR to add some.</i>'; p.skills.forEach((k) => sk.append(skillEl(k)));
  if (prev) { 
    const mark = (id, a, b) => a !== b && ($(id).classList.add("chg"));
    mark("pRole", prev.role, p.role); mark("pSum", prev.summary, p.summary); mark("pPrompt", prev.systemPrompt, p.systemPrompt); mark("pMem", prev.memorySeed, p.memorySeed); mark("pRes", prev.resources, p.resources);
    if (prev.tools.browser !== p.tools.browser) $("pBrowser").parentElement.classList.add("chg");
    const old = new Set(prev.skills.map((k) => k.name + "\u0000" + k.description + "\u0000" + k.instructions));
    sk.querySelectorAll(".skill").forEach((d) => { if (!old.has(d.dataset.key)) d.classList.add("chg"); });
  }
  box.scrollTop = keep;
}
async function hrTurn() {
  const w = bub("hr wait", "HR is thinking"); setBusy(true);
  const current = collectPlan(); wiz.profile = current;
  try {
    const r = await api("/onboarding", "POST", { name: $("aName").value.trim(), model: $("aModel").value, history: wiz.history, profile: current });
    w.remove(); if (r.message) { wiz.history.push({ role: "hr", text: r.message }); bub("hr", r.message); }
    if (r.profile) { const prev = wiz.profile; wiz.profile = r.profile; renderPlan(r.profile, prev); }
  } catch (e) { w.remove(); toast(e.message); }
  setBusy(false); $("hrin").focus();
}
function startInterview() {
  if (!$("aName").reportValidity() || !$("aName").value.trim()) { $("aName").focus(); return; }
  wiz.started = true; $("wstart").style.display = "none"; hrTurn();
}
$("wstart").onclick = startInterview;
$("aName").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); if (!wiz.started) startInterview(); } };
$("wclose").onclick = () => agentDlg.close();
$("hrform").onsubmit = (e) => { e.preventDefault(); const t = $("hrin").value.trim(); if (!t || wiz.busy) return; $("hrin").value = ""; wiz.history.push({ role: "user", text: t }); bub("me", t); hrTurn(); };
$("hrin").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("hrform").requestSubmit(); } };
async function createAgent(profile) {
  const name = $("aName").value.trim(); if (!name || !$("aName").checkValidity()) { toast("Enter a valid agent name first"); $("aName").focus(); return; }
  const go = $("aGo"); go.disabled = $("w1skip").disabled = true; go.textContent = "Starting container…";
  try { const r = await fetch("/agents", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, model: $("aModel").value, profile }) });
    if (!r.ok) throw new Error((await r.json()).error); agentDlg.close(); await refresh(); open("dm:" + name); } catch (err) { toast(err.message); }
  go.disabled = !wiz.profile; $("w1skip").disabled = false; go.textContent = "Hire agent";
}
$("aGo").onclick = () => createAgent(collectPlan());
$("w1skip").onclick = () => createAgent(null);
$("roomForm").onsubmit = async (e) => {
  e.preventDefault();
  try { const r = await api("/rooms", "POST", { title: $("rTitle").value.trim(), members: [...document.querySelectorAll("#rMembers input:checked")].map((i) => i.value), mode: $("rMode").value });
    roomDlg.close(); await refresh(); open(r.id); } catch (err) { toast(err.message); }
};

let sTimer = 0;
function hl(snip) { return esc(snip).replace(/\[\[/g, "<mark>").replace(/\]\]/g, "</mark>"); }
async function runSearch() {
  const q = $("q").value.trim(); if (q.length < 2) return drawNav();
  const { results } = await api("/search?q=" + encodeURIComponent(q)); if ($("q").value.trim() !== q) return;
  const nav = $("nav"); nav.innerHTML = results.length ? "" : '<div class="hit">No messages match.</div>';
  results.forEach((r) => { const d = document.createElement("div"); d.className = "hit";
    d.innerHTML = `<div class="t">${r.kind === "room" ? ic("hash") : ""}<span>${esc(pairTitle(r.title))}</span></div><div class="hmeta">${esc(r.from)}, ${new Date(r.at).toLocaleDateString([], { month: "short", day: "numeric" })} ${hm(new Date(r.at))}</div><div class="s">${hl(r.snippet)}</div>`;
    d.onclick = () => open(r.conv, r.seq); nav.append(d); });
}
$("q").oninput = () => { clearTimeout(sTimer); sTimer = setTimeout(runSearch, 250); };
$("q").onkeydown = (e) => { if (e.key === "Escape") { $("q").value = ""; drawNav(); $("q").blur(); } };
document.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("q").focus(); $("q").select(); } });

const THEMES = [["aubergine", "Aubergine", "#3f0e40", "#1164a3", "#d9c3e0"], ["ocean", "Ocean", "#2f3e4e", "#4f8fcf", "#c9d6e4"], ["monument", "Monument", "#0d7e83", "#f79f3d", "#d4f0f1"],
  ["forest", "Forest", "#1b3a32", "#2bac76", "#cdeadf"], ["berry", "Berry", "#5a1a3b", "#e01e5a", "#f6cfe0"], ["indigo", "Indigo", "#2b2a63", "#7c5cff", "#d8d3ff"],
  ["graphite", "Graphite", "#19171d", "#1264a3", "#c9cacb"], ["hoth", "Hoth (light)", "#f8f8fa", "#1264a3", "#53535a"]];
const curTheme = () => document.documentElement.dataset.theme || "aubergine";
function setTheme(t) { if (t === "aubergine") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; try { localStorage.orcieTheme = t; } catch {} }
$("vaultBtn").onclick = () => showVault().catch((err) => toast(err.message));
$("vaultBtn").onclick = () => showVault().catch((err) => toast(err.message));
$("themeBtn").onclick = (e) => {
  e.stopPropagation(); if ($("foot").querySelector(".themes")) return closePops(); closePops();
  const p = document.createElement("div"); p.className = "themes"; p.dataset.pop = 1; p.onclick = (ev) => ev.stopPropagation();
  p.innerHTML = '<h4>Sidebar theme</h4><div class="grid"></div><div class="nm"></div>';
  THEMES.forEach(([id, name, side, on, fg]) => { const b = document.createElement("button"); b.className = "sw" + (id === curTheme() ? " on" : ""); b.title = name; b.setAttribute("aria-label", name);
    b.style.cssText = `--sw-side:${side};--sw-on:${on};--sw-fg:${fg}`; b.onmouseenter = () => (p.querySelector(".nm").textContent = name);
    b.onclick = () => { setTheme(id); p.querySelectorAll(".sw").forEach((x) => x.classList.toggle("on", x === b)); }; p.querySelector(".grid").append(b); });
  $("foot").append(p);
};

let loadingOlder = false;
async function loadOlder() {
  if (loadingOlder || !conv?.hasMore || !conv.messages.length) return; loadingOlder = true; const id = cur;
  try {
    const r = await api(`/conversations/${encodeURIComponent(id)}?top=1&limit=${PAGE}&before=${conv.messages[0].seq}`);
    if (cur !== id || !r.messages.length) return;
    const oldH = sc.scrollHeight, oldT = sc.scrollTop; conv.messages = r.messages.concat(conv.messages); conv.hasMore = r.hasMore;
    renderAll(null, true); restoreViews(); drawLive(); sc.scrollTop = oldT + (sc.scrollHeight - oldH);
  } catch (err) { toast(err.message); } finally { loadingOlder = false; }
}
sc.onscroll = () => { $("jump").style.display = nearBottom() ? "none" : "block"; if (sc.scrollTop < 120) loadOlder(); };
$("jump").onclick = () => { sc.scrollTop = sc.scrollHeight; $("jump").style.display = "none"; };
document.addEventListener("visibilitychange", markRead);
window.addEventListener("focus", markRead);

const syncTyping = () => api("/activity").then((r) => { typing = {}; for (const t of r.typing || []) (typing[t.conv] ??= {})[t.agent] = true; drawNav(); drawLive(); drawHeader(); }).catch(() => {}); 
const STALE_MS = 35000, DEAD_MS = 60000; 
const setStale = (v) => { if (stale === v) return; stale = v; drawNav(); };
function connect() {
  try { es?.close(); } catch {}
  es = new EventSource("/api/events"); lastEv = Date.now();
  es.onopen = () => { lastEv = Date.now(); setStale(false); syncTyping(); catchUp(); };
  es.onerror = () => { setStale(true); }; 
  es.onmessage = onEvent;
}
async function catchUp() { 
  const now = Date.now(); if (now - lastCatch < 1500) return; lastCatch = now;
  refresh().catch(() => {});
  if (!cur || !conv) return; const id = cur;
  try {
    const r = await api(`/conversations/${encodeURIComponent(id)}?top=1&limit=${PAGE}`); if (cur !== id) return;
    const last = conv.messages.at(-1)?.seq ?? 0, fresh = r.messages.filter((m) => m.seq > last);
    if (fresh.length && r.messages[0].seq > last + 1 && conv.messages.length) return void open(id, undefined, "replace"); 
    fresh.forEach((m) => addMsg(m, id));
    for (const m of r.messages) if (m.replyCount != null) setCount(m.seq, m.replyCount); 
  } catch {}
  if (thread) loadThread();
}
function onEvent(ev) {
  lastEv = Date.now(); setStale(false);
  const e = JSON.parse(ev.data);
  if (e.type === "ping") return;
  if (e.type === "state") refresh();
  if (e.type === "message") { if (e.msg?.parentId != null) threadEvent(e); else addMsg(e.msg, e.conv); refresh(); }
  if (e.type === "browser") browserEvent(e);
  if (e.type === "browser-session") sessionEvent(e);
  if (e.type === "typing") { (typing[e.conv] ??= {})[e.agent] = e.on; if (e.on) (live[e.conv] ??= {})[e.agent] = []; drawNav(); if (e.conv === cur) { drawLive(); drawHeader(); } }
  if (e.type === "activity") {
    const items = ((live[e.conv] ??= {})[e.agent] ??= []);
    if (e.item) items.push(e.item); else { const it = items.find((x) => x.id === e.update.id); if (it) Object.assign(it, e.update); }
    if (e.conv === cur) drawLive();
  }
}
const poll = setInterval(() => { refresh().catch(() => {}); }, 30000); 
connect();
setInterval(() => { const quiet = Date.now() - lastEv; if (quiet > DEAD_MS) { connect(); return; } if (quiet > STALE_MS) setStale(true); }, 5000); 
const wake = () => { if (document.visibilityState === "hidden") return; if (Date.now() - lastEv > STALE_MS || es?.readyState === 2) connect(); else catchUp(); };
document.addEventListener("visibilitychange", wake); addEventListener("focus", wake); addEventListener("online", () => { connect(); });
refresh().then(() => {
  if (firstVisit) { state.conversations.forEach((c) => (readAt[c.id] = c.last?.seq ?? 0)); persist(); drawNav(); }
  const wanted = idFromPath(location.pathname), msg = Number(new URLSearchParams(location.search).get("msg")) || undefined; 
  if (wanted && state.conversations.some((c) => c.id === wanted)) return void open(wanted, msg, "replace");
  const d = defaultConv(); if (wanted) toast(`${location.pathname} does not exist (any more). Showing ${d ? pairTitle(d.title) : "the start"} instead.`);
  if (d) open(d.id, undefined, "replace");
}).catch(() => {}); 
addEventListener("popstate", () => { 
  const id = idFromPath(location.pathname), msg = Number(new URLSearchParams(location.search).get("msg")) || undefined;
  if (!id && matchMedia("(max-width:700px)").matches) return void document.body.classList.remove("inchat"); 
  if (id && state.conversations.some((c) => c.id === id)) return void open(id, msg, "pop");
  const d = defaultConv(); if (id) toast("That conversation no longer exists."); if (d) open(d.id, undefined, "replace");
});

const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === "class") n.className = v; else if (k in n) n[k] = v; else n.setAttribute(k, v); } n.append(...kids.filter((x) => x != null)); return n; }; 
const GOOGLE_AVATAR = "https://lh3.googleusercontent.com/";
const when = (iso) => iso ? new Date(iso).toLocaleString() : "never";
function avatarEl(u) { const n = el("span", { class: "av md", textContent: (u.name || u.email || "?")[0].toUpperCase() }); n.style.setProperty("--h", hue(u.name || u.email || "?"));
  if (typeof u.picture === "string" && u.picture.startsWith(GOOGLE_AVATAR) && !u.picture.includes('"')) { const i = el("img", { alt: "", referrerPolicy: "no-referrer" }); i.src = u.picture; i.onload = () => { n.textContent = ""; n.append(i); }; } return n; }
let accessTab = "people";
const deviceName = (ua) => { ua = String(ua || ""); const br = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : ""; const os = /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : ""; return br || os ? [br, os].filter(Boolean).join(" on ") : ua.slice(0, 40) || "Unknown device"; };
async function showAccess() { accessTab = "people"; for (const b of document.querySelectorAll("#accessTabs button")) b.classList.toggle("on", b.dataset.tab === "people"); accessDlg.showModal(); await drawPeople(); }
async function drawPeople() {
  const box = $("accessBody"); box.textContent = "Loading…";
  const { users } = await api("/access/users"); box.textContent = "";
  if (!users.length) return void box.append(el("p", { class: "sub", textContent: "Nobody has signed in yet." }));
  const order = { pending: 0, approved: 1, disabled: 2 };
  for (const u of [...users].sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3))) {
    const row = el("div", { class: "prow" }, avatarEl(u), el("div", { class: "t" }, el("b", { textContent: u.name || u.email }), " ", el("span", { class: "st plain", textContent: u.email }), el("div", { class: "st plain", textContent: `${u.role === "owner" ? "Owner" : "Member"} · last sign-in ${when(u.lastLogin)}` })),
      el("span", { class: "st badge-" + u.status, textContent: u.status }));
    if (u.role !== "owner") row.append(el("button", { type: "button", class: "btn sm", textContent: u.status === "pending" ? "Review" : "Edit", onclick: () => drawPerson(u) }));
    box.append(row);
  }
}
function checks(title, items, chosen, fmt = (x) => x) { const wrap = el("div", { class: "vagents" }); for (const it of items) { const c = el("input", { type: "checkbox", value: it, checked: chosen.includes(it) }); wrap.append(el("label", { class: "vag" }, c, fmt(it))); } return [el("label", { class: "l", textContent: title }), wrap, wrap]; }
async function drawPerson(u) {
  const box = $("accessBody"); box.textContent = "";
  const agentNames = state.agents.map((a) => a.name), rooms = state.conversations.filter((c) => c.kind === "room");
  const [al, aw] = checks("Agents they can talk to", agentNames, u.agents || []); const [rl, rw] = checks("Rooms they can see", rooms.map((r) => r.id), u.rooms || [], (id) => rooms.find((r) => r.id === id)?.title ?? id);
  const ro = el("input", { type: "checkbox", checked: !!u.readOnly }), snd = u.canSend === undefined ? null : el("input", { type: "checkbox", checked: !!u.canSend }), dis = el("input", { type: "checkbox", checked: u.status === "disabled" });
  const save = el("button", { type: "button", class: "btn p", textContent: u.status === "pending" ? "Approve" : "Save", onclick: async () => {
    save.disabled = true; try { await api(`/access/users/${encodeURIComponent(u.id)}`, "POST", { status: dis.checked ? "disabled" : "approved", readOnly: ro.checked, ...(snd ? { canSend: snd.checked } : {}), agents: [...aw.querySelectorAll("input:checked")].map((c) => c.value), rooms: [...rw.querySelectorAll("input:checked")].map((c) => c.value) }); toast("Saved."); await drawPeople(); } catch (err) { toast(err.message); save.disabled = false; } } });
  const sess = el("div", { class: "vlog" });
  box.append(el("div", { class: "prow" }, avatarEl(u), el("div", { class: "t" }, el("b", { textContent: u.name || u.email }), " ", el("span", { class: "st plain", textContent: u.email }))),
    al, aw, rl, rw, el("label", { class: "chk14" }, ro, "Read only (can look, cannot send or stop)"), ...(snd ? [el("label", { class: "chk14" }, snd, "Can send messages (off by default; also needs a room or agent grant)")] : []), el("label", { class: "chk14" }, dis, "Disabled (signs them out and blocks sign-in)"),
    el("div", { class: "acts between" }, el("button", { type: "button", class: "btn", textContent: "Back", onclick: () => drawPeople() }), save), el("h4", { class: "h4b", textContent: "Devices signed in" }), sess);
  try { const { sessions } = await api(`/access/users/${encodeURIComponent(u.id)}/sessions`); sess.textContent = sessions.length ? "" : "No active sessions.";
    for (const s of sessions) sess.append(el("div", { class: "prow" }, el("div", { class: "t", textContent: deviceName(s.label) }, el("div", { class: "st plain", textContent: `${s.ip || ""} · since ${when(s.createdAt)} · last seen ${when(s.lastSeen)}` })),
      s.current ? el("span", { class: "st plain", textContent: "This device" }) : el("button", { type: "button", class: "btn sm danger", textContent: "Sign out", onclick: async () => { try { await api(`/access/users/${encodeURIComponent(u.id)}/sessions/${encodeURIComponent(s.sid)}/revoke`, "POST", {}); await drawPerson(u); } catch (err) { toast(err.message); } } })));
    if (sessions.length) sess.append(el("button", { type: "button", class: "btn sm danger", textContent: "Sign out everywhere", onclick: async () => { if (!confirm(`Sign ${u.name || u.email} out of every device?`)) return; try { await api(`/access/users/${encodeURIComponent(u.id)}/revoke-all`, "POST", {}); await drawPerson(u); } catch (err) { toast(err.message); } } }));
  } catch (err) { sess.textContent = err.message; }
}
async function drawAudit() { const box = $("accessBody"); box.textContent = "Loading…"; const { rows } = await api("/access/audit?limit=100"); box.textContent = rows.length ? "" : "Nothing recorded yet.";
  const log = el("div", { class: "vlog tall" }); for (const r of rows) log.append(el("div", { textContent: `${when(r.ts)}  ${r.actor}  ${r.action}${r.target ? " " + r.target : ""}${r.ip ? " (" + r.ip + ")" : ""}` })); box.append(log); }
$("accessTabs").addEventListener("click", (e) => { const b = e.target.closest("button[data-tab]"); if (!b) return; accessTab = b.dataset.tab; for (const x of document.querySelectorAll("#accessTabs button")) x.classList.toggle("on", x === b); (accessTab === "audit" ? drawAudit() : drawPeople()).catch((err) => toast(err.message)); });
$("accessBtn").onclick = () => showAccess().catch((err) => toast(err.message));

$("back").addEventListener("click", () => { document.body.classList.remove("inchat"); if (location.pathname !== "/") history.pushState({ list: true }, "", "/"); }); 
document.addEventListener("click", (e) => { const b = e.target.closest("[data-close]"); if (b) $(b.dataset.close).close(); });
if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
