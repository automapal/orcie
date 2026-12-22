#!/usr/bin/env node
// Release status for local development (owner, 2026-12-18: "how do we see release status? ... build it for local development").
// [automapal-orcie-lead]
// Since 2026-12-22 it is the Orcie dashboard: a team work board on top (who works on what, from the pinned board issue #232,
// whether each person is on track, and where each item is: issue, PR, on main, released), the release pipeline below.
//
//   npm run dashboard (or release:status)  a live page on http://127.0.0.1:7795: each waiting commit moves through
//                                          the pipeline with a countdown, and each release lists the commits it brought
//   npm run release:status -- --once       the same, once, as text in the terminal
//   options: --port=N (default 7795; 7790 is Orcie's external-agent port), --no-fetch (don't `git fetch` first), --json (with --once)
//   env: ORCIE_TEST_SSH (e.g. steven@10.0.0.46: the test server's version is read with `ssh … orcie version`; it listens on
//        127.0.0.1 only, so HTTP can't reach it), ORCIE_TEST_SERVER (HTTP fallback when ORCIE_TEST_SSH is unset, default
//        http://10.0.0.46:8088), ORCIE_AUTORELEASE_LOG (the autorelease log; its last lines are shown), GH_TOKEN or GITHUB_TOKEN
//        (needed for the work board, since the repo is private; also raises GitHub's rate limit; without them `gh auth token`
//        is used when gh is signed in)
//
// It answers: what is the newest release, which commits on main are not released yet, would the next autorelease run ship
// them or hold them (a "do not release" line, or the Mac hook-run gate of scripts/release-brew.sh), what the release host and
// the test server run, and, on the release Mac itself, whether a release is running right now.
// The hook-gate paths are read from scripts/release-brew.sh, so the two can't drift apart. Read-only: it never releases.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REL_API = "https://api.github.com/repos/automapal/orcie-releases/releases?per_page=10";
const LATEST_URL = "https://orcie.automapal.com/releases/LATEST";

// 64 MiB: the 7-day heatmap log passed the 1 MiB default on 12-22 and git silently returned nothing (all-zero heatmap).
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).trim();
const tryGit = (...args) => { try { return git(...args); } catch { return ""; } };

/** The pathspecs of release-brew.sh's `dep="$(git log -1 --format=%H "$sha" -- …)"` line: what a Mac hook run must cover. */
export function hookPaths(script) {
  const line = script.split("\n").find((l) => /^\s*dep="\$\(git log -1 --format=%H "\$sha" -- /.test(l));
  if (!line) return [];
  const body = line.replace(/^\s*dep="\$\(git log -1 --format=%H "\$sha" -- /, "").replace(/\)"\s*$/, "");
  return body.match(/'[^']*'|\S+/g)?.map((p) => p.replace(/^'|'$/g, "")) ?? [];
}

/** release-brew.sh's hold rule: the newest line starting "do not release" or "release ok" in the range decides. */
export function holdMarker(messages) {
  for (const l of messages.split("\n")) if (/^\s*(do not release|release ok)/i.test(l)) return /do not release/i.test(l) ? l.trim() : undefined;
  return undefined;
}

/** `orcie version` output: "orcie 0.1.142 (built from f00bfe4)" -> { version, from } */
export function parseVersion(out) {
  const m = /^orcie (\S+)(?: \(built from ([0-9a-f]{7,40})\))?/m.exec(out ?? "");
  return m ? { version: m[1], ...(m[2] ? { from: m[2] } : {}) } : undefined;
}

/** The last n non-empty lines of a log. */
export const tailLines = (body, n = 20) => String(body ?? "").split("\n").filter((l) => l.trim()).slice(-n);

/** "Built from automapal/orcie f00bfe4." -> "f00bfe4" */
export const builtFrom = (body) => /built from \S+ ([0-9a-f]{7,40})/i.exec(body ?? "")?.[1];

/** The autorelease schedule on the release Mac: launchd runs it every 10 minutes, at :01, :11, :21 … (commander, 2026-12-18). */
export const SCHEDULE = { everyMin: 10, offsetMin: 1 };
/** The first scheduled autorelease run at or after time t (ms). */
export function nextSlot(t, { everyMin, offsetMin } = SCHEDULE) {
  const step = everyMin * 60_000; const off = offsetMin * 60_000;
  return Math.ceil((t - off) / step) * step + off;
}
/** How long a release usually takes from the run that picks a commit up to its publication, in minutes: the median over recent
 *  releases of (published − first run after its newest commit), kept within 5..60; 18 when there is no history. */
export function typicalMinutes(releases) {
  const xs = releases.filter((r) => r.at && r.commits?.length).map((r) => (Date.parse(r.at) - nextSlot(Date.parse(r.commits[0].committedAt))) / 60_000)
    .filter((m) => m > 0 && m < 120).sort((a, b) => a - b);
  if (!xs.length) return 18;
  return Math.min(60, Math.max(5, Math.round(xs[Math.floor(xs.length / 2)])));
}
/** Where an unreleased commit is on its way out: waiting for the next run, in that run's CI, overdue, or held. */
export function planFor(committedAt, { now, typicalMin, held, running }) {
  if (held) return { stage: "held" };
  const t = Date.parse(committedAt); const d = typicalMin * 60_000;
  let startAt = nextSlot(t);
  if (running?.since) {
    const since = Date.parse(running.since);
    startAt = t <= since ? since : nextSlot(Math.max(t, since + d)); // in the running release, or the run after it
  }
  const etaAt = startAt + d;
  const stage = now < startAt ? "waiting" : now < etaAt ? "building" : "overdue";
  return { stage, startAt: new Date(startAt).toISOString(), etaAt: new Date(etaAt).toISOString() };
}

/**
 * The public releases list, asked with its ETag: GitHub allows 60 unauthenticated calls an hour, and an unchanged list (304)
 * doesn't count against that, so a page left open all day stays within it. On an error the last good list is used.
 */
let relCache;
export async function releaseList(token, fetchImpl = fetch) {
  const headers = { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(relCache?.etag ? { "if-none-match": relCache.etag } : {}) };
  try {
    const r = await fetchImpl(REL_API, { signal: AbortSignal.timeout(8000), headers });
    if (r.status === 304 && relCache) return relCache.list;
    if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? `GitHub rate limit (HTTP ${r.status}); set GH_TOKEN or run gh auth login to raise it` : `HTTP ${r.status}`);
    const list = await r.json();
    if (!Array.isArray(list)) throw new Error("unexpected answer from GitHub");
    relCache = { etag: r.headers.get("etag") ?? undefined, list };
    return list;
  } catch (e) {
    if (relCache) return relCache.list; // keep showing the last good list
    throw e;
  }
}

/** GH_TOKEN, GITHUB_TOKEN, else `gh auth token` when gh is signed in (read once, never printed). */
let ghToken;
export function githubToken(env = process.env, gh = () => execFileSync("gh", ["auth", "token"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] })) {
  const fromEnv = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (fromEnv) return fromEnv;
  if (ghToken === undefined) { try { ghToken = gh().trim() || ""; } catch { ghToken = ""; } }
  return ghToken || undefined;
}

async function getText(url, ms, headers = {}) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

export async function collect({ fetchGit = true } = {}) {
  const notes = [];
  if (fetchGit) {
    // Every branch at most every 5 minutes (the commit heatmap counts work on pull request branches too), else just main.
    const all = Date.now() - lastFullFetch > 5 * 60_000;
    try { git("fetch", "-q", "--prune", "origin", ...(all ? [] : ["main"])); if (all) lastFullFetch = Date.now(); } catch { notes.push("git fetch failed; showing the last fetched main"); }
  }
  const head = tryGit("rev-parse", "origin/main");
  const headLine = tryGit("log", "-1", "--format=%h %s (%cr)", "origin/main");

  const token = githubToken();
  let releases = [];
  try {
    releases = (await releaseList(token)).map((r) => ({ version: r.tag_name.replace(/^v/, ""), at: r.published_at, from: builtFrom(r.body) }));
  } catch (e) { notes.push(`releases list unavailable (${e.message})`); }
  const latest = releases[0];
  // Which commits each release brought: from the previous release's source commit to its own (the oldest shown has no base).
  for (let i = 0; i < releases.length; i++) {
    const to = releases[i].from && tryGit("rev-parse", "-q", "--verify", `${releases[i].from}^{commit}`);
    const from = releases[i + 1]?.from && tryGit("rev-parse", "-q", "--verify", `${releases[i + 1].from}^{commit}`);
    releases[i].commits = to && from ? commitsIn(`${from}..${to}`) : [];
  }

  // Commits on main after the newest release's source commit.
  let unreleased = []; let held; let gate = { state: "unknown" };
  const base = latest?.from ? tryGit("rev-parse", "-q", "--verify", `${latest.from}^{commit}`) : "";
  if (head && base) {
    const range = `${base}..${head}`;
    unreleased = commitsIn(range);
    held = holdMarker(tryGit("log", "--format=%B", range));
    const paths = existsSync(join(ROOT, "scripts/release-brew.sh")) ? hookPaths(readFileSync(join(ROOT, "scripts/release-brew.sh"), "utf8")) : [];
    const dep = paths.length ? tryGit("log", "-1", "--format=%H", head, "--", ...paths) : "";
    if (!paths.length) gate = { state: "unknown", why: "could not read the hook paths from scripts/release-brew.sh" };
    else if (!dep) gate = { state: "ok", why: "no hook-path change on main" };
    else {
      const recs = tryGit("log", "--format=%s%n%b", "-n", "400", head).split("\n").filter((l) => /hook run passed/i.test(l)).join(" ");
      const named = [...new Set(recs.match(/\b[0-9a-f]{7,40}\b/g) ?? [])];
      const covered = named.find((t) => {
        const full = tryGit("rev-parse", "-q", "--verify", `${t}^{commit}`);
        return full && isAncestor(dep, full) && isAncestor(full, head);
      });
      const depLine = tryGit("log", "-1", "--format=%h %s", dep);
      gate = covered ? { state: "ok", why: `Mac hook run on ${covered} covers the last hook change (${depLine})` }
        : { state: "held", why: `needs a Mac hook run that contains ${depLine}` };
    }
  } else if (head && latest && !base) notes.push(`release ${latest.version}'s source commit ${latest.from ?? "?"} isn't in this clone; fetch main`);

  let published; try { published = (await getText(LATEST_URL, 5000)).trim(); } catch (e) { notes.push(`release host: ${e.message}`); }
  let testServer;
  const ssh = process.env.ORCIE_TEST_SSH;
  if (ssh) {
    const url = `ssh ${ssh}`;
    try {
      const out = execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", ssh, "orcie", "version"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
      const v = parseVersion(out);
      testServer = v ? { url, ...v } : { url, unreachable: true };
    } catch { testServer = { url, unreachable: true }; }
  } else {
    const url = process.env.ORCIE_TEST_SERVER ?? "http://10.0.0.46:8088";
    try { testServer = { url, ...JSON.parse(await getText(`${url}/api/version`, 3000)) }; } catch { testServer = { url, unreachable: true }; }
    if (testServer.unreachable) notes.push("test server unreachable over HTTP (it may listen on 127.0.0.1 only); set ORCIE_TEST_SSH=user@host to read it with ssh");
  }

  let autorelease;
  const logPath = process.env.ORCIE_AUTORELEASE_LOG;
  if (logPath) {
    try { autorelease = { path: logPath, at: statSync(logPath).mtime.toISOString(), lines: tailLines(readFileSync(logPath, "utf8")) }; }
    catch (e) { notes.push(`autorelease log ${logPath}: ${e.code ?? e.message}`); }
  }

  // Only on the release Mac: release-brew.sh writes its pid here while it runs (same default path as the script).
  const lockPath = process.env.ORCIE_RELEASE_LOCK || join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "orcie-release", "release.pid");
  let running;
  if (existsSync(lockPath)) {
    const pid = Number(readFileSync(lockPath, "utf8").trim());
    let alive = false; try { process.kill(pid, 0); alive = true; } catch { /* gone */ }
    if (alive) running = { pid, since: statSync(lockPath).mtime.toISOString() };
  }

  let next;
  if (running) next = "a release is running on this Mac now";
  else if (!unreleased.length) next = latest ? `nothing to release: main is ${latest.version}` : "unknown";
  else if (held) next = `held by a commit message: "${held}" (a later "release ok" line lifts it)`;
  else if (gate.state === "held") next = `held: ${gate.why}`;
  else next = `the next autorelease run (every 10 min) should release ${unreleased[0].sha} with ${unreleased.length} new commit${unreleased.length === 1 ? "" : "s"}, if its CI passes`;

  const typicalMin = typicalMinutes(releases);
  const now = Date.now();
  const gateHeld = Boolean(held) || gate.state === "held";
  for (const c of unreleased) c.plan = planFor(c.committedAt, { now, typicalMin, held: gateHeld, running });

  let work;
  try { work = await collectWork({ token, releases, unreleased, head, now }); } catch (e) { work = { error: `work board unavailable (${e.message})` }; }

  const heat = commitHeat(heatLog(now), { now, team: Array.isArray(work?.team) ? work.team.map((t) => t.who) : [] });

  return { at: new Date(now).toISOString(), heat, head, headLine, latest, releases, unreleased, held, gate, published, testServer, autorelease, running, next, notes, typicalMin, schedule: SCHEDULE, work };
}

