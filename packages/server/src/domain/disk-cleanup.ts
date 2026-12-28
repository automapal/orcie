// [automapal-orcie-be-3] #1470 item 3: the weekly cleanup of each agent's /data, and the "disk nearly full" check.
//
// What may go: the npm and pip caches, and build or test output (test-results, playwright-report, coverage, dist, ...) that git
// ignores in a checkout with no uncommitted work. What never goes: anything in a checkout with uncommitted work, anything git
// doesn't ignore, anything outside a git checkout (it may be the only copy), and memory (the providers' homes and any folder
// named "memory"). The rules are pure (`pickDeletes`); the runner (`cleanAgentDisk`) only asks the container and removes.

/** An agent's /data inside its container (HOME there). */
export const AGENT_DATA = "/data";
/** How often each agent's disk is cleaned. */
export const CLEANUP_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
/** How often the server looks at the agents' disks (a cleanup is due, a disk passed the line). */
export const CHECK_EVERY_MS = 60 * 60 * 1000;
/** A disk over this share in use (percent) is nearly full: a doctor row, a notice to the owner. */
export const DISK_FULL_PERCENT = 85;
/** Under this again, a later pass of the line is a new notice. */
export const DISK_CLEAR_PERCENT = 80;
/** Past the line, a cleanup runs early, at most this often. */
export const EARLY_CLEANUP_MS = 24 * 60 * 60 * 1000;

/** Caches that are always safe to drop: npm and pip download them again. */
export const CACHE_DIRS = ["/data/.npm/_cacache", "/data/.npm/_logs", "/data/.cache/pip"] as const;
/** Build and test output: removed only where git ignores it in a clean checkout. */
export const OUTPUT_NAMES = ["test-results", "playwright-report", "coverage", ".nyc_output", "dist", "build", ".next", ".turbo", ".pytest_cache", "__pycache__"] as const;
/** Never looked into: memory and the providers' homes, what the owner and agent keep (files, downloads), installed tools, caches. */
export const PROTECTED_DIRS = [
  "/data/.claude", "/data/.codex", "/data/.gemini", "/data/.gemini-home", "/data/files", "/data/downloads",
  "/data/.npm", "/data/.cache", "/data/.npm-global", "/data/.local", "/data/go", "/data/.cargo", "/data/lost+found",
] as const;
/** A folder of this name is memory wherever it is. node_modules is skipped too (big, and not ours to judge). */
export const PROTECTED_NAMES = ["memory", "node_modules"] as const;
/**
 * At most this many checkouts are looked at per agent (each costs git calls). Outputs are still matched against every checkout
 * found, so an output in one past the limit is credited to it, not to an outer one, and is kept (no facts: not checked).
 */
export const MAX_REPOS = 200;

const under = (p: string, dir: string) => p === dir || p.startsWith(dir + "/");
const parent = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** Rule: memory, the providers' homes and the other protected folders are never removed, nor anything holding them. */
export function isProtected(p: string): boolean {
  if (PROTECTED_DIRS.some((d) => under(p, d) || under(d, p))) return true;
  return p.split("/").some((s) => (PROTECTED_NAMES as readonly string[]).includes(s));
}

/** A path the cleanup may name: absolute under /data, no "." or ".." step, no control character. */
export function cleanPath(p: string): boolean {
  if (!p.startsWith(AGENT_DATA + "/") || /[\u0000-\u001f\u007f]/.test(p)) return false;
  return p.slice(1).split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/**
 * The `find` that lists the checkouts (each `.git`, a folder or a worktree's file) and the output folders under /data, NUL
 * separated. The protected folders are pruned, so nothing in them is even listed. A folder named memory or node_modules is
 * printed before it is pruned (QA #1470 [automapal-orcie-be-2]): an output folder holding one is kept, and a checkout inside
 * node_modules is never looked for, so one under an output folder must keep that folder too.
 */
export function findArgv(): string[] {
  const or = (xs: readonly string[][]) => xs.flatMap((x, i) => (i === 0 ? x : ["-o", ...x]));
  return ["find", AGENT_DATA, "-xdev",
    "(", ...or(PROTECTED_DIRS.map((d) => ["-path", d])), ")", "-prune",
    "-o", "(", ...or(PROTECTED_NAMES.map((n) => ["-name", n])), ")", "-print0", "-prune",
    "-o", "-name", ".git", "-print0", "-prune",
    // Output folders are not pruned: a checkout inside one must be seen, so the folder holding it is kept.
    "-o", "-type", "d", "(", ...or(OUTPUT_NAMES.map((n) => ["-name", n])), ")", "-print0"];
}

/**
 * Splits find's answer: every checkout root (the folder holding `.git`), output folder, and protected-name folder (`held`:
 * memory, node_modules). Unsafe paths are dropped.
 */
export function parseFind(stdout: string): { repos: string[]; outputs: string[]; held: string[] } {
  const repos: string[] = [], outputs: string[] = [], held: string[] = [];
  for (const p of stdout.split("\0")) {
    if (!cleanPath(p)) continue;
    if (base(p) === ".git") { const r = parent(p); if (cleanPath(r)) repos.push(r); }
    else if ((PROTECTED_NAMES as readonly string[]).includes(base(p))) held.push(p);
    else outputs.push(p);
  }
  return { repos, outputs, held };
}

/** The checkout an output folder belongs to: the deepest one holding it. */
export function repoOf(p: string, repos: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const r of repos) if (under(p, r) && p !== r && (!best || r.length > best.length)) best = r;
  return best;
}

