// #642 slice 1 (docs/design/agent-skills-mcp.md §1, §2.1): the owner's Claude Code skills, read on the server only when the owner
// opens the picker or picks, and copied into a read-only snapshot Orcie alone writes:
//   <dataDir>/skills/<agentId>/<sha256>/.claude-plugin/plugin.json   (written by Orcie, named orcie-skills)
//   <dataDir>/skills/<agentId>/<sha256>/skills/<name>/...            (regular files of the picked skill folders only)
// Symlinks are never followed; devices, FIFOs and sockets are dropped. Nothing of a plugin outside its skills/<name>/ folder is
// read, so hooks/, .mcp.json, agents/, commands/, settings.json, LSP and output-style entries never reach an agent. A skill over a
// limit is refused by name, never cut. No agent's /data/.claude is ever a source. Author: [automapal-orcie-be-4].
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants as fsc, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SkillRefusedCode } from "@orcie/contract";

export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SKILL_LIMITS = { filesPerSkill: 200, bytesPerSkill: 5 * 1024 * 1024, skillsPerAgent: 50, descriptionMax: 300 } as const;
export const SNAPSHOT_HASH = /^[0-9a-f]{64}$/;

export type SkillSource = { readonly kind: "user" } | { readonly kind: "plugin"; readonly plugin: string } | { readonly kind: "folder"; readonly folder: string };
export interface FoundSkill {
  readonly name: string;
  readonly source: SkillSource;
  /** The skill folder on the owner's box. Never sent to a member or an agent. */
  readonly dir: string;
  /** The frontmatter's description line, trimmed and cut to SKILL_LIMITS.descriptionMax. The owner's own text. */
  readonly description: string;
  readonly files: number;
  readonly bytes: number;
  /** Why it can't be picked (a bad name, a symlinked folder, over a limit); undefined when it can. */
  readonly refused?: string;
  /** The stable code for `refused` (SKILL_REFUSED_CODES in the contract). [automapal-orcie-be-3] */
  readonly refusedCode?: SkillRefusedCode;
}

export interface SkillSources {
  /** CLAUDE_CONFIG_DIR when the owner set it, else ~/.claude. */
  readonly configDir?: string;
  /** Folders the owner named; their <folder>/.claude/skills are read. */
  readonly folders?: readonly string[];
}

export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const d = env.CLAUDE_CONFIG_DIR;
  return d && isAbsolute(d) ? d : join(homedir(), ".claude");
}

const lstatOrUndefined = (p: string): Stats | undefined => { try { return lstatSync(p); } catch { return undefined; } };

interface Walk { readonly files: Array<{ rel: string; abs: string; size: number }>; readonly dropped: number; readonly over?: string; readonly overCode?: SkillRefusedCode }
/** The regular files under `dir`, never following a symlink; stops (with `over`) as soon as a limit is passed. */
function walk(dir: string): Walk {
  const files: Array<{ rel: string; abs: string; size: number }> = []; let dropped = 0; let bytes = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    for (const e of readdirSync(d).sort()) {
      const abs = join(d, e), st = lstatOrUndefined(abs);
      if (!st) { dropped++; continue; }
      if (st.isDirectory()) { stack.push(abs); continue; }
      if (!st.isFile()) { dropped++; continue; } // symlinks, devices, FIFOs, sockets
      files.push({ rel: relative(dir, abs).split(sep).join("/"), abs, size: st.size });
      bytes += st.size;
      if (files.length > SKILL_LIMITS.filesPerSkill) return { files, dropped, over: `more than ${SKILL_LIMITS.filesPerSkill} files`, overCode: "too_many_files" };
      if (bytes > SKILL_LIMITS.bytesPerSkill) return { files, dropped, over: `more than ${SKILL_LIMITS.bytesPerSkill / 1024 / 1024} MB`, overCode: "too_large" };
    }
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, dropped };
}

/** The `description:` line of SKILL.md's frontmatter, or "". Never more than the first 64 KB of the file is read. */
export function skillDescription(skillMd: string): string {
  const head = skillMd.slice(0, 65_536);
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
  if (!m) return "";
  const line = m[1]!.split(/\r?\n/).find((l) => /^description\s*:/.test(l));
  if (!line) return "";
  let v = line.replace(/^description\s*:\s*/, "").trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, SKILL_LIMITS.descriptionMax);
}

