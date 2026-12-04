    "--add-host", "host.docker.internal:host-gateway", "--label", `orcie.stack=${PREFIX}`,
    ...(!canHire && !noGit(name) && existsSync(`${GIT_DIR}/token`) ? ["-v", `${GIT_DIR}:/gitcreds:ro`] : []),
    "-e", `AGENT_NAME=${name}`, "-e", `ORCIE_AGENT_TOKEN=${agentToken(SECRET, name)}`, "-e", `ORCIE_SERVER=http://host.docker.internal:${AGENT_PORT}`, "-e", `ORCIE_MODEL=${model}`,
    ...(profile ? ["-e", `ORCIE_PROFILE=${Buffer.from(JSON.stringify(profile)).toString("base64")}`] : []), IMAGE],
    { encoding: "utf8", env: { ...process.env, ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}) } }); 
  return container;
}
function recreateAgent(name: string) { 
  const a = agents[name]; if (!a) throw new Error(`no agent ${name}`);
  try { docker("rm", "-f", a.container); } catch {  }
  a.container = runContainer(name, a.model, a.profile, a.res, a.canHire); a.port = hostPort(a.container);
  return a;
}
const MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5-1"];
async function cancelAgent(name: string) {
  const a = agents[name]; if (!a) throw new Error(`no agent ${name}`);
  epochs.set(name, epochOf(name) + 1);
  const active = [...(inflight.get(name) ?? [])];
  for (const k of [...dirty]) if (k.endsWith(`|${name}`)) dirty.delete(k);
  for (const c of Object.values(convs)) if (participants(c).includes(name) && c.messages.length) { c.cursor[name] = c.messages.at(-1)!.seq; db.setCursor(c.id, name, c.cursor[name]); }
  if (a.kind === "external") for (const id of [...(pending.get(name) ?? [])]) clearPending(name, id);
  else if (a.kind === "tmux") tmuxBridge.interrupt(a.container);
  else { try { await harness(a, "/cancel", { method: "POST" }); } catch {  } }
  for (const id of active) { const c = convs[id]; if (c) { post(c, "system", `${name} was stopped by the user.`); emit({ type: "typing", conv: id, agent: name, on: false }); } }
  emit({ type: "state" }); return { stopped: name, conversations: active };
}
async function waitHealthy(a: Agent) { for (let i = 0; i < 40; i++) { try { if ((await harness(a, "/healthz")).ok) return; } catch {  } await new Promise((r) => setTimeout(r, 1000)); } }
async function restartAgent(name: string) { 
  const a = agents[name]; if (!a || a.kind === "external" || a.kind === "tmux") throw new Error("only container agents can be restarted");
  await cancelAgent(name); docker("restart", a.container); a.port = hostPort(a.container);
  await waitHealthy(a); emit({ type: "state" }); return { restarted: name };
}
function setModel(name: string, model: unknown) { 
  const a = agents[name]; if (!a || a.kind === "external" || a.kind === "tmux") throw new Error("only container agents have a model setting");
  if (!validModel(model)) throw new Error("invalid model name");
  a.model = model; db.putAgent(a); emit({ type: "state" }); return { name, model };
}
const ARCHIVE_DIR = process.env.ORCIE_ARCHIVE_DIR ?? `${ORCIE_DIR}/archives`;
const tarArgs = (a: Agent) => ["run", "--rm", "--user", "root", "--entrypoint", "tar", "-v", `${volumeOf(a.name, effectiveRes(a))}:/data:ro`, IMAGE, "czf", "-", "-C", "/data", "--exclude=./home/.cache", "--exclude=./home/.config/chromium/*/Cache", "--exclude=./home/.config/chromium/*/Code Cache", "."];
function archiveWorkspace(a: Agent): Promise<{ file: string; bytes: number }> {
  mkdirSync(ARCHIVE_DIR, { recursive: true, mode: 0o700 });
  const file = `${ARCHIVE_DIR}/${a.name}-${new Date().toISOString().replace(/[:.]/g, "-")}.tar.gz`, out = createWriteStream(file, { mode: 0o600 });
  return new Promise((resolve, reject) => {
    const p = spawn("docker", tarArgs(a), { stdio: ["ignore", "pipe", "pipe"] }); let err = ""; p.stderr.on("data", (d) => (err += d)); p.stdout.pipe(out);
    p.on("close", (code) => { out.end(() => { const bytes = statSync(file).size; if (code === 0 && bytes > 0) resolve({ file, bytes }); else { try { rmSync(file); } catch {  } reject(new Error(`could not archive the workspace (${err.trim().slice(-200) || `tar exit ${code}`}); nothing was deleted`)); } }); });
  });
}
async function removeAgent(name: string, opts: { archive?: boolean } = {}) {
  const a = agents[name]; if (!a) throw new Error(`no agent ${name}`);
  const container = a.kind !== "external" && a.kind !== "tmux";
  if (a.canHire) { db.setSetting("hirers", JSON.stringify(hirerNames().filter((n) => n !== name))); if (name === HR_NAME) db.setSetting("hr-declined", new Date().toISOString()); } 
  let workspaceArchive: { file: string; bytes: number } | null = null;
  if (container && opts.archive) workspaceArchive = await archiveWorkspace(a);
  epochs.set(name, epochOf(name) + 1);
  if (container) {
    try { docker("rm", "-f", a.container); } catch {  }
    if (a.res?.diskGb != null) { try { disk.destroy(name); } catch (e) { console.error(`disk cleanup for ${name}: ${e}`); } }
    try { docker("volume", "rm", "-f", `${PREFIX}-${name}-data`); } catch {  }
  }
  for (const c of Object.values(convs)) if (c.kind === "room" && c.members.includes(name)) { c.members = c.members.filter((n) => n !== name); db.delMember(c.id, name); post(c, "system", `${name} was removed from the team.`); }
  for (const k of [...dirty]) if (k.endsWith(`|${name}`)) dirty.delete(k);
  if (a.kind === "tmux") removeHostTools(name);
  pending.delete(name); db.delAgent(name); db.delCtl(name); db.delTasks(name); db.delRequests(name); db.delMemstate(name); db.delReminders(name); delete agents[name]; diskUse.delete(name); diskLevel.delete(name);
  let archived: string | null = null;
  const nd = `${NOTES_DIR}/${name}`;
  if (existsSync(nd)) { archived = `${NOTES_DIR}/_retired/${name}-${Date.now()}`; mkdirSync(`${NOTES_DIR}/_retired`, { recursive: true, mode: 0o700 }); renameSync(nd, archived); }
  journal.rebuild(Object.values(convs)); emit({ type: "state" });
  return { deleted: name, volumeRemoved: container, notesArchivedTo: archived, workspaceArchive: workspaceArchive?.file ?? null, workspaceArchiveBytes: workspaceArchive?.bytes ?? null };
}
const diskUse = new Map<string, { used: number; size: number; at: number }>(), diskLevel = new Map<string, number>();
let factsCache: { at: number; v: ReturnType<typeof disk.hostFacts> } | null = null;
const facts = () => (factsCache && Date.now() - factsCache.at < 300_000 ? factsCache.v : (factsCache = { at: Date.now(), v: disk.hostFacts() }).v);
const boundsNow = () => { const f = facts(); return limits(f.cpus, f.memMb, f.diskGb); };
async function readDisk(a: Agent, res: Res) { 
  if (res.diskGb !== null) { const [, size, used] = (await dockerAsync("exec", a.container, "df", "-B1", "--output=source,size,used", "/data")).split("\n").pop()!.trim().split(/\s+/); return { used: Number(used), size: Number(size) }; }
  return { used: Number((await dockerAsync("exec", a.container, "du", "-sb", "/data")).split(/\s/)[0]), size: 0 };
}
async function resourceInfo(name: string) {
  const a = agents[name]; if (!a || a.kind === "external" || a.kind === "tmux") throw new Error("only container agents have resource limits");
  const res = effectiveRes(a); let usage: any = { running: false };
  try {
    const st = JSON.parse(await dockerAsync("stats", "--no-stream", "--format", "{{json .}}", a.container));
    usage = { running: true, cpuPct: parseFloat(st.CPUPerc), memory: st.MemUsage, memoryPct: parseFloat(st.MemPerc) };
    const [used] = st.MemUsage.split("/").map((x: string) => x.trim()); usage.memoryUsedMb = parseSize(used.replace("iB", ""), "mb", "m");
    const d = await readDisk(a, res); usage.diskUsedBytes = d.used; usage.diskSizeBytes = d.size; if (res.diskGb !== null) diskUse.set(name, { ...d, at: Date.now() });
  } catch {  }
  let backup = false; if (res.diskGb !== null) { try { await dockerAsync("volume", "inspect", `${PREFIX}-${name}-data`); backup = true; } catch {  } }
  return { name, model: a.model, models: MODELS, res, bounds: boundsNow(), vm: { cpus: facts().cpus, memMb: facts().memMb, diskGb: facts().diskGb }, presets: RES_PRESETS, preset: a.profile?.resources ?? "standard", usage, browser: a.profile?.tools.browser !== false, busy: (inflight.get(name)?.size ?? 0) > 0, legacyDisk: res.diskGb === null, backupVolume: backup ? `${PREFIX}-${name}-data` : null };
}
class Conflict extends Error { info: unknown; constructor(msg: string, info: unknown) { super(msg); this.info = info; } }
async function applyResources(name: string, b: any) {
  const a = agents[name]; if (!a || a.kind === "external" || a.kind === "tmux") throw new Error("only container agents have resource limits");
  const cur = effectiveRes(a), { res: next, warnings } = validateRes(b, cur, boundsNow(), a.profile?.tools.browser !== false);
  if (b.model !== undefined && !validModel(b.model)) throw new Error("invalid model name");
  let used: number | null = null; try { used = (await readDisk(a, cur)).used; } catch {  }
  const p = resPlan(cur, next, used); if (p.error) throw new Error(p.error);
  if (next.diskGb !== null && cur.diskGb === null) { const need = ((used ?? 0) * 1.1) / 2 ** 30; if (disk.vmFreeGb() < need) throw new Error(`not enough free space in the Docker VM to move the workspace (needs about ${need.toFixed(1)} GB)`); }
  const busy = (inflight.get(name)?.size ?? 0) > 0;
  if (p.restart.length) {
    if (!b.confirmRestart) throw new Conflict("this change restarts the agent", { needsRestart: p.restart, busy, warnings });
    if (busy && !b.force) throw new Conflict("the agent is working right now; wait for it to finish or stop it first", { busy: true, needsRestart: p.restart });
  }
  const changed: string[] = [];
  if (b.model !== undefined && b.model !== a.model) { setModel(name, b.model); changed.push(`model ${a.model}`); }
  if (p.restart.length) { 
    await cancelAgent(name); docker("stop", a.container);
    try {
      if (cur.diskGb === null) disk.migrate(name, `${PREFIX}-${name}-data`, next.diskGb!, IMAGE); else if (next.diskGb !== cur.diskGb) disk.shrink(name, next.diskGb!);
    } catch (e) { try { docker("start", a.container); } catch {  } throw new Error(`disk change failed, nothing was changed: ${String((e as Error).message ?? e).split("\n")[0].slice(0, 200)}`); }
    a.res = next; recreateAgent(name); await waitHealthy(a);
  } else {
    if (next.cpus !== cur.cpus || next.memoryMb !== cur.memoryMb) docker("update", "--cpus", String(next.cpus), "--memory", `${next.memoryMb}m`, "--memory-swap", `${next.memoryMb}m`, a.container);
    if (next.diskGb !== cur.diskGb && next.diskGb !== null) disk.grow(name, next.diskGb);
    a.res = next;
  }
  if (next.cpus !== cur.cpus) changed.push(`${next.cpus} CPU`); if (next.memoryMb !== cur.memoryMb) changed.push(`${next.memoryMb / 1024} GB memory`); if (next.diskGb !== cur.diskGb) changed.push(`${next.diskGb} GB disk`);
  db.putAgent(a); diskLevel.delete(name); const dm = convs[`dm:${name}`]; if (dm && changed.length) post(dm, "system", `${name}'s resources changed: ${changed.join(", ")}${p.restart.length ? " (the agent was restarted on the same volume)" : ""}.`);
  emit({ type: "state" }); return { ...(await resourceInfo(name)), warnings, restarted: p.restart.length > 0 };
}
async function diskWatch() {
  for (const a of Object.values(agents)) {
    if (a.kind === "external" || a.kind === "tmux" || !a.res || a.res.diskGb === null) continue;
    try {
      const d = await readDisk(a, a.res); diskUse.set(a.name, { ...d, at: Date.now() });
      const lvl = usageLevel(d.used, d.size), prev = diskLevel.get(a.name) ?? 0, dm = convs[`dm:${a.name}`];
      if (lvl > prev && dm) post(dm, "system", lvl === 100 ? `${a.name}'s disk is full (${(d.size / 2 ** 30).toFixed(0)} GB): writes now fail. Free space or raise the limit in Manage > Resources and model.` : `${a.name}'s disk is ${Math.round((d.used / d.size) * 100)}% full of ${(d.size / 2 ** 30).toFixed(0)} GB.`);
      if (lvl !== prev && (lvl > prev || d.used / d.size < 0.75)) diskLevel.set(a.name, lvl);
    } catch {  }
  }
}
if (process.env.ORCIE_DISK_WATCH !== "0") setInterval(() => diskWatch().catch(() => {}), 60_000).unref();