export interface RepoFacts {
  /** True when `git status --porcelain` printed anything (or git failed): uncommitted work. */
  readonly dirty: boolean;
  /** The output folders git ignores in it (as passed, without the trailing slash). */
  readonly ignored: ReadonlySet<string>;
  /** Files git tracks under those folders (absolute): a folder holding one is kept, even when its pattern is ignored. */
  readonly tracked?: readonly string[];
}

/**
 * The rules, pure. An output folder goes only when: it is not protected (memory), it is in a checkout, that checkout has no
 * uncommitted work, git ignores the folder there, no other checkout lies inside it, and no folder named memory or node_modules
 * lies inside it (`held`: memory is never removed, and a checkout in node_modules is not looked for). Caches always go.
 */
export function pickDeletes(found: { repos: readonly string[]; outputs: readonly string[]; held?: readonly string[] }, facts: ReadonlyMap<string, RepoFacts>): string[] {
  const out: string[] = [...CACHE_DIRS];
  for (const p of found.outputs) {
    if (!cleanPath(p) || isProtected(p)) continue;
    const repo = repoOf(p, found.repos);
    if (!repo) continue; // outside a checkout: it may be the only copy
    const f = facts.get(repo);
    if (!f || f.dirty) continue; // not checked (past MAX_REPOS), or uncommitted work: the checkout is left alone
    if (!f.ignored.has(p)) continue; // tracked (or not ignored): deleting it would be a change
    if (f.tracked?.some((t) => under(t, p))) continue; // a committed file inside an ignored folder (git add -f)
    if (found.repos.some((r) => under(r, p))) continue; // a checkout inside it
    if (found.held?.some((h) => under(h, p))) continue; // memory, or node_modules (it may hold a checkout), inside it
    if (out.some((q) => under(p, q))) continue; // already inside one that goes
    out.push(p);
  }
  return out;
}