function readSkill(dir: string, name: string, source: SkillSource): FoundSkill | undefined {
  const st = lstatOrUndefined(dir);
  if (!st) return undefined;
  const base = { name, source, dir };
  if (st.isSymbolicLink()) return { ...base, description: "", files: 0, bytes: 0, refused: "the folder is a symlink (symlinks are never followed)", refusedCode: "symlink" };
  if (!st.isDirectory()) return undefined;
  const md = lstatOrUndefined(join(dir, "SKILL.md"));
  if (!md?.isFile()) return undefined; // not a skill
  const w = walk(dir);
  const bytes = w.files.reduce((n, f) => n + f.size, 0);
  let description = "";
  try { description = skillDescription(readRegular(join(dir, "SKILL.md"))?.toString("utf8") ?? ""); } catch { /* unreadable: no description */ }
  const refused = !SKILL_NAME.test(name) ? { refused: "the name is not lower-case letters, digits and dashes (at most 64)", refusedCode: "bad_name" as const }
    : w.over ? { refused: w.over, refusedCode: w.overCode! } : {};
  return { ...base, description, files: w.files.length, bytes, ...refused };
}

function skillsIn(skillsDir: string, source: SkillSource): FoundSkill[] {
  const st = lstatOrUndefined(skillsDir);
  if (!st?.isDirectory()) return [];
  let names: string[];
  try { names = readdirSync(skillsDir).sort(); } catch { return []; }
  return names.flatMap((n) => { try { const s = readSkill(join(skillsDir, n), n, source); return s ? [s] : []; } catch { return []; } });
}

/**
 * Installed and enabled plugins (installed_plugins.json, either shape, and settings.json `enabledPlugins`; a plugin is enabled
 * unless set false there). Only an install path inside <configDir>/plugins is read.
 */
function pluginRoots(configDir: string): Array<{ plugin: string; root: string }> {
  const pluginsDir = resolve(configDir, "plugins");
  let installed: Record<string, unknown> = {};
  try {
    const j = JSON.parse(readFileSync(join(pluginsDir, "installed_plugins.json"), "utf8")) as { plugins?: Record<string, unknown> } & Record<string, unknown>;
    installed = (j && typeof j.plugins === "object" && j.plugins) ? j.plugins as Record<string, unknown> : j;
  } catch { return []; }
  let enabled: Record<string, unknown> = {};
  try { enabled = (JSON.parse(readFileSync(join(configDir, "settings.json"), "utf8")) as { enabledPlugins?: Record<string, unknown> }).enabledPlugins ?? {}; } catch { /* none set */ }
  const out: Array<{ plugin: string; root: string }> = [];
  for (const [id, v] of Object.entries(installed)) {
    if (enabled[id] === false) continue;
    const entries = Array.isArray(v) ? v : [v];
    for (const e of entries) {
      const p = e && typeof e === "object" ? (e as { installPath?: unknown }).installPath : undefined;
      if (typeof p !== "string" || !isAbsolute(p)) continue;
      const root = resolve(p);
      if (root !== pluginsDir && !root.startsWith(pluginsDir + sep)) continue;
      out.push({ plugin: id.split("@")[0]!.slice(0, 64), root });
    }
  }
  return out;
}

/** Every skill found in the sources (§1), in a stable order: user, plugins, then the owner's folders. */
export function discoverSkills(src: SkillSources = {}): FoundSkill[] {
  const configDir = src.configDir ?? claudeConfigDir();
  const out = skillsIn(join(configDir, "skills"), { kind: "user" });
  for (const p of pluginRoots(configDir)) out.push(...skillsIn(join(p.root, "skills"), { kind: "plugin", plugin: p.plugin }));
  for (const f of src.folders ?? []) if (isAbsolute(f)) out.push(...skillsIn(join(f, ".claude", "skills"), { kind: "folder", folder: f }));
  return out;
}