async function editProfile(name: string, incoming: any) {
  const a = agents[name]; if (!a) throw new Error(`no agent ${name}`);
  const old = a.profile ?? cleanProfile({ role: "Assistant" });
  const next = cleanProfile({ ...old, ...incoming });
  const err = managerError(name, next.manager, (n) => agents[n]?.profile?.manager, (n) => !!agents[n]); if (err) throw new Error(err);
  a.profile = next; db.putAgent(a);
  if (a.kind !== "external" && a.kind !== "tmux") { try { const r = await hbrowser(a, "/profile", "POST", { profile: next }); if (!r.ok) throw new Error(String(r.status)); } catch (e) { throw new Error(`saved, but the agent could not apply it right now (${String((e as Error).message ?? e)}); restart the agent to re-apply`); } }
  emit({ type: "state" });
  if (next.resources !== old.resources && a.kind !== "external" && a.kind !== "tmux") { const pr = RES_PRESETS[next.resources]; await applyResources(name, { cpus: pr.cpus, memoryMb: pr.memoryMb, ...(effectiveRes(a).diskGb === null ? {} : { diskGb: pr.diskGb }) }); } 
  return { profile: next, needsRecreate: next.tools.browser !== old.tools.browser };
}
function createAgent(name: string, model: string, profile?: Profile, want?: any, opts: { canHire?: boolean } = {}) { 
  if (!validName(name)) throw new Error("name must be lowercase letters/digits/dashes");
  if (agents[name]) throw new Error(`agent ${name} exists`);
  if (profile) { const err = managerError(name, profile.manager, (n) => agents[n]?.profile?.manager, (n) => !!agents[n]); if (err) throw new Error(err); }
  const pr = RES_PRESETS[profile?.resources ?? "standard"]; let diskNote = "";
  let res: Res | undefined = validateRes(want?.diskGb === null ? { ...want, diskGb: undefined } : want, { cpus: pr.cpus, memoryMb: pr.memoryMb, diskGb: pr.diskGb }, boundsNow(), profile?.tools.browser !== false).res;
  if (want?.diskGb === null) res = { ...res, diskGb: null };
  try { if (res.diskGb !== null) disk.create(name, res.diskGb); } catch (e) { res = { ...res, diskGb: null }; diskNote = `could not create a size-limited disk (${String((e as Error).message ?? e).split("\n")[0].slice(0, 120)}); this agent's volume has no size limit`; }
  let container: string;
  try { container = runContainer(name, model, profile, res, opts.canHire); } catch (e) { if (res?.diskGb != null) { try { disk.destroy(name); } catch {  } } throw e; }
  agents[name] = { name, model, container, port: hostPort(container), created: new Date().toISOString(), ...(res ? { res } : {}), ...(profile ? { profile } : {}), ...(opts.canHire ? { canHire: true } : {}) };
  db.putAgent(agents[name]);
  const dm = ensureConv(`dm:${name}`, "dm", name, [name]);
  if (!existsSync(`${GIT_DIR}/token`)) post(dm, "system", `${name} has no GitHub access: the shared credential is missing. Run scripts/export-git-login.sh, then \`cli/orcie recreate ${name}\`.`);
  if (diskNote) post(dm, "system", `${name}: ${diskNote}.`);
  if (profile) post(dm, "system", `${name} was onboarded as ${profile.role}: ${profile.skills.length} skill${profile.skills.length === 1 ? "" : "s"}, ${profile.tools.browser ? "browser enabled" : "no browser"}, ${profile.resources} resources.`);
  emit({ type: "state" });
  return agents[name];
}