let lastFullFetch = 0;

// ---- Commit heatmap (owner #584: "I feel the agents are moving very slowly. on the dashboard I want to see the commit
// status for each agent, like heatmap for git repo commit, for each one"). [automapal-orcie-lead]
// Every commit on any fetched branch (pull request branches and main, each commit once), by the agent that made it.
// A commit GitHub made (a squash merge on main) counts as a merge, not as a commit, so merged work isn't counted twice.
export const HEAT_DAYS = 7;
/** Hours with no commit after which an agent on the board is flagged as quiet. */
export const QUIET_HOURS = 3;
function heatLog(now, days = HEAT_DAYS) {
  const since = new Date(now - days * 86_400_000).toISOString();
  return tryGit("log", "--remotes=origin", `--since=${since}`, "--format=%H%x1f%an%x1f%cn%x1f%cI%x1f%s%x1f%b%x1e").split("\x1e").map((x) => x.trim()).filter(Boolean)
    .map((x) => { const [sha, author, committer, at, subject, body] = x.split("\x1f"); return { sha, author, committer, at, subject, body }; });
}
/** Per agent: a days x 24 hours grid (UTC, oldest day first, today last) of commits and merges, plus totals.
 *  log: [{ sha, author, committer, at, subject, body }]; team: the board's people, shown even with no commit. */
export function commitHeat(log, { now = Date.now(), days = HEAT_DAYS, team = [] } = {}) {
  const day0 = Math.floor(now / 86_400_000) - (days - 1);
  const dates = Array.from({ length: days }, (_, i) => new Date((day0 + i) * 86_400_000).toISOString().slice(0, 10));
  const agents = new Map();
  const get = (who) => {
    const k = short(who);
    if (!agents.has(k)) agents.set(k, { who: k, grid: dates.map(() => Array(24).fill(0)), merges: dates.map(() => Array(24).fill(0)), commits24: 0, merged24: 0, commits: 0, merged: 0, last: undefined, lastMerged: undefined });
    return agents.get(k);
  };
  for (const w of team) get(w);
  const seen = new Set();
  for (const c of log) {
    if (seen.has(c.sha)) continue; seen.add(c.sha);
    const who = agentOf(c.subject, c.body) ?? (/^automapal-/.test(c.author ?? "") && c.author !== "automapal-dev" ? c.author : undefined);
    const t = Date.parse(c.at); if (!who || !Number.isFinite(t)) continue;
    const d = Math.floor(t / 86_400_000) - day0; if (d < 0 || d >= days || t > now + 60_000) continue;
    const a = get(who); const h = new Date(t).getUTCHours(); const recent = now - t < 86_400_000;
    if (c.committer === "GitHub") { a.merges[d][h]++; a.merged++; if (recent) a.merged24++; if (!a.lastMerged || c.at > a.lastMerged) a.lastMerged = c.at; }
    else { a.grid[d][h]++; a.commits++; if (recent) a.commits24++; if (!a.last || t > Date.parse(a.last)) a.last = new Date(t).toISOString(); }
  }
  const onBoard = new Set(team.map(short));
  const list = [...agents.values()].map((a) => {
    const idleH = a.last ? Math.floor((now - Date.parse(a.last)) / 3_600_000) : undefined;
    return { ...a, onBoard: onBoard.has(a.who), quiet: onBoard.has(a.who) && (idleH === undefined || idleH >= QUIET_HOURS), idleH };
  });
  // Owner #598: newest commit first, so the idle agents (oldest commit, or none) end up at the bottom.
  list.sort((x, y) => (y.last ? Date.parse(y.last) : -Infinity) - (x.last ? Date.parse(x.last) : -Infinity) || x.who.localeCompare(y.who));
  const max = Math.max(1, ...list.flatMap((a) => a.grid.flat()));
  return { days: dates, max, quietHours: QUIET_HOURS, agents: list };
}

/** Commits in a git range, newest first, with their commit time. */
function commitsIn(range) {
  return tryGit("log", "--format=%h%x09%an%x09%cr%x09%cI%x09%s", range).split("\n").filter(Boolean)
    .map((l) => { const [sha, author, when, committedAt, ...s] = l.split("\t"); return { sha, author, when, committedAt, subject: s.join("\t") }; });
}

function isAncestor(a, b) {
  try { execFileSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: ROOT, stdio: "ignore" }); return true; } catch { return false; }
}

// ---- Work board (owner, 2026-12-22: "a task tracking board ... integrate it in the same dashboard, so we know every
// feature/task we're working on, who's working on that, and the commit pipeline + release status"). [automapal-orcie-lead]
// The source of truth for who does what is the pinned team board issue (#232): its | Who | Now | Next 1 | Next 2 | table.
// Each #N a row names is followed through the pipeline: issue → pull request → merged to main → released (version).
const REPO_API = "https://api.github.com/repos/automapal/orcie";
const REPO_WEB = "https://github.com/automapal/orcie";
export const BOARD_ISSUE = 232;
/** A pull request with no update for this long, while a row's Now points at it, is flagged as stale. */
export const STALE_HOURS = 4;

const cellsOf = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
const empty = (c) => !c || /^[—–-]+$/.test(c.trim());

/** The board table: one row per person, with Now and the Next cells (empty ones dropped). */
export function parseBoard(body) {
  const lines = String(body ?? "").split("\n");
  const start = lines.findIndex((l) => /^\s*\|\s*Who\s*\|/i.test(l));
  if (start < 0) return [];
  const rows = [];
  for (let i = start + 2; i < lines.length && lines[i].trim().startsWith("|"); i++) {
    const [who = "", now = "", ...next] = cellsOf(lines[i]);
    if (!who) continue;
    rows.push({ who, now: empty(now) ? "" : now, next: next.filter((c) => !empty(c)) });
  }
  return rows;
}

