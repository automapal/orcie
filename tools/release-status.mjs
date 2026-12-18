#!/usr/bin/env node
// Release status for local development (owner, 2026-12-18: "how do we see release status? ... build it for local development").
// [automapal-orcie-lead]
//
//   npm run release:status                 a page on http://127.0.0.1:7795 that refreshes itself every 30 s
//   npm run release:status -- --once       the same, once, as text in the terminal
//   options: --port=N (default 7795; 7790 is Orcie's external-agent port), --no-fetch (don't `git fetch` first), --json (with --once)
//   env: ORCIE_TEST_SSH (e.g. steven@10.0.0.46: the test server's version is read with `ssh … orcie version`; it listens on
//        127.0.0.1 only, so HTTP can't reach it), ORCIE_TEST_SERVER (HTTP fallback when ORCIE_TEST_SSH is unset, default
//        http://10.0.0.46:8088), ORCIE_AUTORELEASE_LOG (the autorelease log; its last lines are shown), GH_TOKEN or GITHUB_TOKEN
//        (optional, raises GitHub's rate limit)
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

  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  let releases = [];
  try {
    const list = JSON.parse(await getText(REL_API, 8000, { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) }));
    releases = list.map((r) => ({ version: r.tag_name.replace(/^v/, ""), at: r.published_at, from: builtFrom(r.body) }));
  } catch (e) { notes.push(`releases list unavailable (${e.message})`); }
  const latest = releases[0];

  // Commits on main after the newest release's source commit.
  let unreleased = []; let held; let gate = { state: "unknown" };
  const base = latest?.from ? tryGit("rev-parse", "-q", "--verify", `${latest.from}^{commit}`) : "";
  if (head && base) {
    const range = `${base}..${head}`;
    unreleased = tryGit("log", "--format=%h%x09%an%x09%cr%x09%s", range).split("\n").filter(Boolean)
      .map((l) => { const [sha, author, when, ...s] = l.split("\t"); return { sha, author, when, subject: s.join("\t") }; });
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

  return { at: new Date().toISOString(), head, headLine, latest, releases, unreleased, held, gate, published, testServer, autorelease, running, next, notes };
}

function isAncestor(a, b) {
  try { execFileSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: ROOT, stdio: "ignore" }); return true; } catch { return false; }
}

export function text(s) {
  const out = [
    `Release status at ${s.at}`,
    `Newest release: ${s.latest ? `${s.latest.version} from ${s.latest.from ?? "?"}, ${s.latest.at}` : "unknown"}`,
    `Release host LATEST: ${s.published ?? "unreachable"}; test server ${s.testServer.url}: ${s.testServer.unreachable ? "unreachable" : s.testServer.version}`,
    `main: ${s.headLine || "unknown"}`,
    `Next: ${s.next}`,
    `Hook gate: ${s.gate.state}${s.gate.why ? ` (${s.gate.why})` : ""}`,
    `Unreleased on main (${s.unreleased.length}):`,
    ...s.unreleased.map((c) => `  ${c.sha} ${c.when.padEnd(14)} ${c.subject}`),
    ...(s.autorelease ? [`Autorelease log ${s.autorelease.path} (last written ${s.autorelease.at}):`, ...s.autorelease.lines.map((l) => `  ${l}`)] : []),
    ...s.notes.map((n) => `note: ${n}`),
  ];
  return out.join("\n");
}