export type Exec = (argv: readonly string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

/** One agent's cleanup, through `exec` in its running container. Returns the paths it removed (the caches included). */
export async function cleanAgentDisk(exec: Exec): Promise<string[]> {
  const f = await exec(["timeout", "300", ...findArgv()]);
  // find exits 1 when a folder can't be read; what it did print still stands. Anything else (timeout 124): caches only.
  const found = f.code === 0 || f.code === 1 ? parseFind(f.stdout) : { repos: [], outputs: [], held: [] };
  const facts = new Map<string, RepoFacts>();
  for (const repo of found.repos.slice(0, MAX_REPOS)) {
    const mine = found.outputs.filter((p) => repoOf(p, found.repos) === repo && !isProtected(p));
    if (mine.length === 0) continue;
    // Untracked files and submodules listed whatever the repo's or user's config says (status.showUntrackedFiles=no would
    // otherwise hide new work; QA #1470 [automapal-orcie-be-2]).
    const st = await exec(["timeout", "60", "git", "-C", repo, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]).catch(() => undefined);
    const dirty = !st || st.code !== 0 || st.stdout.trim() !== "";
    let ignored = new Set<string>();
    if (!dirty) {
      // check-ignore prints the ignored ones and exits 1 when none is; a trailing slash so "dist/" patterns match.
      const ci = await exec(["timeout", "60", "git", "-C", repo, "check-ignore", "--", ...mine.map((p) => p + "/")]).catch(() => undefined);
      if (ci && (ci.code === 0 || ci.code === 1)) ignored = new Set(ci.stdout.split("\n").map((l) => l.replace(/\/$/, "")).filter((l) => mine.includes(l)));
    }
    let tracked: string[] = [];
    if (ignored.size > 0) {
      const ls = await exec(["timeout", "60", "git", "-C", repo, "ls-files", "-z", "--full-name", "--", ...ignored]).catch(() => undefined);
      if (!ls || ls.code !== 0) ignored = new Set(); // can't tell what is committed there: keep it all
      else tracked = ls.stdout.split("\0").filter(Boolean).map((r) => repo + "/" + r);
    }
    facts.set(repo, { dirty, ignored, tracked });
  }
  const del = pickDeletes(found, facts);
  for (let i = 0; i < del.length; i += 100) await exec(["timeout", "300", "rm", "-rf", "--", ...del.slice(i, i + 100)]);
  return del;
}

/** Percent of the disk in use, rounded; undefined without both numbers. */
export function diskPercent(space: { readonly diskGb?: number | undefined; readonly diskUsedGb?: number | undefined } | undefined): number | undefined {
  if (!space || space.diskGb === undefined || space.diskUsedGb === undefined || !(space.diskGb > 0)) return undefined;
  return Math.round((space.diskUsedGb / space.diskGb) * 100);
}

/** What the cleanup keeps between runs (a file in the data folder), per agent. */
export interface CleanupState {
  /** Epoch ms of each agent's last cleanup. */
  readonly cleanedAt: Readonly<Record<string, number>>;
  /** Agents told their disk passed the line, not yet back under DISK_CLEAR_PERCENT. */
  readonly warned: readonly string[];
}
export const EMPTY_STATE: CleanupState = { cleanedAt: {}, warned: [] };

export function parseState(v: unknown): CleanupState {
  if (!v || typeof v !== "object") return EMPTY_STATE;
  const o = v as { cleanedAt?: unknown; warned?: unknown };
  const cleanedAt: Record<string, number> = {};
  if (o.cleanedAt && typeof o.cleanedAt === "object") for (const [k, t] of Object.entries(o.cleanedAt)) if (typeof t === "number" && Number.isFinite(t)) cleanedAt[k] = t;
  const warned = Array.isArray(o.warned) ? o.warned.filter((x): x is string => typeof x === "string") : [];
  return { cleanedAt, warned };
}

export interface DiskCleanupDeps {
  /** False when the owner turned the cleanup off (`orcie disk-cleanup off`): the line is still watched, nothing is removed. */
  readonly enabled: boolean;
  /** The container agents. */
  agents(): readonly { readonly id: string; readonly name: string }[];
  /** True while the agent has a turn going: its caches may be in use, so it waits for the next check. */
  busy(agentId: string): boolean;
  /** Runs `cleanAgentDisk` in the agent's container; undefined when the container isn't running (it waits for the next check). */
  clean(agentId: string): Promise<readonly string[] | undefined>;
  /** The disk's size and use (use undefined while the container is stopped); undefined when the disk limit is off. */
  space(agentId: string): Promise<{ diskGb: number; diskUsedGb: number | undefined } | undefined>;
  load(): CleanupState;
  save(s: CleanupState): void;
  now(): number;
  /** A disk passed the line (after any early cleanup): tell the owner. */
  onFull(agentId: string, percent: number): void;
  onCleaned?(agentId: string, removed: readonly string[]): void;
}

export interface DiskCleanup {
  /** One pass over the agents: due cleanups, the line. One pass at a time; a second call while one runs waits for it. */
  tick(): Promise<void>;
  /** The agents over the line at the last pass, with their percent, for the doctor. */
  full(): readonly { readonly id: string; readonly percent: number }[];
}

export function createDiskCleanup(d: DiskCleanupDeps): DiskCleanup {
  let running: Promise<void> | undefined;
  const full = new Map<string, number>();
  const pass = async () => {
    let st = d.load();
    const agents = d.agents();
    const ids = new Set(agents.map((a) => a.id));
    // Agents no longer here are forgotten.
    st = { cleanedAt: Object.fromEntries(Object.entries(st.cleanedAt).filter(([k]) => ids.has(k))), warned: st.warned.filter((k) => ids.has(k)) };
    for (const k of [...full.keys()]) if (!ids.has(k)) full.delete(k);
    for (const a of agents) {
      try {
        const pct = async () => diskPercent(await d.space(a.id));
        let p = await pct();
        const last = st.cleanedAt[a.id];
        const due = last === undefined || d.now() - last >= CLEANUP_EVERY_MS || (p !== undefined && p > DISK_FULL_PERCENT && d.now() - last >= EARLY_CLEANUP_MS);
        if (d.enabled && due && !d.busy(a.id)) {
          const removed = await d.clean(a.id);
          if (removed) {
            st = { ...st, cleanedAt: { ...st.cleanedAt, [a.id]: d.now() } };
            d.onCleaned?.(a.id, removed);
            if (p !== undefined) p = await pct();
          }
        }
        if (p === undefined) { full.delete(a.id); continue; }
        if (p > DISK_FULL_PERCENT) {
          full.set(a.id, p);
          if (!st.warned.includes(a.id)) { st = { ...st, warned: [...st.warned, a.id] }; d.onFull(a.id, p); }
        } else {
          full.delete(a.id);
          if (p < DISK_CLEAR_PERCENT && st.warned.includes(a.id)) st = { ...st, warned: st.warned.filter((k) => k !== a.id) };
        }
      } catch (e) {
        console.error("disk cleanup failed:", e instanceof Error ? e.message.slice(0, 200) : "unknown error");
      }
    }
    d.save(st);
  };
  return {
    tick() {
      if (!running) running = pass().finally(() => { running = undefined; });
      return running;
    },
    full: () => [...full].map(([id, percent]) => ({ id, percent })),
  };
}
