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

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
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
  if (fetchGit) { try { git("fetch", "-q", "origin", "main"); } catch { notes.push("git fetch failed; showing the last fetched main"); } }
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

  return { at: new Date(now).toISOString(), head, headLine, latest, releases, unreleased, held, gate, published, testServer, autorelease, running, next, notes, typicalMin, schedule: SCHEDULE, work };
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
  state: x.state, pr: Boolean(x.pull_request || x.head), updatedAt: x.updated_at, url: x.html_url, branch: x.head?.ref });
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
  const open = (await gh("/issues?state=open&per_page=100&sort=updated", token, fetchImpl)).map(itemOf);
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
  const item = (n) => { const it = byNum.get(n); const via = it && !it.pr && it.state === "open" ? openPrs(n) : []; return { number: n, title: it?.title ?? "", by: it?.by, pr: it?.pr ?? false, open: it?.state === "open", url: it?.url ?? `${REPO_WEB}/issues/${n}`, ...(via.length ? { stage: "pr", via } : stageOf(it, { shas: commitsNaming(n, log), releases, unreleased, inRelease })) }; };
  const team = rows.map((r) => {
    const prs = pullsFor(r.now, pulls);
    return { who: r.who, now: r.now, next: r.next, items: dedupe(refsOf(r.now).filter((n) => n !== BOARD_ISSUE).map(item), prs), nextItems: r.next.flatMap(refsOf).map(item), track: trackOf(r, { now, boardAt: board.updated_at, prs }) };
  });
  const onBoard = new Set(named);
  const unowned = open.filter((i) => !i.pr && i.number !== BOARD_ISSUE && !onBoard.has(i.number)).map((i) => ({ number: i.number, title: i.title, url: i.url, updatedAt: i.updatedAt }));
  const work = { boardUrl: `${REPO_WEB}/issues/${BOARD_ISSUE}`, boardAt: board.updated_at, team, unowned,
    pulls: pulls.map((p) => ({ number: p.number, title: p.title, by: p.by, branch: p.branch, url: p.url, updatedAt: p.updatedAt, onBoard: rows.some((r) => pullsFor([r.now, ...r.next].join(" "), [p]).length > 0) })),
    counts: { on: team.filter((t) => t.track.state === "on").length, risk: team.filter((t) => t.track.state === "risk").length, off: team.filter((t) => t.track.state === "off").length } };
  workCache = { at: now, work };
  return work;
}
/** A row's items plus its pull requests that no item already shows (as an issue's PR). */
function dedupe(items, prs) {
  const shown = new Set(items.flatMap((i) => [i.number, ...(i.via ?? [])]));
  return [...items, ...prs.filter((p) => !shown.has(p.number)).map((p) => ({ number: p.number, title: p.title, by: p.by, pr: true, open: true, url: p.url, stage: "pr" }))];
}
/** For tests: forget the cached board. */
export const resetWorkCache = () => { workCache = undefined; itemCache = new Map(); };

export function text(s) {
  const out = [
    `Orcie dashboard at ${s.at}`,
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
const stageText = (i) => i.stage === "released" ? "released " + i.version : i.via?.length ? "PR " + i.via.map((n) => "#" + n).join(", ") + " open" : STAGE[i.stage] || i.stage;
const chip = (i) => $("a", { class: "chip s-" + i.stage, href: i.url, target: "_blank", rel: "noopener", title: i.title || "" }, $("i", {}), "#" + i.number + " · " + stageText(i));
function workBoard(app) {
  // Who works on what (the pinned board issue), whether it is on track, and where each item is: issue → PR → main → release.
  const W = S.work; app.append($("h2", {}, "Team work"));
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