/** "2026-12-18T07:15:50Z" -> "2026-12-18 07:15 UTC" */
const when = (iso) => (iso ? String(iso).replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d).*$/, "$1 $2 UTC") : "");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function html(s) {
  const badge = s.running ? ["running", "Release running"] : s.held || s.gate.state === "held" ? ["held", "Held"] : s.unreleased.length ? ["pending", "Waiting to release"] : ["ok", "Up to date"];
  const rows = (xs, f) => xs.map(f).join("") || `<tr><td colspan="4" class="muted">none</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="30"><title>Orcie release status</title><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1c1c1e;--muted:#6b6b70;--line:#e3e3e8;--ok:#1a7f37;--held:#b42318;--pending:#9a6700;--running:#0b5cad}
@media (prefers-color-scheme:dark){:root{--bg:#151517;--fg:#ececef;--muted:#9b9ba1;--line:#2c2c30;--ok:#4ac26b;--held:#ff7b72;--pending:#d4a72c;--running:#58a6ff}}
body{font:15px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--fg);margin:0;padding:24px;max-width:1000px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px}.muted{color:var(--muted)}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;color:#fff;font-weight:600;font-size:13px}
.ok{background:var(--ok)}.held{background:var(--held)}.pending{background:var(--pending)}.running{background:var(--running)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:16px}
.card{border:1px solid var(--line);border-radius:10px;padding:12px}.card b{display:block;font-size:18px}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
code{font:13px ui-monospace,monospace}pre{overflow-x:auto;border:1px solid var(--line);border-radius:10px;padding:12px}</style></head><body>
<h1>Orcie release status <span class="badge ${badge[0]}">${badge[1]}</span></h1>
<div class="muted">Updated ${esc(when(s.at))}, refreshes every 30 s</div>
<p><b>Next:</b> ${esc(s.next)}</p>
<div class="grid">
<div class="card"><span class="muted">Newest release</span><b>${esc(s.latest?.version ?? "unknown")}</b><span class="muted">from <code>${esc(s.latest?.from)}</code>, ${esc(when(s.latest?.at))}</span></div>
<div class="card"><span class="muted">Release host (install.sh)</span><b>${esc(s.published ?? "unreachable")}</b></div>
<div class="card"><span class="muted">Test server</span><b>${esc(s.testServer.unreachable ? "unreachable" : s.testServer.version)}</b><span class="muted">${esc(s.testServer.url)}</span></div>
<div class="card"><span class="muted">Hook gate</span><b>${esc(s.gate.state)}</b><span class="muted">${esc(s.gate.why)}</span></div>
</div>
<h2>On main, not released yet (${s.unreleased.length})</h2>
<table><tr><th>Commit</th><th>When</th><th>Author</th><th>Subject</th></tr>${rows(s.unreleased, (c) => `<tr><td><code>${esc(c.sha)}</code></td><td>${esc(c.when)}</td><td>${esc(c.author)}</td><td>${esc(c.subject)}</td></tr>`)}</table>
<h2>Recent releases</h2>
<table><tr><th>Version</th><th>Published</th><th>Built from</th></tr>${rows(s.releases, (r) => `<tr><td>${esc(r.version)}</td><td>${esc(when(r.at))}</td><td><code>${esc(r.from)}</code></td></tr>`)}</table>
${s.held ? `<p><b>Hold:</b> ${esc(s.held)}</p>` : ""}${s.running ? `<p><b>Running:</b> pid ${esc(s.running.pid)} since ${esc(s.running.since)}</p>` : ""}
${s.autorelease ? `<h2>Autorelease log</h2><div class="muted"><code>${esc(s.autorelease.path)}</code>, last written ${esc(when(s.autorelease.at))}</div><pre><code>${esc(s.autorelease.lines.join("\n"))}</code></pre>` : ""}
${s.notes.map((n) => `<p class="muted">Note: ${esc(n)}</p>`).join("")}
</body></html>`;
}

async function main() {
  const argv = process.argv.slice(2);
  const fetchGit = !argv.includes("--no-fetch");
  if (argv.includes("--once")) {
    const s = await collect({ fetchGit });
    console.log(argv.includes("--json") ? JSON.stringify(s, null, 2) : text(s));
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
  server.listen(port, "127.0.0.1", () => console.log(`Release status: http://127.0.0.1:${port}/  (JSON at /api/status; Ctrl-C to stop)`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