/** One refused pick: `reason` is English for logs, `code` is what a screen shows (SKILL_REFUSED_CODES). */
export interface SkillRefusal { readonly name: string; readonly reason: string; readonly code: SkillRefusedCode }
export class SkillsRefused extends Error {
  constructor(readonly refused: ReadonlyArray<SkillRefusal>) {
    super(`skills refused: ${refused.map((r) => `${r.name} (${r.reason})`).join(", ")}`.slice(0, 500));
  }
}

export interface Snapshot { readonly hash: string; readonly dir: string; readonly files: number; readonly names: readonly string[] }

export const PLUGIN_JSON = JSON.stringify({ name: "orcie-skills", description: "Skills the owner picked for this agent (a read-only copy made by Orcie).", version: "1.0.0" }, null, 2) + "\n";

/**
 * Reads a file the walk saw as regular, without trusting that it still is: O_NOFOLLOW refuses a symlink swapped in at the last
 * path part, O_NONBLOCK keeps a swapped-in FIFO from hanging the open, and fstat on the open fd must say regular. At most max
 * bytes are read; undefined when the file is gone, no longer regular, or past max. [automapal-orcie-be]
 */
export function readRegular(abs: string, max: number = SKILL_LIMITS.bytesPerSkill): Buffer | undefined {
  let fd: number;
  try { fd = openSync(abs, fsc.O_RDONLY | fsc.O_NOFOLLOW | fsc.O_NONBLOCK); } catch { return undefined; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return undefined;
    const buf = Buffer.alloc(Math.min(max + 1, st.size + 1));
    let n = 0;
    for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, null)) > 0; ) n += r;
    return n > max ? undefined : buf.subarray(0, n);
  } finally { closeSync(fd); }
}

export const skillsRoot = (dataDir: string, agentId: string) => join(dataDir, "skills", agentId);
export const snapshotDir = (dataDir: string, agentId: string, hash: string) => join(skillsRoot(dataDir, agentId), hash);

/**
 * Copies the picked skills into a new snapshot. Every picked skill is checked first (name, limits, a real folder); any refusal
 * refuses the whole pick by name and writes nothing. The hash covers every kept path and its bytes, so the same pick of the
 * same files gives the same snapshot. Returns an existing snapshot as is.
 */
export function buildSnapshot(dataDir: string, agentId: string, picked: ReadonlyArray<{ readonly name: string; readonly dir: string }>): Snapshot {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(agentId)) throw new Error("bad agent id");
  const refused: SkillRefusal[] = [];
  const seen = new Set<string>();
  if (picked.length > SKILL_LIMITS.skillsPerAgent) throw new SkillsRefused([{ name: "*", reason: `more than ${SKILL_LIMITS.skillsPerAgent} skills`, code: "too_many_skills" }]);
  const walks: Array<{ name: string; files: Walk["files"] }> = [];
  for (const p of picked) {
    if (!SKILL_NAME.test(p.name)) { refused.push({ name: p.name.slice(0, 64), reason: "bad name", code: "bad_name" }); continue; }
    if (seen.has(p.name)) { refused.push({ name: p.name, reason: "picked twice", code: "picked_twice" }); continue; }
    seen.add(p.name);
    const st = lstatOrUndefined(p.dir);
    if (!st?.isDirectory()) { refused.push(st?.isSymbolicLink() ? { name: p.name, reason: "the folder is a symlink", code: "symlink" } : { name: p.name, reason: "the folder is gone", code: "folder_gone" }); continue; }
    const w = walk(p.dir);
    if (w.over) { refused.push({ name: p.name, reason: w.over, code: w.overCode! }); continue; }
    if (!w.files.some((f) => f.rel === "SKILL.md")) { refused.push({ name: p.name, reason: "no SKILL.md", code: "no_skill_md" }); continue; }
    walks.push({ name: p.name, files: w.files });
  }
  if (refused.length) throw new SkillsRefused(refused);
  walks.sort((a, b) => (a.name < b.name ? -1 : 1));
  // Read every file once, into the hash and then the snapshot (a file that changes between the two can't split them).
  const h = createHash("sha256");
  h.update(`.claude-plugin/plugin.json\0${PLUGIN_JSON.length}\0`).update(PLUGIN_JSON);
  const contents: Array<{ rel: string; data: Buffer }> = [];
  for (const w of walks) {
    let total = 0;
    for (const f of w.files) {
      const data = readRegular(f.abs, SKILL_LIMITS.bytesPerSkill - total);
      if (!data) throw new SkillsRefused([{ name: w.name, reason: "a file changed while it was copied (swapped, no longer a regular file, or past the limit)", code: "file_changed" }]);
      total += data.length;
      const rel = `skills/${w.name}/${f.rel}`;
      h.update(`\0${rel}\0${data.length}\0`).update(data);
      contents.push({ rel, data });
    }
  }
  const hash = h.digest("hex");
  const root = skillsRoot(dataDir, agentId), dir = join(root, hash);
  const result = { hash, dir, files: contents.length, names: walks.map((w) => w.name) };
  if (existsSync(join(dir, ".claude-plugin", "plugin.json"))) return result;
  mkdirSync(root, { recursive: true, mode: 0o755 });
  const tmp = join(root, `.tmp-${randomBytes(6).toString("hex")}`);
  try {
    // 0755/0644: the container's user is not the owner, and the files are the owner's skills, not secrets.
    mkdirSync(join(tmp, ".claude-plugin"), { recursive: true, mode: 0o755 });
    writeFileSync(join(tmp, ".claude-plugin", "plugin.json"), PLUGIN_JSON, { mode: 0o644 });
    for (const c of contents) {
      const dest = join(tmp, ...c.rel.split("/"));
      mkdirSync(join(dest, ".."), { recursive: true, mode: 0o755 });
      writeFileSync(dest, c.data, { mode: 0o644, flag: "wx" });
      chmodSync(dest, 0o644);
    }
    renameSync(tmp, dir);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    if (existsSync(join(dir, ".claude-plugin", "plugin.json"))) return result; // a concurrent build of the same pick won
    throw e;
  }
  return result;
}