function ensureConv(id: string, kind: Conv["kind"], title: string, members: string[]) {
  if (!convs[id]) { convs[id] = { id, kind, title, members, messages: [], cursor: {} }; db.putConv(convs[id]); }
  return convs[id];
}
const journal = new Journal(); journal.rebuild(Object.values(convs)); 
const FILES_DIR = process.env.ORCIE_FILES_DIR ?? `${ORCIE_DIR}/files`;
const MAX_FILE = 25 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
function saveFile(name: unknown, b64: unknown, by: string): FileRef {
  const clean = String(name ?? "file").split(/[\\/]/).pop()!.replace(/[\\/\u0000-\u001f]/g, "_").replace(/^\.+/, "").slice(0, 120) || "file";
  const data = Buffer.from(String(b64 ?? ""), "base64"); if (!data.length) throw new Error("empty file");
  if (data.length > MAX_FILE) throw new Error(`file too large (max ${MAX_FILE / 1024 / 1024} MB)`);
  const id = randomBytes(12).toString("hex"); mkdirSync(FILES_DIR, { recursive: true, mode: 0o700 }); writeFileSync(`${FILES_DIR}/${id}`, data, { mode: 0o600 });
  db.addFile({ id, name: clean, size: data.length, type: IMAGE_TYPES[clean.split(".").pop()!.toLowerCase()] ?? "application/octet-stream", by });
  return { id, name: clean, size: data.length };
}
const fileRefs = (ids: unknown): FileRef[] => (Array.isArray(ids) ? ids : []).slice(0, 10).map((id) => db.getFile(String(id))).filter(Boolean).map((f: any) => ({ id: f.id, name: f.name, size: f.size }));
const agentCanRead = (who: string, id: string) => db.getFile(id)?.by === who || Object.values(convs).some((c) => participants(c).includes(who) && c.messages.some((m) => m.files?.some((f) => f.id === id)));
const NOTES_DIR = process.env.ORCIE_MEMORY_DIR ?? `${ORCIE_DIR}/memory`;
const notes = new Notes(NOTES_DIR);
let vaultCache: { service: string; secret: string }[] | null = null;
const vaultSecrets = () => (vaultCache ??= db.vaultAll().flatMap((r: any) => { try { return [{ service: r.service as string, secret: unseal(SECRET, r.secret) }]; } catch { return []; } }));
const vaultAgents = (r: any): string[] => { try { return JSON.parse(r.agents); } catch { return []; } };
const vaultView = (r: any) => ({ id: r.id, service: r.service, account: r.account, url: r.url, notes: r.notes, agents: vaultAgents(r), updated: r.updated, hasPassword: true });
function vaultSave(b: any, id?: number): { code: number; body: unknown } {
  const err = checkEntry(b, id === undefined); if (err) return { code: 400, body: { error: err } };
  const cur = id === undefined ? null : db.vaultGet(id); if (id !== undefined && !cur) return { code: 404, body: { error: "no such entry" } };
  const service = String(b.service).trim(), clash = db.vaultByService(service); if (clash && clash.id !== id) return { code: 409, body: { error: `there is already an entry for ${service}` } };
  const granted = (b.agents ?? (cur ? vaultAgents(cur) : [])).filter((n: string) => agents[n]);
  const e = { service, account: String(b.account ?? cur?.account ?? "").trim(), secret: b.password !== undefined ? seal(SECRET, String(b.password)) : cur.secret, url: String(b.url ?? cur?.url ?? "").trim().slice(0, 300), notes: String(b.notes ?? cur?.notes ?? "").slice(0, 1000), agents: granted };
  const nid = id === undefined ? db.vaultAdd(e) : (db.vaultSet(id, e), id); vaultCache = null; emit({ type: "vault" });
  return { code: id === undefined ? 201 : 200, body: vaultView(db.vaultGet(nid)) };
}
const taintCount = new Map<string, number>(); 
const takesPart = (c: Conv, agent: string) => (c.kind === "room" ? c.members.includes(agent) : c.id.slice(3).split("+").includes(agent));
const convTainted = (c: Conv, agent: string, cursor = c.cursor[agent] ?? 0) => {
  let last = 0; for (const m of c.messages) if (m.tainted && m.from !== agent) last = m.seq;
  return last > 0 && !c.messages.some((o) => o.from === "user" && o.seq > last && o.seq <= cursor);
};
const anyConvTainted = (agent: string) => Object.values(convs).some((c) => takesPart(c, agent) && convTainted(c, agent));
const agentTainted = (agent: string) => (taintCount.get(agent) ?? 0) > 0 || ((isExternal(agent) || isTmux(agent)) && anyConvTainted(agent));
const ownerSender = (): Sender => { const id = acct.ownerId(); return { id: id ?? 0, name: id ? acct.name(id) : "Owner", role: "owner" }; };
const threadRoot = (c: Conv, seq: number): number | null => { const p = c.messages.find((x) => x.seq === seq); return p ? (p.parentId ?? p.seq) : null; };
