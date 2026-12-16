// D131 slice 2: export of a set of agents into one bundle file (design `docs/design/d131-export-import.md` § What a bundle
// carries, rules 2-3). Reads only: one read transaction on its own read-only connection for every row, then each agent's
// /data folder and the DM files. Writes only the bundle (to `<out>.part`, renamed when done). Vault entries, browser
// sign-ins (slices 4 and 5), rooms, teams and the workspace (slice 6) are not in this slice.
import { createHash } from "node:crypto";
import { closeSync, constants, createReadStream, createWriteStream, existsSync, fstatSync, lstatSync, openSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { memberPathOk, pack, type PackMember } from "../domain/bundle-archive.js";
import { newHeader, writeBundle } from "../domain/bundle-format.js";

/** Tables carried for each exported agent, by the column that names it. Everything else stays behind (§ "Not carried"). */
export const AGENT_TABLES = ["agents", "agent_notes", "agent_autonomy", "agent_budget", "reminders", "promises", "tasks", "requests"] as const;
/** Tables carried for each agent's owner DM, by conversation id. */
export const DM_TABLES = ["conversations", "messages", "files"] as const;

export interface ExportCounts { agents: number; rows: Record<string, number>; files: number; dataFiles: number; dataBytes: number; skippedLinks: number; leftBehind: number }

/** One row as JSON: numbers, strings and nulls as they are; a blob as {"$b64": ...}. The workspace id is dropped. */
function rowJson(r: Record<string, unknown>): string {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) {
    if (k === "workspace_id") continue;
    o[k] = v instanceof Uint8Array ? { $b64: Buffer.from(v).toString("base64") } : typeof v === "bigint" ? Number(v) : v;
  }
  return JSON.stringify(o);
}

/** Every regular file and folder under `root`, relative, in a stable order. Links are skipped and counted, never followed. */
function walk(root: string, rel = ""): { members: Array<{ rel: string; dir: boolean; size: number; exec: boolean }>; skipped: number } {
  const out: Array<{ rel: string; dir: boolean; size: number; exec: boolean }> = [];
  let skipped = 0;
  for (const name of readdirSync(join(root, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) { skipped++; continue; }
    if (!memberPathOk(`x/${r}`)) { skipped++; continue; } // a name the archive can't carry (a control character): counted, left out
    if (st.isDirectory()) { out.push({ rel: r, dir: true, size: 0, exec: false }); const w = walk(root, r); out.push(...w.members); skipped += w.skipped; }
    else out.push({ rel: r, dir: false, size: st.size, exec: (st.mode & 0o100) !== 0 });
  }
  return { members: out, skipped };
}

/** A file read as exactly `size` bytes (its size when listed); one that shrinks meanwhile fails the export (pack checks). */
async function* fileBytes(path: string): AsyncGenerator<Buffer> {
  for await (const c of createReadStream(path, { flags: "r" })) yield c as Buffer;
}

/** The agent changed its /data while it was copied (a file became a link, or its size changed): the export stops. */
export class ExportRace extends Error {
  constructor(why: string) { super(`agent data changed during export: ${why}`); this.name = "ExportRace"; }
}
/** macOS 11+: open(2) fails with ELOOP when any component of the path is a symbolic link (sys/fcntl.h). */
const O_NOFOLLOW_ANY = 0x20000000;

/**
 * QA on c73d7283: opens `rel` under `root` (an agent's /data, which the running agent can change) so that no link anywhere in
 * `rel` is followed, whatever the agent swaps between the listing and the read. Linux: one component at a time, each opened
 * relative to the folder already open (/proc/self/fd/N names exactly that folder) with O_NOFOLLOW. macOS: O_NOFOLLOW_ANY on
 * the real path. Elsewhere there is no safe open, and the export refuses.
 */
export function openUnder(root: string, rel: string): number {
  const parts = rel.split("/");
  const { O_RDONLY, O_NOFOLLOW, O_DIRECTORY } = constants;
  try {
    if (process.platform === "linux") {
      let dir = openSync(realpathSync(root), O_RDONLY | O_DIRECTORY);
      try {
        for (const p of parts.slice(0, -1)) { const next = openSync(`/proc/self/fd/${dir}/${p}`, O_RDONLY | O_DIRECTORY | O_NOFOLLOW); closeSync(dir); dir = next; }
        return openSync(`/proc/self/fd/${dir}/${parts[parts.length - 1]!}`, O_RDONLY | O_NOFOLLOW);
      } finally { closeSync(dir); }
    }
    // O_NOFOLLOW_ANY alone: macOS refuses it together with O_NOFOLLOW (EINVAL, commander's Mac run on 4a0d357a); it covers the last
    // component too.
    if (process.platform === "darwin") return openSync(join(realpathSync(root), rel), O_RDONLY | O_NOFOLLOW_ANY);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "ELOOP" || code === "ENOTDIR" || code === "ENOENT" || code === "EMLINK") throw new ExportRace(`${code} on a listed file`);
    throw e;
  }
  throw new ExportRace("no link-safe open on this platform");
}

/** A file of an agent's /data: opened link-safe, still a regular file of the listed size, read from that descriptor only. */
async function* dataBytes(root: string, rel: string, size: number): AsyncGenerator<Buffer> {
  const fd = openUnder(root, rel);
  let st;
  try { st = fstatSync(fd); } catch (e) { closeSync(fd); throw e; }
  if (!st.isFile() || st.size !== size) { closeSync(fd); throw new ExportRace("a listed file is no longer that file"); }
  for await (const c of createReadStream("", { fd, autoClose: true })) yield c as Buffer;
}