/** The files of a snapshot (paths under skills/) and each one's SHA-256, for the owner's Refresh diff. */
export function snapshotFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const skillsDir = join(dir, "skills");
  if (!lstatOrUndefined(skillsDir)?.isDirectory()) return out;
  const stack = [skillsDir];
  while (stack.length) {
    const d = stack.pop()!;
    for (const e of readdirSync(d)) {
      const abs = join(d, e), st = lstatSync(abs);
      if (st.isDirectory()) stack.push(abs);
      else if (st.isFile()) { const data = readRegular(abs, Infinity); if (data) out.set(relative(skillsDir, abs).split(sep).join("/"), createHash("sha256").update(data).digest("hex")); }
    }
  }
  return out;
}

/** The files a pick would add, change and remove against the current snapshot (§2.1: the owner sees this before confirming). */
export function pickFiles(picked: ReadonlyArray<{ readonly name: string; readonly dir: string }>): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of picked) {
    if (!SKILL_NAME.test(p.name) || !lstatOrUndefined(p.dir)?.isDirectory()) continue;
    const w = walk(p.dir);
    if (w.over) continue;
    for (const f of w.files) { const data = readRegular(f.abs); if (data) out.set(`${p.name}/${f.rel}`, createHash("sha256").update(data).digest("hex")); }
  }
  return out;
}

export interface SkillsDiff { readonly added: string[]; readonly changed: string[]; readonly removed: string[] }
export function diffFiles(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): SkillsDiff {
  const added: string[] = [], changed: string[] = [], removed: string[] = [];
  for (const [k, v] of after) { const b = before.get(k); if (b === undefined) added.push(k); else if (b !== v) changed.push(k); }
  for (const k of before.keys()) if (!after.has(k)) removed.push(k);
  return { added: added.sort(), changed: changed.sort(), removed: removed.sort() };
}

/** Deletes the agent's snapshots other than `keep` (after a start with the new one, §2.1), and any half-built one. */
export function pruneSnapshots(dataDir: string, agentId: string, keep: string | undefined): number {
  const root = skillsRoot(dataDir, agentId);
  if (!lstatOrUndefined(root)?.isDirectory()) return 0;
  let n = 0;
  for (const e of readdirSync(root)) {
    if (e === keep) continue;
    if (!SNAPSHOT_HASH.test(e) && !e.startsWith(".tmp-")) continue;
    rmSync(join(root, e), { recursive: true, force: true }); n++;
  }
  return n;
}