/** The issue and pull request numbers a cell names: "#558 slice 1 … #569" -> [558, 569]. */
export const refsOf = (s) => [...new Set((String(s ?? "").match(/(?<![\w/])#(\d{1,5})\b/g) ?? []).map((x) => Number(x.slice(1))))];
/** Branch names a cell names ("be/558-local", "fe/568-downloads-web"). */
export const branchesOf = (s) => [...new Set(String(s ?? "").match(/\b(?:be|fe|frontend|lead|qa)\/[\w.-]+/g) ?? [])].map((b) => b.replace(/[.,;:]+$/, ""));

/** "due 01:55" in a cell: the first such time at or after the board's last edit (so 01:55 written at 23:00 is the next day). */
export function dueAt(cell, boardAt) {
  const m = /\bdue (\d{1,2}):(\d\d)\b/i.exec(String(cell ?? ""));
  if (!m || !boardAt) return undefined;
  const base = new Date(boardAt); const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), Number(m[1]), Number(m[2])));
  if (d.getTime() < base.getTime() - 60_000) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

/** Whether a person's work is on track: off track (no Now, or past a due time), at risk (blocked, waiting, parked, or its
 *  pull request has not moved for STALE_HOURS), else on track. The reason is shown next to the badge. */
export function trackOf(row, { now, boardAt, prs = [] }) {
  if (!row.now) return { state: "off", why: "nothing in Now" };
  const due = dueAt(row.now, boardAt);
  if (due && now > Date.parse(due)) return { state: "off", why: `past its due time (${due.slice(11, 16)} UTC)` };
  const block = /\b(blocked|waiting|parked|on hold|can'?t reproduce|no reply|no push(?: in \d+ ?h)?|silent)\b/i.exec(row.now);
  if (block) return { state: "risk", why: block[0].toLowerCase() };
  const stale = prs.find((p) => p.state === "open" && now - Date.parse(p.updatedAt) > STALE_HOURS * 3_600_000);
  if (stale) return { state: "risk", why: `#${stale.number} has not moved for ${Math.floor((now - Date.parse(stale.updatedAt)) / 3_600_000)} h` };
  return { state: "on", why: due ? `due ${due.slice(11, 16)} UTC` : "" };
}

/** Main's commits that name #N: "(#N)" in the subject (a squash merge) or "closes/fixes/resolves/for #N" in the message. */
export function commitsNaming(n, log) {
  const re = new RegExp(`\\(#${n}\\)|\\b(?:closes|fixes|resolves|for|part of)\\s+#${n}\\b|^\\S*\\s*#${n}\\b`, "im");
  return log.filter((c) => re.test(c.subject) || re.test(c.body ?? "")).map((c) => c.sha);
}

/** Where #N is in the pipeline: "issue" (open, no PR), "pr" (an open pull request), "merged" (on main, not released yet),
 *  "released" (with the version), or "closed" (closed without a commit on main). */
export function stageOf(item, { shas, releases, unreleased, inRelease }) {
  if (item?.pr && item.state === "open") return { stage: "pr" };
  if (shas.length) {
    const newest = shas[0];
    if (unreleased.some((c) => newest.startsWith(c.sha) || c.sha.startsWith(newest))) return { stage: "merged", sha: newest };
    const rel = releases.find((r) => r.commits?.some((c) => newest.startsWith(c.sha) || c.sha.startsWith(newest)));
    if (rel) return { stage: "released", version: rel.version, sha: newest };
    if (inRelease(newest)) return { stage: "released", version: `≤ ${releases[0]?.version ?? "?"}`, sha: newest };
    return { stage: "merged", sha: newest };
  }
  if (item?.state === "open") return { stage: "issue" };
  return { stage: item ? "closed" : "unknown" };
}

let workCache; let itemCache = new Map();
async function gh(path, token, fetchImpl = fetch) {
  const r = await fetchImpl(REPO_API + path, { signal: AbortSignal.timeout(8000), headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}` } });
  if (!r.ok) { await r.body?.cancel(); throw new Error(r.status === 403 || r.status === 429 ? `GitHub rate limit (HTTP ${r.status})` : `HTTP ${r.status}`); }
  return r.json();
}
const itemOf = (x) => ({ number: x.number, title: String(x.title ?? "").replace(/^\[[^\]]+\]\s*/, ""), by: /^\[([^\]]+)\]/.exec(x.title ?? "")?.[1],
  state: x.state, pr: Boolean(x.pull_request || x.head), updatedAt: x.updated_at, url: x.html_url, branch: x.head?.ref, head: x.head?.sha });
/** Pull requests that belong to a board cell: named by number, by branch, or naming one of the cell's issues in their title. */
export function pullsFor(cell, pulls) {
  const refs = refsOf(cell); const branches = branchesOf(cell);
  return pulls.filter((p) => refs.includes(p.number) || branches.includes(p.branch) || refsOf(p.title).some((n) => refs.includes(n)));
}

/** The work board: the team table from #232, each named item's pipeline stage, open work nobody has, and the open PRs.
 *  Asked at most once a minute; closed items are cached for the life of the process (they rarely change). */
export async function collectWork({ token, releases, unreleased, head, now = Date.now(), fetchImpl = fetch }) {
  if (!token) return { error: "the work board needs GitHub access (the repo is private): set GH_TOKEN or run gh auth login" };
  if (workCache && now - workCache.at < 60_000) return workCache.work;
  const board = await gh(`/issues/${BOARD_ISSUE}`, token, fetchImpl);
  // GitHub's issue list includes pull requests and pages at 100: read up to 5 pages so no open issue is cut off (#621).
  const open = [];
  for (let page = 1; page <= 5; page++) { const got = await gh(`/issues?state=open&per_page=100&sort=updated&page=${page}`, token, fetchImpl); open.push(...got.map(itemOf)); if (got.length < 100) break; }
  const pulls = (await gh("/pulls?state=open&per_page=100", token, fetchImpl)).map(itemOf);
  const byNum = new Map(open.map((i) => [i.number, i]));
  for (const p of pulls) byNum.set(p.number, { ...byNum.get(p.number), ...p, pr: true });
  const rows = parseBoard(board.body);
  const named = [...new Set(rows.flatMap((r) => [...refsOf(r.now), ...r.next.flatMap(refsOf)]))].filter((n) => n !== BOARD_ISSUE);
  for (const n of named.filter((n) => !byNum.has(n)).slice(0, 40)) {
    if (!itemCache.has(n)) { try { itemCache.set(n, itemOf(await gh(`/issues/${n}`, token, fetchImpl))); } catch { itemCache.set(n, undefined); } }
    if (itemCache.get(n)) byNum.set(n, itemCache.get(n));
  }
  const log = head ? tryGit("log", "--format=%h%x1f%s%x1f%b%x1e", "-n", "800", head).split("\x1e").map((x) => x.trim()).filter(Boolean)
    .map((x) => { const [sha, subject, body] = x.split("\x1f"); return { sha, subject, body }; }) : [];
  const base = releases[0]?.from;
  const inRelease = (sha) => Boolean(base) && isAncestor(sha, base);
  const openPrs = (n) => pulls.filter((p) => p.number !== n && refsOf(p.title).includes(n)).map((p) => p.number);
  const item = (n) => { const it = byNum.get(n); const via = it && !it.pr && it.state === "open" ? openPrs(n) : []; return { number: n, known: Boolean(it), title: it?.title ?? "", by: it?.by, pr: it?.pr ?? false, open: it?.state === "open", url: it?.url ?? `${REPO_WEB}/issues/${n}`, ...(via.length ? { stage: "pr", via } : stageOf(it, { shas: commitsNaming(n, log), releases, unreleased, inRelease })) }; };
  const team = rows.map((r) => {
    const prs = pullsFor(r.now, pulls);
    return { who: r.who, now: r.now, next: r.next, items: dedupe(refsOf(r.now).filter((n) => n !== BOARD_ISSUE).map(item), prs), nextItems: r.next.flatMap(refsOf).map(item), track: trackOf(r, { now, boardAt: board.updated_at, prs }) };
  });
  const onBoard = new Set(named);
  const unowned = open.filter((i) => !i.pr && i.number !== BOARD_ISSUE && !onBoard.has(i.number)).map((i) => ({ number: i.number, title: i.title, url: i.url, updatedAt: i.updatedAt }));
  const work = { boardUrl: `${REPO_WEB}/issues/${BOARD_ISSUE}`, boardAt: board.updated_at, team, unowned,
    pulls: pulls.map((p) => ({ number: p.number, title: p.title, by: p.by, branch: p.branch, url: p.url, updatedAt: p.updatedAt, onBoard: rows.some((r) => pullsFor([r.now, ...r.next].join(" "), [p]).length > 0) })),
    counts: { on: team.filter((t) => t.track.state === "on").length, risk: team.filter((t) => t.track.state === "risk").length, off: team.filter((t) => t.track.state === "off").length } };
  const stageOfSha = (sha) => stageOf({ state: "closed" }, { shas: [sha], releases, unreleased, inRelease });
  // A squash-merged branch still has commits main lacks: recently closed pull requests' branches are done, not in progress.
  let closed = []; try { closed = (await gh("/pulls?state=closed&sort=updated&direction=desc&per_page=100", token, fetchImpl)).map(itemOf); } catch { /* the map just shows more */ }
  const branches = head ? branchWork({ pulls: [...pulls, ...closed], head, now }) : [];
  try { work.graph = await featureGraph({ rows, pulls, log, item, stageOfSha, token, fetchImpl, now, todo: unowned.map((i) => i.number), branches }); } catch (e) { work.graphError = `feature map unavailable (${e.message})`; }
  workCache = { at: now, work };
  return work;
}
/** A row's items plus its pull requests that no item already shows (as an issue's PR). */
function dedupe(items, prs) {
  const shown = new Set(items.flatMap((i) => [i.number, ...(i.via ?? [])]));
  return [...items, ...prs.filter((p) => !shown.has(p.number)).map((p) => ({ number: p.number, title: p.title, by: p.by, pr: true, open: true, url: p.url, stage: "pr" }))];
}
// ---- Feature map (owner, 2026-12-22, #569: "a hierarchy of feature -> supported by tasks -> each task can be accomplished by
// multiple commits -> an agent can work on multiple commits"). Drawn above the release pipeline. [automapal-orcie-lead]
//   feature  an issue the board names (or an open pull request on the board names): what the owner asked for
//   task     a pull request for one or more features: open (from the board's cells or naming a feature), or merged (main's
//            squash commit "#568: … (#571)"); a feature a board cell names with no pull request yet is a planned task
//   commit   an open pull request's newest MAP_COMMITS commits, or a merged one's commit on main
//   agent    a commit's "Agent:" trailer or "[agent]" subject prefix (else the pull request's)
// All links are many-to-many: a pull request can name two issues, an agent makes many commits.
/** What counts as blocking in a board cell, for the map's detail panel (wider than trackOf's, which sets the badge). */
export const BLOCK_DETAIL = /\b(blocked|wait(?:s|ing)? (?:on|for)|waiting|parked|on hold|held|can'?t reproduce|no reply|no push(?: in \d+ ?h)?|silent|needs? (?:the )?(?:owner|commander|a rebase|rebase))\b/i;
export const MAP_COMMITS = 3;
/** Merged pull requests shown per feature (the newest). */
export const MAP_MERGED = 3;
/** A main commit's issues ("#568: …", "closes #12"; not a squash merge's trailing "(#571)", that is its pull request), agent and PR. */
export function commitInfo(c) {
  const pr = /\(#(\d+)\)\s*$/.exec(c.subject ?? "")?.[1];
  const subj = String(c.subject ?? "").replace(/\(#\d+\)\s*$/, "");
  const body = [...String(c.body ?? "").matchAll(/\b(?:closes|fixes|resolves|for|part of)\s+#(\d+)\b/gi)].map((m) => Number(m[1]));
  return { refs: [...new Set([...refsOf(subj), ...body])], by: agentOf(c.subject, c.body), pr: pr ? Number(pr) : undefined };
}
const agentOf = (subject, body) => /^Agent:\s*([\w.-]+)\s*$/m.exec(body ?? "")?.[1] ?? /^\[([^\]]+)\]/.exec(subject ?? "")?.[1];
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Infinity);
const short = (who) => String(who ?? "").replace(/^automapal-(?:orcie-)?/, "");

/** The map's four rows from the board rows, the open pull requests (with their commits), and main's log. Each row is
 *  ordered so its boxes sit under the boxes they link to (fewer crossing lines).
 *  item(n): an issue or PR with its stage; prCommits: Map(PR number -> [{ sha, message }], oldest first);
 *  stageOfSha(sha) -> { stage: "merged" | "released", version? }. */
export function buildGraph({ rows, pulls, prCommits = new Map(), log = [], item, stageOfSha = () => ({ stage: "merged" }), maxCommits = MAP_COMMITS, maxMerged = MAP_MERGED, now = Date.now(), hideReleased = true, todo = [], branches = [] }) {
  // Owner #776: a number GitHub does not know (a room message like "#2781" in a board cell) is not a feature.
  const isIssue = (n) => n !== BOARD_ISSUE && !pulls.some((p) => p.number === n) && !item(n).pr && item(n).known !== false;
  const features = new Set(); const tasks = new Map(); let commits = []; const named = new Set();
  const cells = rows.flatMap((r) => [r.now, ...r.next].filter(Boolean).map((cell) => ({ who: r.who, cell })));
  for (const { cell } of cells) for (const n of refsOf(cell)) if (isIssue(n)) { features.add(n); named.add(n); }
  // Owner #621: "why are there no todo features in the dashboard, yet there are so many issues in github". Open issues the
  // board does not name are features too: to do, nobody on them yet. [automapal-orcie-lead]
  for (const n of todo) if (isIssue(n)) features.add(n);
  // Open pull requests: the ones a cell names (they belong to the cell's issues too) and the ones naming a feature.
  for (const p of pulls) {
    const via = cells.filter(({ cell }) => pullsFor(cell, [p]).length);
    const fs = [...new Set([...refsOf(p.title), ...via.flatMap(({ cell }) => refsOf(cell))])].filter(isIssue);
    if (!via.length && !fs.some((n) => features.has(n))) continue;
    for (const n of fs) features.add(n);
    tasks.set(`p:${p.number}`, { id: `p:${p.number}`, label: `PR #${p.number}`, title: p.title, url: p.url, stage: "pr", who: p.by, features: fs });
    for (const c of (prCommits.get(p.number) ?? []).slice(-maxCommits).reverse()) {
      const [subject, ...rest] = String(c.message ?? "").split("\n");
      commits.push({ id: c.sha, label: c.sha.slice(0, 8), title: subject.replace(/^\[[^\]]+\]\s*/, ""), url: `${p.url}/commits/${c.sha}`, stage: "pr", by: agentOf(subject, rest.join("\n")) ?? p.by, task: `p:${p.number}` });
    }
  }
  // Merged pull requests: main's squash commits that name a feature, newest maxMerged per feature.
  const merged = new Map();
  for (const c of log) {
    const info = commitInfo(c); const fs = info.refs.filter((n) => features.has(n) && (merged.get(n) ?? 0) < maxMerged);
    if (!fs.length) continue;
    for (const n of fs) merged.set(n, (merged.get(n) ?? 0) + 1);
    const id = info.pr ? `p:${info.pr}` : `c:${c.sha}`; const { stage, version } = stageOfSha(c.sha);
    if (!tasks.has(id)) tasks.set(id, { id, label: info.pr ? `PR #${info.pr}` : "direct to main", title: String(c.subject).replace(/^\[[^\]]+\]\s*/, "").replace(/\s*\(#\d+\)\s*$/, ""), url: info.pr ? `${REPO_WEB}/pull/${info.pr}` : `${REPO_WEB}/commit/${c.sha}`, stage, ...(version ? { version } : {}), who: info.by, features: fs });
    commits.push({ id: c.sha, label: c.sha.slice(0, 8), title: String(c.subject).replace(/^\[[^\]]+\]\s*/, ""), url: `${REPO_WEB}/commit/${c.sha}`, stage, ...(version ? { version } : {}), by: info.by, task: id });
  }
  // Owner #776: work pushed to a branch with no pull request yet ("be/568-local", ahead of main) is a task with its commits,
  // so the map shows who is building what before the PR exists. The branch name's number (or a board cell naming the branch)
  // ties it to a feature.
  const perFeature = new Map(); // branches come newest first: the newest maxMerged per feature
  for (const b of branches) {
    const fs = [...new Set([...refsOf("#" + (/^[^/]+\/(\d{1,5})-/.exec(b.name)?.[1] ?? "")), ...cells.filter(({ cell }) => branchesOf(cell).includes(b.name)).flatMap(({ cell }) => refsOf(cell))])].filter((n) => features.has(n));
    if (!fs.length || !b.commits.length || fs.every((n) => (perFeature.get(n) ?? 0) >= maxMerged)) continue;
    for (const n of fs) perFeature.set(n, (perFeature.get(n) ?? 0) + 1);
    const id = `b:${b.name}`; const who = agentOf(b.commits[0].subject, b.commits[0].body);
    tasks.set(id, { id, label: b.name, title: String(b.commits[0].subject).replace(/^\[[^\]]+\]\s*/, ""), url: `${REPO_WEB}/tree/${b.name}`, stage: "branch", who, features: fs, ahead: b.ahead ?? b.commits.length });
    for (const c of b.commits.slice(0, maxCommits)) commits.push({ id: c.sha, label: c.sha.slice(0, 8), title: String(c.subject).replace(/^\[[^\]]+\]\s*/, ""), url: `${REPO_WEB}/commit/${c.sha}`, stage: "branch", by: agentOf(c.subject, c.body), task: id });
  }
  // Planned: a feature a person's cell names that has no open pull request or pushed branch yet.
  const open = new Set([...tasks.values()].filter((t) => t.stage === "pr" || t.stage === "branch").flatMap((t) => t.features));
  for (const { who, cell } of cells) for (const n of refsOf(cell).filter((n) => features.has(n) && !open.has(n))) {
    const id = `plan:${n}:${who}`;
    if (!tasks.has(id)) tasks.set(id, { id, label: `#${n} planned`, title: cell, url: item(n).url, stage: "issue", who, features: [n] });
  }
  // Owner #598: "for features that are already released, you can remove it from the map". A released feature with no open
  // pull request leaves the map (with its planned cells), and so do released tasks and their commits; the count stays.
  // Owner #621: only a closed issue is done. An open one whose earlier slices shipped still has work left, so it stays.
  let releasedHidden = 0;
  if (hideReleased) {
    const openFor = new Set([...tasks.values()].filter((t) => t.stage === "pr").flatMap((t) => t.features));
    for (const n of [...features]) if (item(n).stage === "released" && !item(n).open && !openFor.has(n)) { features.delete(n); releasedHidden++; }
    for (const [id, t] of tasks) { t.features = t.features.filter((n) => features.has(n)); if (t.stage === "released" || !t.features.length) tasks.delete(id); }
    commits = commits.filter((c) => tasks.has(c.task) && c.stage !== "released");
  }
  // Order: features by how many tasks hold them up, tasks under their features, commits under their task, agents under their commits.
  const T = [...tasks.values()]; const count = new Map();
  for (const t of T) for (const n of t.features) count.set(n, (count.get(n) ?? 0) + 1);
  const F = [...features].sort((a, b) => (count.get(b) ?? 0) - (count.get(a) ?? 0) || a - b);
  const fIdx = new Map(F.map((n, i) => [n, i]));
  const tOrder = T.map((t, i) => ({ t, k: mean(t.features.map((n) => fIdx.get(n))), i })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.t);
  const tIdx = new Map(tOrder.map((t, i) => [t.id, i]));
  const seen = new Set(); const cOrder = commits.filter((c) => !seen.has(c.id) && seen.add(c.id)).map((c, i) => ({ c, k: tIdx.get(c.task), i })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.c);
  const aPos = new Map();
  cOrder.forEach((c, i) => { if (c.by) aPos.set(c.by, [...(aPos.get(c.by) ?? []), i]); });
  // What a click on a box shows (owner #576): the gap left, who is on it (their board cell), and what blocks it.
  const slots = rows.flatMap((r) => [{ who: r.who, slot: "Now", cell: r.now }, ...r.next.map((cell) => ({ who: r.who, slot: "Next", cell }))]).filter((s) => s.cell);
  const person = (s) => ({ who: short(s.who), slot: s.slot, cell: s.cell.length > 240 ? s.cell.slice(0, 239) + "…" : s.cell });
  const pullOf = (t) => pulls.find((p) => `p:${p.number}` === t.id);
  const blockersOf = (ss, ts) => [
    ...ss.flatMap((s) => { const m = BLOCK_DETAIL.exec(s.cell); return m ? [`${short(s.who)} (${s.slot}): ${m[0].toLowerCase()}, “${person(s).cell}”`] : []; }),
    ...ts.flatMap((t) => { const p = pullOf(t); const h = p?.updatedAt ? Math.floor((now - Date.parse(p.updatedAt)) / 3_600_000) : 0; return h >= STALE_HOURS ? [`${t.label} has not moved for ${h} h`] : []; }),
  ];
  const peopleOf = (ss, ts) => {
    const out = ss.map(person); const named = new Set(out.map((p) => p.who));
    for (const t of ts) if (t.who && t.stage === "pr" && !named.has(short(t.who))) { named.add(short(t.who)); out.push({ who: short(t.who), slot: "PR author", cell: "" }); }
    return out;
  };
  const taskGap = (t) => t.stage === "pr" ? `${t.label} is open: waiting for review and merge` : t.stage === "branch" ? `${t.label}: ${t.ahead} commit${t.ahead === 1 ? "" : "s"} pushed, no pull request yet` : t.stage === "merged" ? `${t.label} is on main: waiting for the next release`
    : t.stage === "released" ? `${t.label} is released (${t.version ?? "?"})` : `no pull request yet (planned by ${short(t.who)})`;
  const taskSlots = (t) => slots.filter((s) => (t.stage === "branch" ? branchesOf(s.cell).includes(t.label) || t.features.some((n) => refsOf(s.cell).includes(n)) && short(s.who) === short(t.who) : t.stage === "issue" ? s.who === t.who && t.features.some((n) => refsOf(s.cell).includes(n)) : pullOf(t) ? pullsFor(s.cell, [pullOf(t)]).length > 0 : refsOf(s.cell).includes(Number(t.id.slice(2)))));
  const featureDetail = (n) => {
    const it = item(n); const ts = T.filter((t) => t.features.includes(n));
    const ss = slots.filter((s) => refsOf(s.cell).includes(n) || ts.some((t) => pullOf(t) && pullsFor(s.cell, [pullOf(t)]).length));
    const live = ts.filter((t) => t.stage === "pr" || t.stage === "branch" || t.stage === "merged" || (t.stage === "issue" && !ts.some((x) => x.stage === "pr")));
    const gap = !it.open && !ts.some((t) => t.stage === "pr") ? [`done: the issue is closed${it.stage === "released" ? ` (released ${it.version})` : it.stage === "merged" ? "; its last change is on main, waiting for the next release" : ""}`]
      : live.length ? live.map((t) => (t.stage === "issue" && ts.some((x) => x.stage === "merged" || x.stage === "released") ? `more planned by ${short(t.who)}: no new pull request yet` : taskGap(t)))
      : ts.length ? ["everything merged for it is released, but the issue is still open: the rest of it is not built yet, or it only needs closing"]
      : ["nothing on the board works on it yet"];
    return { gap, people: peopleOf(ss, ts), blockers: blockersOf(ss, ts.filter((t) => t.stage === "pr")) };
  };
  const taskDetail = (t) => {
    const ss = taskSlots(t);
    const gap = [taskGap(t), ...(t.stage === "released" ? t.features.filter((n) => item(n).open).map((n) => `#${n} is still open: something else is left for it`) : [])];
    return { gap, people: peopleOf(ss, [t]).concat(t.who && !ss.some((s) => s.who === t.who) && t.stage !== "pr" ? [{ who: short(t.who), slot: "author", cell: "" }] : []), blockers: blockersOf(ss, t.stage === "pr" ? [t] : []) };
  };
  return {
    releasedHidden,
    features: F.map((n) => { const it = item(n); const todoStill = it.open && !it.pr && (it.stage === "released" || it.stage === "merged");
      return { id: `f:${n}`, number: n, title: it.title, url: it.url, stage: todoStill ? "issue" : it.stage, ...(it.version ? { version: it.version } : {}), ...(todoStill ? { shipped: it.stage } : {}), ...(!named.has(n) ? { unowned: true } : {}), ...(it.via ? { via: it.via } : {}), detail: featureDetail(n) }; }),
    tasks: tOrder.map((t) => ({ ...t, who: t.who ? short(t.who) : undefined, features: t.features.map((n) => `f:${n}`), detail: taskDetail(t) })),
    commits: cOrder.map(({ task, by, ...c }) => ({ ...c, tasks: [task], ...(by ? { agent: `a:${by}` } : {}) })),
    agents: [...aPos.keys()].sort((a, b) => mean(aPos.get(a)) - mean(aPos.get(b))).map((a) => ({ id: `a:${a}`, label: short(a), commits: aPos.get(a).length })),
  };
}
/** Branches pushed in the last BRANCH_HOURS with commits main does not have and no open pull request: their newest commits.
 *  Only names shaped "<who>/<N>-…" (the team's convention), newest first, at most BRANCH_MAX of them. */
export const BRANCH_HOURS = 48; export const BRANCH_MAX = 30;
export function branchWork({ pulls, head, now = Date.now() }) { // pulls: open and recently closed (their branches are skipped)
  const withPr = new Set(pulls.map((p) => p.branch).filter(Boolean));
  const since = Math.floor(now / 1000) - BRANCH_HOURS * 3600;
  const refs = tryGit("for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%1f%(committerdate:unix)", "refs/remotes/origin").split("\n")
    .map((l) => l.split("\x1f")).filter(([r, t]) => r && Number(t) >= since).map(([r]) => r.replace(/^origin\//, ""))
    .filter((name) => /^[\w.-]+\/\d{1,5}-/.test(name) && !withPr.has(name)).slice(0, BRANCH_MAX);
  return refs.map((name) => {
    const out = tryGit("log", "--no-merges", "--format=%H%x1f%s%x1f%b%x1e", `${head}..origin/${name}`);
    const commits = out.split("\x1e").map((x) => x.trim()).filter(Boolean).map((x) => { const [sha, subject, body] = x.split("\x1f"); return { sha, subject, body }; });
    return { name, ahead: commits.length, commits: commits.slice(0, MAP_COMMITS) };
  }).filter((b) => b.commits.length);
}
const prCommitCache = new Map();
/** Fetches the open pull requests' commits (cached per head commit) and builds the map. */
async function featureGraph({ rows, pulls, log, item, stageOfSha, token, fetchImpl, now, todo, branches }) {
  const prCommits = new Map();
  for (const p of pulls.slice(0, 40)) {
    const key = `${p.number}@${p.head}`;
    if (!prCommitCache.has(key)) { try { prCommitCache.set(key, (await gh(`/pulls/${p.number}/commits?per_page=100`, token, fetchImpl)).map((c) => ({ sha: c.sha, message: c.commit?.message ?? "" }))); } catch { prCommitCache.set(key, []); } }
    prCommits.set(p.number, prCommitCache.get(key));
  }
  return buildGraph({ rows, pulls, prCommits, log, item, stageOfSha, now, todo, branches });
}
/** For tests: forget the cached board. */
export const resetWorkCache = () => { workCache = undefined; itemCache = new Map(); };

export function text(s) {
  const out = [
    `Orcie dashboard at ${s.at}`,
    ...heatText(s.heat),
    ...workText(s.work),
    `Newest release: ${s.latest ? `${s.latest.version} from ${s.latest.from ?? "?"}, ${s.latest.at}` : "unknown"}`,
    `Release host LATEST: ${s.published ?? "unreachable"}; test server ${s.testServer.url}: ${s.testServer.unreachable ? "unreachable" : s.testServer.version}`,
    `main: ${s.headLine || "unknown"}`,
    `Next: ${s.next}`,
    `Hook gate: ${s.gate.state}${s.gate.why ? ` (${s.gate.why})` : ""}`,
    `Unreleased on main (${s.unreleased.length}):`,
    ...s.unreleased.map((c) => `  ${c.sha} ${c.when.padEnd(14)} ${c.subject}${c.plan ? `  [${c.plan.stage}${c.plan.etaAt ? `, expected ${when(c.plan.etaAt)}` : ""}]` : ""}`),
    `Recent releases:`,
    ...(s.releases ?? []).map((r) => `  ${String(r.version).padEnd(9)} ${when(r.at)}  from ${r.from ?? "?"}  ${r.commits?.length ? `${r.commits.length} commit(s): ${r.commits.map((c) => c.sha).join(" ")}` : ""}`),
    ...(s.autorelease ? [`Autorelease log ${s.autorelease.path} (last written ${s.autorelease.at}):`, ...s.autorelease.lines.map((l) => `  ${l}`)] : []),
    ...s.notes.map((n) => `note: ${n}`),
  ];
  return out.join("\n");
}

function heatText(h) {
  if (!h?.agents?.length) return [];
  return [`Commits per agent (last ${h.days.length} days; quiet = on the board, no commit for ${h.quietHours} h+):`,
    ...h.agents.map((a) => `  ${a.who.padEnd(20)} ${String(a.commits24).padStart(3)} commits, ${String(a.merged24).padStart(2)} merged in 24 h; ${a.commits}/${a.merged} in ${h.days.length} days; last ${a.last ? when(a.last) : "none"}${a.quiet ? "  QUIET" : ""}`), ""];
}

const STAGE_WORDS = { issue: "issue open", pr: "PR open", merged: "on main, not released", released: "released", closed: "closed", unknown: "?" };
const stageWord = (i) => (i.stage === "released" ? `released ${i.version}` : i.via?.length ? `PR ${i.via.map((n) => `#${n}`).join(", ")} open` : STAGE_WORDS[i.stage] ?? i.stage) + (i.open && !i.pr && !i.via?.length && i.stage !== "issue" ? " (issue still open)" : "");
function workText(w) {
  if (!w) return [];
  if (w.error) return [`Work board: ${w.error}`];
  const mark = { on: "on track", risk: "AT RISK", off: "OFF TRACK" };
  return [`Work board (${w.boardUrl}, edited ${when(w.boardAt)}): ${w.counts.on} on track, ${w.counts.risk} at risk, ${w.counts.off} off track`,
    ...w.team.map((t) => `  ${t.who.padEnd(28)} ${mark[t.track.state]}${t.track.why ? ` (${t.track.why})` : ""}\n    Now: ${t.now || "—"}${t.items.length ? `\n    ${t.items.map((i) => `#${i.number} ${stageWord(i)}`).join("; ")}` : ""}${t.next.length ? `\n    Next: ${t.next.join(" | ")}` : ""}`),
    ...(w.unowned.length ? [`Open issues not on the board (${w.unowned.length}): ${w.unowned.map((i) => `#${i.number}`).join(" ")}`] : []),
    ...(w.pulls.some((p) => !p.onBoard) ? [`Open PRs not on the board: ${w.pulls.filter((p) => !p.onBoard).map((p) => `#${p.number} ${p.branch}`).join(", ")}`] : []),
    ""];
}

/** "2026-12-18T07:15:50Z" -> "2026-12-18 07:15 UTC" */
const when = (iso) => (iso ? String(iso).replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d).*$/, "$1 $2 UTC") : "");

/** The page: a shell with the first status embedded; the script below renders it, ticks every second (countdowns and bars)
 *  and re-reads /api/status every 15 s. When a commit that was waiting shows up in a release, its row flies into that release. */
export function html(s) {
  const data = JSON.stringify(s).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, "");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orcie dashboard</title><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1c1c1e;--muted:#6b6b70;--line:#e3e3e8;--soft:#f4f4f7;--ok:#1a7f37;--held:#b42318;--pending:#9a6700;--running:#0b5cad}
@media (prefers-color-scheme:dark){:root{--bg:#151517;--fg:#ececef;--muted:#9b9ba1;--line:#2c2c30;--soft:#1f1f23;--ok:#4ac26b;--held:#ff7b72;--pending:#d4a72c;--running:#58a6ff}}
*{box-sizing:border-box}body{font:15px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--fg);margin:0;padding:24px;max-width:1040px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 10px}.muted{color:var(--muted)}code{font:13px ui-monospace,monospace}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;color:#fff;font-weight:600;font-size:13px;vertical-align:middle}
.b-ok{background:var(--ok)}.b-held{background:var(--held)}.b-pending{background:var(--pending)}.b-running{background:var(--running)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:16px}
.card{border:1px solid var(--line);border-radius:10px;padding:12px}.card b{display:block;font-size:18px}
.pipe{display:flex;align-items:center;gap:0;margin:18px 0 6px;overflow-x:auto}
.step{flex:1;min-width:120px;text-align:center;position:relative;padding-top:30px;font-size:13px}
.step::before{content:"";position:absolute;top:10px;left:50%;width:16px;height:16px;margin-left:-8px;border-radius:50%;background:var(--line)}
.step::after{content:"";position:absolute;top:17px;left:calc(50% + 10px);right:calc(-50% + 10px);height:2px;background:var(--line)}
.step:last-child::after{display:none}.step.on::before{background:var(--running);animation:pulse 1.4s infinite}
.step.done::before{background:var(--ok)}.step.stop::before{background:var(--held)}
@keyframes pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--running) 60%,transparent)}100%{box-shadow:0 0 0 10px transparent}}
.commit{border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:8px 0;transition:transform .8s ease,opacity .8s ease}
.commit .top{display:flex;gap:10px;flex-wrap:wrap;align-items:baseline}.commit .subj{flex:1;min-width:200px}
.bar{height:8px;border-radius:99px;background:var(--soft);margin-top:8px;overflow:hidden;position:relative}
.fill{height:100%;border-radius:99px;background:var(--pending);transition:width 1s linear}
.fill.building{background:repeating-linear-gradient(45deg,var(--running) 0 10px,color-mix(in srgb,var(--running) 70%,#fff) 10px 20px);background-size:28px 28px;animation:stripes 1s linear infinite}
.fill.overdue{background:var(--pending);animation:blink 1.2s ease-in-out infinite}.fill.held{background:var(--held);width:100%!important}
@keyframes stripes{to{background-position:28px 0}}@keyframes blink{50%{opacity:.45}}
.when{font-size:13px}.fly{transform:translateY(40px) scale(.96);opacity:0}
details.rel{border:1px solid var(--line);border-radius:10px;margin:8px 0;padding:8px 12px}details.rel summary{cursor:pointer}
details.rel ul{margin:8px 0 0;padding-left:18px}details.rel li{margin:2px 0}
.new{animation:flash 2.4s ease}@keyframes flash{0%{background:color-mix(in srgb,var(--ok) 35%,transparent)}100%{background:transparent}}
#toast{position:fixed;right:20px;bottom:20px;background:var(--ok);color:#fff;padding:10px 16px;border-radius:10px;font-weight:600;opacity:0;transform:translateY(20px);transition:all .4s}
#toast.show{opacity:1;transform:none}pre{overflow-x:auto;border:1px solid var(--line);border-radius:10px;padding:12px}
table.work{width:100%;border-collapse:collapse;font-size:14px}table.work th{text-align:left;font-weight:600;color:var(--muted);font-size:12px;padding:4px 8px;border-bottom:1px solid var(--line)}
table.work td{vertical-align:top;padding:8px;border-bottom:1px solid var(--line)}table.work td.who{white-space:nowrap;font-weight:600}
.chip{display:inline-flex;gap:6px;align-items:center;border:1px solid var(--line);border-radius:999px;padding:1px 9px;margin:4px 6px 0 0;font-size:12px;text-decoration:none;color:inherit}
.chip i{font-style:normal;width:8px;height:8px;border-radius:50%;background:var(--line)}.s-issue i{background:var(--muted)}.s-pr i{background:var(--running)}.s-merged i{background:var(--pending)}.s-released i{background:var(--ok)}.s-closed i{background:var(--muted)}
.t-on{background:var(--ok)}.t-risk{background:var(--pending)}.t-off{background:var(--held)}.why{display:block;font-size:12px;color:var(--muted);margin-top:2px}
.legend{font-size:12px;margin:6px 0}.legend .chip{margin-top:0}details.more{margin:8px 0}details.more summary{cursor:pointer}details.more li{margin:2px 0}
.fscroll{overflow-x:auto;width:calc(100vw - 48px);border:1px solid var(--line);border-radius:10px;margin-top:8px}.fmap{position:relative;width:max-content;min-width:100%;padding:8px 12px}
.fmap svg{position:absolute;left:0;top:0;pointer-events:none;z-index:0}.fmap path{fill:none;stroke:var(--muted);stroke-opacity:.45;stroke-width:1.3}
.fmap.focus path{stroke-opacity:.08}.fmap.focus path.lit{stroke:var(--running);stroke-opacity:1;stroke-width:2.2}.fmap.focus .node:not(.lit){opacity:.3}
.lane{margin:0 0 36px}.lane:last-child{margin-bottom:4px}.lname{display:inline-block;font-size:12px;font-weight:600;position:sticky;left:0;z-index:2;background:var(--bg);margin-bottom:4px}
.boxes{display:flex;gap:8px;flex:1;justify-content:safe center}
.node{position:relative;z-index:1;flex:none;width:150px;border:1px solid var(--line);border-left:4px solid var(--line);border-radius:8px;padding:6px 8px;background:var(--bg);font-size:12px;line-height:1.35;color:inherit;text-decoration:none;display:flex;flex-direction:column;gap:2px;transition:opacity .2s}
.node .nt{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}.node small{display:block;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.node:hover,.node:focus,.node.lit{border-color:var(--running)}.n-f{background:var(--soft);font-size:13px;width:170px}.n-a{width:110px}.n-c{width:112px;font-size:11.5px}.n-c .nt{-webkit-line-clamp:2}.n-t{width:140px}
.node{cursor:pointer}.node[aria-pressed=true]{outline:2px solid var(--running);outline-offset:1px}
.fdetail{border:1px solid var(--line);border-radius:10px;margin-top:8px;padding:10px 14px;font-size:14px}.fdetail .dh{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}.fdetail .dh b{flex:1;min-width:200px}
.fdetail h3{font-size:13px;margin:10px 0 2px;color:var(--muted)}.fdetail ul{margin:0;padding-left:18px}.fdetail p{margin:4px 0}.fdetail button.chip{background:none;cursor:pointer;font:inherit;font-size:12px}
.fdetail .close{border:0;background:none;color:var(--muted);font-size:20px;cursor:pointer;line-height:1}
.node.s-issue{border-left-color:var(--muted)}.node.s-pr{border-left-color:var(--running)}.node.s-branch{border-left-color:var(--running);border-left-style:dashed}.node.s-merged{border-left-color:var(--pending)}.node.s-released{border-left-color:var(--ok)}
.heat{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px;margin-top:8px}.hcard{border:1px solid var(--line);border-radius:10px;padding:8px 10px;font-size:12px}
.hcard.quiet{border-color:var(--held)}.hcard .hh{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;margin-bottom:4px}.hcard .hh b{font-size:14px}
.hgrid{display:grid;grid-template-columns:34px repeat(24,9px);gap:2px;align-items:center}.hgrid span{font-size:10px;color:var(--muted);line-height:9px}
.hc{width:9px;height:9px;border-radius:2px;background:var(--soft)}.hc.l1{background:#9be9a8}.hc.l2{background:#40c463}.hc.l3{background:#30a14e}.hc.l4{background:#216e39}.hc.m{box-shadow:inset 0 0 0 2px #8250df}.hc.fut{opacity:.25}
.hlegend{display:flex;gap:4px;align-items:center;font-size:11px;margin-top:4px}.hlegend .hc{display:inline-block}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head><body><div id="app"></div><div id="toast" role="status"></div>
<script id="data" type="application/json">${data}</script>
<script>
const $ = (t, a = {}, ...kids) => { const e = document.createElement(t); for (const [k, v] of Object.entries(a)) k === "class" ? e.className = v : e.setAttribute(k, v); for (const c of kids) e.append(c instanceof Node ? c : document.createTextNode(String(c ?? ""))); return e; };
const utc = (iso) => iso ? String(iso).replace(/^(\\d{4}-\\d\\d-\\d\\d)T(\\d\\d:\\d\\d).*$/, "$1 $2 UTC") : "";
const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); const m = Math.floor(s / 60); return m >= 60 ? Math.floor(m / 60) + " h " + (m % 60) + " min" : m ? m + " min " + String(s % 60).padStart(2, "0") + " s" : s + " s"; };
let S = JSON.parse(document.getElementById("data").textContent); let skew = Date.now() - Date.parse(S.at); let seen = new Set(S.unreleased.map((c) => c.sha));
function badge() { return S.running ? ["b-running", "Release running"] : (S.held || S.gate.state === "held") ? ["b-held", "Held"] : S.unreleased.length ? ["b-pending", "Waiting to release"] : ["b-ok", "Up to date"]; }
function pipeline() {
  // Each step lights up while some waiting commit is in it; held shows red at the waiting step; nothing waiting: all done.
  const names = ["Merged to main", "Waiting for the next run", "Building and CI", "Released"];
  const at = new Set(S.unreleased.map((c) => c.plan?.stage === "held" ? -1 : c.plan?.stage === "waiting" ? 1 : 2));
  const cls = (i) => !S.unreleased.length ? "done" : at.has(-1) ? (i === 0 ? "done" : i === 1 ? "stop" : "") : i === 0 ? "done" : at.has(i) ? "on" : "";
  return $("div", { class: "pipe", "aria-label": "release pipeline" }, ...names.map((n, i) => $("div", { class: "step " + cls(i) }, at.has(-1) && i === 1 ? "Held" : n)));
}
function commitRow(c) {
  const p = c.plan || {}; const fill = $("div", { class: "fill " + (p.stage || "") }); const label = $("span", { class: "when muted" });
  const row = $("div", { class: "commit", "data-sha": c.sha }, $("div", { class: "top" }, $("code", {}, c.sha), $("span", { class: "subj" }, c.subject), $("span", { class: "muted" }, c.author + ", " + c.when)), $("div", { class: "bar" }, fill), label);
  row.tick = (now) => {
    if (p.stage === "held") { label.textContent = "Held: " + (S.held ? "a commit says “" + S.held + "”" : S.gate.why); return; }
    const t0 = Date.parse(c.committedAt), ts = Date.parse(p.startAt), te = Date.parse(p.etaAt);
    fill.style.width = Math.min(100, Math.max(3, (now - t0) / (te - t0) * 100)) + "%";
    fill.className = "fill " + (now < ts ? "waiting" : now < te ? "building" : "overdue");
    label.textContent = now < ts ? "Next autorelease run in " + dur(ts - now) + " (" + utc(p.startAt) + "), then about " + S.typicalMin + " min of CI"
      : now < te ? "Building and CI: released in about " + dur(te - now) + " (≈ " + utc(p.etaAt) + ")"
      : "Taking longer than usual (expected " + utc(p.etaAt) + "): CI may have failed or the run was held; see the log";
  };
  return row;
}
const STAGE = { issue: "issue open", pr: "PR open", merged: "on main, not released", released: "released", closed: "closed", unknown: "?" };
const stageText = (i) => (i.stage === "released" ? "released " + i.version : i.via?.length ? "PR " + i.via.map((n) => "#" + n).join(", ") + " open" : STAGE[i.stage] || i.stage)
  + (i.shipped ? " (an earlier part " + (i.shipped === "released" ? "released " + (i.version || "") : "is on main") + ")" : "") + (i.unowned ? ", not on the board" : "");
const chip = (i) => $("a", { class: "chip s-" + i.stage, href: i.url, target: "_blank", rel: "noopener", title: i.title || "" }, $("i", {}), "#" + i.number + " · " + stageText(i));
const SVGNS = "http://www.w3.org/2000/svg";
const CSTAGE = { issue: "planned, no PR yet", branch: "pushed to a branch, no PR yet", pr: "PR open", merged: "on main, not released", released: "released" };
function featureMap(app) {
  // Owner #569: feature → tasks → commits → agents, each box linked to the boxes it belongs to (many-to-many).
  const G = S.work?.graph; app.append($("h2", {}, "Features → tasks → commits → agents"));
  if (!G) { app.append($("p", { class: "muted" }, S.work?.graphError || S.work?.error || "feature map not loaded")); return; }
  app.append($("div", { class: "legend muted" }, "Features are the issues on ", $("a", { href: S.work.boardUrl, target: "_blank", rel: "noopener" }, "board #232"), "; tasks are their pull requests (open, merged, or planned); commits are each pull request\u2019s newest; agents made the commits. " + (G.releasedHidden ? G.releasedHidden + " released feature" + (G.releasedHidden === 1 ? " is" : "s are") + " left off (done). " : "") + "Point at a box to follow its links; click it for the gap, who is on it, and what blocks it. ",
    ...["issue", "pr", "merged", "released"].map((k) => $("span", { class: "chip s-" + k }, $("i", {}), STAGE[k]))));
  const wrap = $("div", { class: "fmap" }); const svg = document.createElementNS(SVGNS, "svg"); wrap.append(svg);
  const box = {}; const byId = {}; const up = {}; const down = {}; const edges = [];
  const link = (a, b) => { if (!box[a] || !box[b]) return; edges.push([a, b]); (down[a] ||= []).push(b); (up[b] ||= []).push(a); };
  const node = (kind, n) => {
    const stage = kind === "a" ? "" : n.stage;
    const kids = kind === "f" ? [$("span", { class: "nt" }, $("b", {}, "#" + n.number), " " + n.title), $("small", {}, stageText(n))]
      : kind === "t" ? [$("span", { class: "nt" }, $("b", {}, n.label), " " + n.title), $("small", {}, (n.who ? n.who + " · " : "") + (n.stage === "released" ? "released " + (n.version || "") : CSTAGE[n.stage] || n.stage))]
      : kind === "c" ? [$("span", { class: "nt" }, $("code", {}, n.label), " " + n.title), $("small", {}, n.stage === "released" ? "released " + (n.version || "") : CSTAGE[n.stage] || n.stage)]
      : [$("b", {}, n.label), $("small", {}, n.commits + " commit" + (n.commits === 1 ? "" : "s") + " shown")];
    const b = $("div", { class: "node n-" + kind + (stage ? " s-" + stage : ""), "data-id": n.id, tabindex: "0", role: "button", "aria-pressed": String(mapSel === n.id), title: (n.title || n.label || "") }, ...kids);
    box[n.id] = b; byId[n.id] = { kind, n }; return b;
  };
  for (const [name, kind, list] of [["Features", "f", G.features], ["Tasks", "t", G.tasks], ["Commits", "c", G.commits], ["Agents", "a", G.agents]]) {
    wrap.append($("div", { class: "lane" }, $("div", { class: "lname muted" }, name + " (" + list.length + ")"), $("div", { class: "boxes" }, ...(list.length ? list.map((n) => node(kind, n)) : [$("span", { class: "muted" }, "none")]))));
  }
  for (const t of G.tasks) for (const f of t.features) link(f, t.id);
  for (const c of G.commits) { for (const t of c.tasks) link(t, c.id); if (c.agent) link(c.id, c.agent); }
  const reach = (id, dir, out) => { for (const x of dir[id] || []) if (!out.has(x)) { out.add(x); reach(x, dir, out); } return out; };
  const light = (id) => {
    const on = id ? new Set([id, ...reach(id, up, new Set()), ...reach(id, down, new Set())]) : null;
    wrap.classList.toggle("focus", Boolean(on));
    for (const [k, b] of Object.entries(box)) b.classList.toggle("lit", Boolean(on?.has(k)));
    for (const p of svg.children) p.classList.toggle("lit", Boolean(on?.has(p.dataset.a) && on.has(p.dataset.b)));
  };
  // Owner #576: a click (or Enter/Space) selects a box: its chain stays lit and the panel below says the gap, who is on it,
  // and what blocks it; the GitHub link is in the panel. A second click on the same box closes it.
  const panel = $("div", { class: "fdetail", "aria-live": "polite" });
  const pick = (k) => { mapSel = mapSel === k ? null : k; for (const [id, b] of Object.entries(box)) b.setAttribute("aria-pressed", String(id === mapSel)); light(mapSel); showDetail(panel, mapSel && byId[mapSel], { up, down, byId, pick }); };
  for (const [k, b] of Object.entries(box)) {
    b.addEventListener("mouseenter", () => light(k)); b.addEventListener("focus", () => light(k)); b.addEventListener("mouseleave", () => light(mapSel)); b.addEventListener("blur", () => light(mapSel));
    b.addEventListener("click", () => pick(k)); b.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(k); } });
  }
  if (mapSel && !byId[mapSel]) mapSel = null;
  const scroll = $("div", { class: "fscroll" }, wrap); app.append(scroll, panel);
  if (mapSel) { light(mapSel); showDetail(panel, byId[mapSel], { up, down, byId, pick }); } else showDetail(panel, null);
  const draw = () => {
    const w = wrap.getBoundingClientRect(); svg.setAttribute("width", wrap.scrollWidth); svg.setAttribute("height", wrap.scrollHeight); svg.replaceChildren();
    for (const [a, b] of edges) {
      const r1 = box[a].getBoundingClientRect(), r2 = box[b].getBoundingClientRect();
      const x1 = r1.left + r1.width / 2 - w.left, y1 = r1.bottom - w.top, x2 = r2.left + r2.width / 2 - w.left, y2 = r2.top - w.top, ym = (y1 + y2) / 2;
      const p = document.createElementNS(SVGNS, "path"); p.setAttribute("d", "M" + x1 + " " + y1 + " C" + x1 + " " + ym + " " + x2 + " " + ym + " " + x2 + " " + y2);
      p.dataset.a = a; p.dataset.b = b; svg.append(p);
    }
  };
  drawMap = draw; requestAnimationFrame(() => { draw(); scroll.scrollLeft = mapScroll ?? (scroll.scrollWidth - scroll.clientWidth) / 2; scroll.addEventListener("scroll", () => { mapScroll = scroll.scrollLeft; }); });
}
let drawMap = () => {}; let mapScroll = null; let mapSel = null; window.addEventListener("resize", () => drawMap());
const KIND = { f: "Feature", t: "Task", c: "Commit", a: "Agent" };
function showDetail(panel, sel, ctx) {
  if (!sel) { panel.replaceChildren($("p", { class: "muted" }, "Click a box to see what is left, who is on it, and what blocks it.")); return; }
  const { kind, n } = sel; const { up, down, byId, pick } = ctx;
  const list = (items, empty) => items.length ? $("ul", {}, ...items.map((x) => $("li", {}, ...[].concat(x)))) : $("p", { class: "muted" }, empty);
  const rel = (ids) => ids.filter((id) => byId[id]).map((id) => { const r = byId[id]; const c = $("button", { type: "button", class: "chip s-" + (r.n.stage || "") }, $("i", {}), (r.kind === "f" ? "#" + r.n.number : r.n.label) + (r.n.title ? " · " + String(r.n.title).slice(0, 50) : "")); c.addEventListener("click", () => pick(id)); return c; });
  const name = kind === "f" ? "#" + n.number + " " + n.title : kind === "a" ? n.label : n.label + " " + (n.title || "");
  const stage = kind === "a" ? "" : kind === "f" ? stageText(n) : n.stage === "released" ? "released " + (n.version || "") : CSTAGE[n.stage] || n.stage;
  const head = $("div", { class: "dh" }, $("span", { class: "muted" }, KIND[kind]), $("b", {}, name), stage ? $("span", { class: "chip s-" + n.stage }, $("i", {}), stage) : "",
    n.url ? $("a", { href: n.url, target: "_blank", rel: "noopener" }, "Open on GitHub ↗") : "", $("button", { type: "button", class: "close", "aria-label": "close" }, "×"));
  head.lastChild.addEventListener("click", () => pick(mapSel));
  const out = [head]; const d = n.detail;
  const held = (S.held || S.gate?.state === "held") && n.stage === "merged" ? ["releases are held: " + (S.held ? "a commit says “" + S.held + "”" : S.gate.why || "hook gate held")] : [];
  if (d) {
    out.push($("h3", {}, "Gap"), list(d.gap, "nothing left"));
    out.push($("h3", {}, "Who is on it"), list(d.people.map((p) => [$("b", {}, p.who), " (" + p.slot + ")" + (p.cell ? ": " + p.cell : "")]), "nobody on the board"));
    out.push($("h3", {}, "Blocking"), list([...d.blockers, ...held], "nothing blocking that the board or GitHub shows"));
  } else if (kind === "c") {
    const ag = n.agent && byId[n.agent];
    out.push($("p", {}, "By " + (ag ? ag.n.label : "unknown agent") + " · " + stage + "."), ...(held.length ? [$("h3", {}, "Blocking"), list(held, "")] : []));
  } else if (kind === "a") {
    const row = S.work?.team?.find((t) => t.who.replace(/^automapal-(orcie-)?/, "") === n.label);
    out.push($("h3", {}, "On the board"), row ? list([[$("b", {}, "Now: "), row.now || "—", row.track ? " · " + ({ on: "on track", risk: "at risk", off: "off track" }[row.track.state]) + (row.track.why ? " (" + row.track.why + ")" : "") : ""], ...row.next.map((x) => [$("b", {}, "Next: "), x])], "") : $("p", { class: "muted" }, "not on board #232"));
  }
  const ups = rel(up[n.id] || []), downs = rel(down[n.id] || []);
  if (ups.length) out.push($("h3", {}, kind === "t" ? "For features" : kind === "c" ? "Task" : "Commits"), $("div", {}, ...ups));
  if (downs.length) out.push($("h3", {}, kind === "f" ? "Tasks" : kind === "t" ? "Commits" : "Agent"), $("div", {}, ...downs));
  panel.replaceChildren(...out);
}
function heatmap(app) {
  // Owner #584: commits per agent like a git repository's commit heatmap. Rows are days (UTC), columns hours.
  const H = S.heat; app.append($("h2", {}, "Commits per agent (last " + (H?.days?.length ?? 7) + " days, UTC)"));
  if (!H?.agents?.length) { app.append($("p", { class: "muted" }, "no commits found")); return; }
  const lv = (n) => !n ? "" : n * 4 <= H.max ? " l1" : n * 2 <= H.max ? " l2" : n * 4 <= H.max * 3 ? " l3" : " l4";
  app.append($("div", { class: "muted", style: "font-size:12px" }, "Each square is one hour; darker is more commits on any branch (busiest hour: " + H.max + "). A red card is on the board but has no commit for " + H.quietHours + " h or more."),
    $("div", { class: "muted hlegend" }, "Less", ...["", " l1", " l2", " l3", " l4"].map((l) => $("i", { class: "hc" + l })), "More", $("span", { style: "width:12px" }), $("i", { class: "hc m" }), "a pull request merged that hour"));
  const now = Date.now() - skew; const ago = (iso) => iso ? dur(now - Date.parse(iso)).replace(/ \\d+ s$/, "") + " ago" : "none in " + H.days.length + " days";
  const wrap = $("div", { class: "heat" }); const rest = $("div", { class: "heat" });
  for (const a of H.agents) {
    const into = a.onBoard || a.commits24 || a.merged24 ? wrap : rest;
    const g = $("div", { class: "hgrid" }, $("span", {}, ""), ...Array.from({ length: 24 }, (_, h) => $("span", {}, h % 6 ? "" : String(h))));
    H.days.forEach((d, i) => {
      g.append($("span", {}, d.slice(5)));
      for (let h = 0; h < 24; h++) { const n = a.grid[i][h], m = a.merges[i][h]; const fut = Date.parse(d + "T" + String(h).padStart(2, "0") + ":00:00Z") > now;
        g.append($("i", { class: "hc" + lv(n) + (m ? " m" : "") + (fut ? " fut" : ""), title: d + " " + String(h).padStart(2, "0") + ":00 UTC: " + n + " commit" + (n === 1 ? "" : "s") + (m ? ", " + m + " merged" : "") })); }
    });
    into.append($("div", { class: "hcard" + (a.quiet ? " quiet" : "") },
      $("div", { class: "hh" }, $("b", {}, a.who), $("span", { class: "muted" }, a.commits24 + " commits, " + a.merged24 + " merged in 24 h · " + a.commits + " / " + a.merged + " in " + H.days.length + " days"),
        a.quiet ? $("span", { class: "badge b-held" }, "quiet") : ""),
      $("div", { class: "muted" }, "Last commit " + ago(a.last) + (a.onBoard ? "" : " · not on the board")), g));
  }
  app.append(wrap);
  if (rest.children.length) app.append($("details", { class: "more" }, $("summary", {}, "Not on the board and no commit in 24 h (" + rest.children.length + ")"), rest));
}
function workBoard(app) {
  // Who works on what (the pinned board issue), whether it is on track, and where each item is: issue → PR → main → release.
  const W = S.work; app.append($("h2", {}, "Who is on what"));
  if (!W || W.error) { app.append($("p", { class: "muted" }, W?.error || "work board not loaded")); return; }
  const T = { on: "On track", risk: "At risk", off: "Off track" };
  app.append($("div", { class: "muted" }, "From ", $("a", { href: W.boardUrl, target: "_blank", rel: "noopener" }, "board #232"), ", edited " + utc(W.boardAt) + " · " + W.counts.on + " on track, " + W.counts.risk + " at risk, " + W.counts.off + " off track"),
    $("div", { class: "legend muted" }, ...["issue", "pr", "merged", "released"].map((k) => $("span", { class: "chip s-" + k }, $("i", {}), STAGE[k]))));
  const tb = $("tbody", {}, ...W.team.map((t) => $("tr", {},
    $("td", { class: "who" }, t.who.replace(/^automapal-/, "")),
    $("td", {}, $("span", { class: "badge t-" + t.track.state }, T[t.track.state]), t.track.why ? $("span", { class: "why" }, t.track.why) : ""),
    $("td", {}, t.now || $("span", { class: "muted" }, "—"), $("div", {}, ...t.items.map(chip))),
    $("td", {}, ...(t.next.length ? t.next.map((n) => $("div", { class: "muted" }, n)) : [$("span", { class: "muted" }, "—")]), $("div", {}, ...t.nextItems.filter((i) => i.stage !== "issue").map(chip))))));
  app.append($("table", { class: "work" }, $("thead", {}, $("tr", {}, ...["Who", "Status", "Now", "Next"].map((h) => $("th", {}, h)))), tb));
  const loose = W.pulls.filter((p) => !p.onBoard);
  if (loose.length) app.append($("details", { class: "more" }, $("summary", {}, "Open pull requests not on the board (" + loose.length + ")"), $("ul", {}, ...loose.map((p) => $("li", {}, $("a", { href: p.url, target: "_blank", rel: "noopener" }, "#" + p.number), " " + p.title + " ", $("code", {}, p.branch || ""), $("span", { class: "muted" }, " · " + (p.by || "?") + " · updated " + utc(p.updatedAt)))))));
  if (W.unowned.length) app.append($("details", { class: "more" }, $("summary", {}, "Open issues nobody has (" + W.unowned.length + ")"), $("ul", {}, ...W.unowned.map((i) => $("li", {}, $("a", { href: i.url, target: "_blank", rel: "noopener" }, "#" + i.number), " " + i.title, $("span", { class: "muted" }, " · updated " + utc(i.updatedAt)))))));
}
function render() {
  const app = document.getElementById("app"); app.replaceChildren(); const [bc, bt] = badge();
  app.append($("h1", {}, "Orcie dashboard"), $("div", { class: "muted" }, "Updated " + utc(S.at) + " · live: re-reads every 15 s"));
  heatmap(app);
  featureMap(app);
  workBoard(app);
  app.append($("h2", {}, "Release pipeline ", $("span", { class: "badge " + bc }, bt)), $("p", {}, $("b", {}, "Next: "), S.next), pipeline());
  const card = (k, v, sub) => $("div", { class: "card" }, $("span", { class: "muted" }, k), $("b", {}, v), $("span", { class: "muted" }, sub || ""));
  app.append($("div", { class: "grid" }, card("Newest release", S.latest?.version ?? "unknown", S.latest ? "from " + S.latest.from + ", " + utc(S.latest.at) : ""), card("Release host (install.sh)", S.published ?? "unreachable"), card("Test server", S.testServer.unreachable ? "unreachable" : S.testServer.version, S.testServer.url), card("Hook gate", S.gate.state, S.gate.why)));
  app.append($("h2", {}, "On its way: on main, not released yet (" + S.unreleased.length + ")"));
  const rows = S.unreleased.map(commitRow); if (!rows.length) app.append($("p", { class: "muted" }, "Nothing waiting. Everything on main is in " + (S.latest?.version ?? "the newest release") + ".")); app.append(...rows);
  app.append($("h2", {}, "Releases and the commits they brought"));
  S.releases.forEach((r, i) => { const d = $("details", { class: "rel", "data-v": r.version }, $("summary", {}, $("b", {}, r.version), "  " + utc(r.at) + " · from ", $("code", {}, r.from || "?"), " · " + (r.commits?.length ? r.commits.length + " commit" + (r.commits.length === 1 ? "" : "s") : "commits not shown")), $("ul", {}, ...(r.commits || []).map((c) => $("li", { "data-sha": c.sha }, $("code", {}, c.sha), " " + c.subject, $("span", { class: "muted" }, " · " + c.author))))); if (i === 0) d.open = true; app.append(d); });
  if (S.running) app.append($("p", {}, $("b", {}, "Running on this Mac: "), "pid " + S.running.pid + " since " + utc(S.running.since)));
  if (S.autorelease) app.append($("h2", {}, "Autorelease log"), $("div", { class: "muted" }, S.autorelease.path + ", last written " + utc(S.autorelease.at)), $("pre", {}, $("code", {}, S.autorelease.lines.join("\\n"))));
  for (const n of S.notes) app.append($("p", { class: "muted" }, "Note: " + n));
  tick();
}
function tick() { const now = Date.now() - skew; for (const r of document.querySelectorAll(".commit")) r.tick?.(now); }
function toast(msg) { const t = document.getElementById("toast"); t.textContent = msg; t.classList.add("show"); setTimeout(() => t.classList.remove("show"), 5000); }
async function poll() {
  try {
    const next = await (await fetch("/api/status", { cache: "no-store" })).json();
    const shipped = next.releases.flatMap((r) => (r.commits || []).filter((c) => seen.has(c.sha)).map((c) => ({ sha: c.sha, v: r.version })));
    for (const x of shipped) document.querySelector('.commit[data-sha="' + x.sha + '"]')?.classList.add("fly");
    setTimeout(() => {
      S = next; skew = Date.now() - Date.parse(S.at); seen = new Set(S.unreleased.map((c) => c.sha)); render();
      for (const x of shipped) { document.querySelector('details.rel[data-v="' + x.v + '"]')?.setAttribute("open", ""); document.querySelector('li[data-sha="' + x.sha + '"]')?.classList.add("new"); }
      if (shipped.length) toast("Released " + shipped[0].v + ": " + shipped.length + " commit" + (shipped.length === 1 ? "" : "s") + " shipped");
    }, shipped.length ? 800 : 0);
  } catch { /* keep the last view */ }
}
render(); setInterval(tick, 1000); setInterval(poll, 15000);
</script></body></html>`;
}

async function main() {
  const argv = process.argv.slice(2);
  const fetchGit = !argv.includes("--no-fetch");
  if (argv.includes("--once")) {
    const s = await collect({ fetchGit });
    console.log(argv.includes("--json") ? JSON.stringify(s, null, 2) : text(s));
    process.exit(0); // don't wait for idle keep-alive sockets
    return;
  }
  const port = Number(argv.find((a) => a.startsWith("--port="))?.slice(7) ?? 7795);
  let cache; let cacheAt = 0;
  const server = createServer(async (req, res) => {
    try {
      if (Date.now() - cacheAt > 20_000) { cache = await collect({ fetchGit }); cacheAt = Date.now(); }
      if (req.url === "/api/status") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(cache)); return; }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html(cache));
    } catch (e) { res.writeHead(500, { "content-type": "text/plain" }); res.end(String(e?.message ?? e)); }
  });
  server.listen(port, "127.0.0.1", () => console.log(`Orcie dashboard (team work + releases): http://127.0.0.1:${port}/  (JSON at /api/status; Ctrl-C to stop)`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