export interface ExportInput {
  dataDir: string;
  workspaceId: string;
  agentIds: readonly string[];
  passphrase: string;
  /** The finished file's path; written as `<out>.part` first. */
  out: string;
  createdAt: string;
  /** Progress (bytes of plaintext read so far, of the estimate). */
  onProgress?: (done: number, total: number) => void;
}

export async function exportAgents(i: ExportInput): Promise<{ bytes: number; sha256: string; counts: ExportCounts }> {
  const db = new DatabaseSync(join(i.dataDir, "orcie.db"), { readOnly: true });
  const rows: Record<string, string[]> = {};
  const counts: ExportCounts = { agents: 0, rows: {}, files: 0, dataFiles: 0, dataBytes: 0, skippedLinks: 0, leftBehind: 0 };
  let dmIds: string[] = [];
  let fileIds: string[] = [];
  try {
    db.exec("BEGIN"); // one snapshot for every row (WAL: writers carry on meanwhile)
    const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");
    const ids = [...i.agentIds];
    const has = (t: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) !== undefined;
    for (const t of AGENT_TABLES) {
      if (!has(t)) continue;
      const col = t === "agents" ? "id" : "agent_id";
      const got = db.prepare(`SELECT * FROM ${t} WHERE workspace_id = ? AND ${col} IN (${marks(ids.length)})`).all(i.workspaceId, ...ids) as Array<Record<string, unknown>>;
      // QA on c2278c3d: a reminder or request booked in a room (or a co-owner's DM) stays behind with that conversation, which
      // this scope doesn't carry; only the agent's own DM's rows (and reminders with no conversation) travel. Counted.
      const kept = t === "reminders" || t === "requests" ? got.filter((r) => r["conversation_id"] == null || dmIds.includes(String(r["conversation_id"]))) : got;
      counts.leftBehind += got.length - kept.length;
      rows[t] = kept.map(rowJson);
      if (t === "agents") { counts.agents = got.length; dmIds = got.map((r) => String(r["dm_id"])); }
    }
    if (counts.agents !== ids.length) throw new Error("an agent to export does not exist");
    for (const t of DM_TABLES) {
      const col = t === "conversations" ? "id" : "conversation_id";
      const got = dmIds.length ? db.prepare(`SELECT * FROM ${t} WHERE workspace_id = ? AND ${col} IN (${marks(dmIds.length)})`).all(i.workspaceId, ...dmIds) as Array<Record<string, unknown>> : [];
      rows[t] = got.map(rowJson);
      if (t === "files") fileIds = got.map((r) => String(r["id"]));
    }
    db.exec("COMMIT");
  } finally { db.close(); }
  for (const [t, r] of Object.entries(rows)) counts.rows[t] = r.length;

  const members: PackMember[] = [];
  for (const [t, r] of Object.entries(rows)) members.push({ path: `rows/${t}.jsonl`, type: "file", data: Buffer.from(r.map((l) => `${l}\n`).join(""), "utf8") });
  for (const f of fileIds) {
    const p = join(i.dataDir, "files", f);
    if (!existsSync(p) || !lstatSync(p).isFile()) continue; // a file row whose bytes are gone: the row travels, the import shows it missing
    members.push({ path: `files/${f}`, type: "file", size: lstatSync(p).size, data: fileBytes(p) });
    counts.files++;
  }
  for (const id of i.agentIds) {
    const root = join(i.dataDir, "agents", id);
    if (!existsSync(root) || !lstatSync(root).isDirectory()) continue;
    members.push({ path: `agents/${id}`, type: "dir" });
    const w = walk(root);
    counts.skippedLinks += w.skipped;
    for (const m of w.members) {
      if (m.dir) { members.push({ path: `agents/${id}/${m.rel}`, type: "dir" }); continue; }
      members.push({ path: `agents/${id}/${m.rel}`, type: "file", size: m.size, exec: m.exec, data: dataBytes(root, m.rel, m.size) });
      counts.dataFiles++; counts.dataBytes += m.size;
    }
  }
  members.push({ path: "rows/manifest-counts.json", type: "file", data: Buffer.from(JSON.stringify(counts), "utf8") });

  const total = members.reduce((n, m) => n + (Buffer.isBuffer(m.data) ? m.data.length : m.size ?? 0), 0);
  let done = 0;
  async function* counted(): AsyncGenerator<Buffer> { for await (const b of pack(members)) { done += b.length; i.onProgress?.(Math.min(done, total), total); yield b; } }
  const part = `${i.out}.part`;
  const w = createWriteStream(part, { flags: "wx", mode: 0o600 });
  let werr: unknown;
  w.on("error", (e) => { werr ??= e; }); // a write error ends the export below, never as an uncaught event
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    await writeBundle(i.passphrase, newHeader({ createdAt: i.createdAt, scope: "agents", includes: { browser: false, vault: false } }), counted(), async (b) => {
      if (werr) throw werr;
      hash.update(b); bytes += b.length;
      if (!w.write(b)) await new Promise<void>((r) => w.once("drain", () => r()));
    });
    await new Promise<void>((resolve, reject) => w.end((e?: Error | null) => (e ? reject(e) : resolve())));
    renameSync(part, i.out);
  } catch (e) { await new Promise<void>((r) => { if (w.closed) return r(); w.once("close", () => r()); w.destroy(); }); rmSync(part, { force: true }); throw e; }
  return { bytes, sha256: hash.digest("hex"), counts };
}
