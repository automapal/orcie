#!/usr/bin/env node
// D92 step 3 (Author: automapal-frontend-dev): the scan before the repo is published from a fresh history. It looks for secrets,
// hostnames and IP addresses, and personal identifiers in two places:
//   - the tree (what the fresh history would publish): every tracked file at <ref>, with file:line;
//   - the full history (every blob reachable from any ref, plus commit authors and messages): what was ever in the repo,
//     so step 4 knows which keys to rotate even though the fresh history won't carry them.
// Values are always masked in the report (first 4 characters and the length; an email shows only its domain), so the report
// itself can be shared. Known test fixtures and public values are allowed in tools/publish-scan.allow (one regex per line,
// matched against "path<TAB>value"); every allowed hit is still counted, so nothing disappears silently.
//
//   node tools/publish-scan.mjs [--ref HEAD] [--tree-only | --history-only] [--out report.md] [--json]
// Exit status: 0 when no high finding is left after the allow list, 1 otherwise, 2 on a usage error.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const ref = opt("--ref", "HEAD");
const treeOnly = args.includes("--tree-only"), historyOnly = args.includes("--history-only");
const out = opt("--out", undefined), asJson = args.includes("--json");
if (treeOnly && historyOnly) { console.error("--tree-only and --history-only exclude each other"); process.exit(2); }

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 30 });

/** severity: high (must be gone or rotated before publishing), medium (look at it), low (usually fine; listed for the record). */
const RULES = [
  // Secrets: the patterns check-content.sh refuses, plus the cloud and provider keys this project uses.
  { id: "private-key", sev: "high", re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g },
  { id: "github-token", sev: "high", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/g },
  { id: "anthropic-key", sev: "high", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: "openai-key", sev: "high", re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g },
  { id: "openrouter-key", sev: "high", re: /\bsk-or-v1-[A-Za-z0-9]{32,}/g },
  { id: "google-oauth-secret", sev: "high", re: /\bGOCSPX-[A-Za-z0-9_-]{20,}/g },
  { id: "google-api-key", sev: "high", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: "aws-key", sev: "high", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: "slack-token", sev: "high", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { id: "jwt", sev: "medium", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { id: "assigned-secret", sev: "medium", re: /\b(?:password|passwd|secret|api[_-]?key|token)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/gi },
  // Hosts and addresses.
  { id: "public-ipv4", sev: "high", re: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![.\d])/g, keep: (v) => ipKind(v) === "public" },
  { id: "private-ipv4", sev: "low", re: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![.\d])/g, keep: (v) => ipKind(v) === "private" },
  { id: "tailnet-name", sev: "medium", re: /\b[a-z0-9-]+\.(?:tail|ts-)[a-z0-9-]*\.ts\.net\b/gi },
  // A name under a private suffix, as a hostname (not code like `os.home` or `x.internal(`): 3+ characters before the dot.
  { id: "internal-host", sev: "medium", re: /(?<![\w.])[a-z0-9][a-z0-9-]{2,}(?:\.[a-z0-9-]+)*\.(?:local|lan|internal|corp)(?![\w(.-])/gi },
  // People.
  { id: "email", sev: "medium", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, keep: (v) => !/@(?:(?:[a-z0-9-]+\.)*example(?:\.(?:com|org|net))?|(?:[a-z0-9-]+\.)*(?:test|invalid|localhost)|anthropic\.com|users\.noreply\.github\.com)$/i.test(v) },
  { id: "home-path", sev: "medium", re: /(?:\/Users\/|\/home\/|C:\\\\Users\\\\)[A-Za-z0-9._-]+/g, keep: (v) => !/\/(?:node|runner|user|me|you|example|alice|bob|orcie)$/i.test(v) },
];

/** public, private or other (loopback, link-local, documentation, broadcast, not an address at all, version-like). */
function ipKind(v) {
  const p = v.split(".").map(Number);
  if (p.some((n) => n > 255) || p.length !== 4) return "other";
  const [a, b, c] = p;
  if (a === 0 || a === 127 || a >= 224 || (a === 169 && b === 254)) return "other";
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return "other"; // RFC 5737
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return "private"; // incl. CGNAT (Tailscale)
  if (p.every((n) => n < 10)) return "other"; // 1.2.3.4-style versions
  return "public";
}

/** A value that reads as a placeholder: a fixture word, a long run of one character, or low character variety. */
export function looksFake(v) {
  if (/(?:test|fake|dummy|example|sample|placeholder|redact|xxxx|0000|1234|abcd|secret|not-?real|live-?token|canary|leak)/i.test(v)) return true;
  if (/(.)\1{5,}/.test(v)) return true;
  const body = v.replace(/^(?:sk-(?:ant-|proj-|or-v1-)?|gh[pousr]_|github_pat_|GOCSPX-|AIza|AKIA|xox[baprs]-)/, "");
  return body.length >= 16 && new Set(body).size < 10;
}
/** A short, one-way id for a value, so the same value can be followed across places without being shown. */
const fp = (v) => createHash("sha256").update(v).digest("hex").slice(0, 8);
/** The report never holds a value: an email shows its domain, anything else its first 4 characters and length. */
function mask(id, v) {
  if (id === "email") return `***@${v.split("@")[1]}`;
  if (id === "private-key") return v;
  if (id.endsWith("ipv4")) return `${v.split(".")[0]}.x.x.x`;
  return `${v.slice(0, 4)}… (${v.length})`;
}

const allow = (() => { try { return readFileSync(new URL("./publish-scan.allow", import.meta.url), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => new RegExp(l)); } catch { return []; } })();
const allowed = (path, value) => allow.some((r) => r.test(`${path}\t${value}`));

const findings = []; // {where, scope, id, sev, value, line?, allowed}
function scanText(text, where, scope) {
  if (text.includes("\u0000")) return; // binary
  const lines = text.split("\n");
  for (const r of RULES) {
    r.re.lastIndex = 0;
    for (const m of text.matchAll(r.re)) {
      const v = m[0];
      if (r.keep && !r.keep(v)) continue;
      const line = text.slice(0, m.index).split("\n").length;
      findings.push({ where, scope, id: r.id, sev: r.sev, value: v, line, allowed: allowed(where, v), context: (lines[line - 1] ?? "").length });
    }
  }
}

/** Reads many blobs through one `git cat-file --batch`. */
async function readBlobs(shas, onBlob) {
  const p = spawn("git", ["cat-file", "--batch"], { stdio: ["pipe", "pipe", "inherit"] });
  let buf = Buffer.alloc(0), i = 0;
  const done = new Promise((ok, bad) => { p.on("close", ok); p.on("error", bad); });
  p.stdout.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const nl = buf.indexOf(10);
      if (nl < 0) return;
      const [sha, type, size] = buf.subarray(0, nl).toString().split(" ");
      if (type === "missing") { buf = buf.subarray(nl + 1); i++; continue; }
      const n = Number(size);
      if (buf.length < nl + 1 + n + 1) return;
      onBlob(sha, buf.subarray(nl + 1, nl + 1 + n));
      buf = buf.subarray(nl + 1 + n + 1); i++;
    }
  });
  p.stdin.end(shas.join("\n") + "\n");
  await done;
}

const MAX_BLOB = 2 * 1024 * 1024;
if (!historyOnly) {
  // The tree at <ref>: the files a fresh history would publish.
  const entries = git("ls-tree", "-r", "-l", ref).split("\n").filter(Boolean).map((l) => { const [meta, path] = l.split("\t"); const [, type, sha, size] = meta.split(/\s+/); return { type, sha, size: Number(size), path }; })
    .filter((e) => e.type === "blob" && e.size <= MAX_BLOB);
  const byBlob = new Map();
  for (const e of entries) byBlob.set(e.sha, [...(byBlob.get(e.sha) ?? []), e.path]);
  await readBlobs([...byBlob.keys()], (sha, b) => { for (const path of byBlob.get(sha)) scanText(b.toString("utf8"), path, "tree"); });
}
if (!treeOnly) {
  // Every blob any ref ever reached, once, under the first path it was seen at; blobs also in the tree are skipped (above).
  const inTree = new Set(historyOnly ? [] : git("ls-tree", "-r", ref).split("\n").filter(Boolean).map((l) => l.split(/\s+/)[2]));
  const objs = new Map();
  for (const l of git("rev-list", "--all", "--objects").split("\n")) {
    const sp = l.indexOf(" ");
    if (sp < 0) continue;
    const sha = l.slice(0, sp), path = l.slice(sp + 1);
    if (!objs.has(sha) && !inTree.has(sha)) objs.set(sha, path);
  }
  const sizes = new Map(git("cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)", "--batch-all-objects").split("\n").filter(Boolean).map((l) => { const [s, t, n] = l.split(" "); return [s, { t, n: Number(n) }]; }));
  const blobs = [...objs.keys()].filter((s) => sizes.get(s)?.t === "blob" && sizes.get(s).n <= MAX_BLOB);
  await readBlobs(blobs, (sha, b) => scanText(b.toString("utf8"), `${objs.get(sha)} @${sha.slice(0, 10)}`, "history"));
  // Commit metadata: authors, committers and messages (dropped by a fresh history, but they show who and what leaked).
  const log = git("log", "--all", "--format=%H%x1f%an <%ae>%x1f%cn <%ce>%x1f%B%x1e");
  for (const rec of log.split("\x1e")) {
    const [h, a, c, body] = rec.replace(/^\n/, "").split("\x1f");
    if (!h) continue;
    scanText(`${a}\n${c}\n${body ?? ""}`, `commit ${h.slice(0, 10)}`, "commits");
  }
}

// Report: one entry per distinct value of a rule (by its fingerprint, never the value), with where it is. A secret-shaped value
// that reads as a placeholder is a fixture: counted and listed apart, and it doesn't fail the scan.
const order = { high: 0, medium: 1, low: 2 };
const byValue = new Map();
for (const f of findings) {
  const k = `${f.id}\t${f.value}`;
  const e = byValue.get(k) ?? { id: f.id, sev: f.sev, fp: fp(f.value), masked: mask(f.id, f.value), fake: /key|token|secret|jwt/.test(f.id) && looksFake(f.value), places: [], allowed: true };
  e.places.push({ scope: f.scope, where: f.where, line: f.line });
  e.allowed &&= f.allowed;
  byValue.set(k, e);
}
const entries = [...byValue.values()];
const open = entries.filter((e) => !e.allowed && !e.fake);
const fixtures = entries.filter((e) => !e.allowed && e.fake);
const allowedN = entries.filter((e) => e.allowed).length;
const inTree = (e) => e.places.some((p) => p.scope === "tree");
const place = (p) => (p.scope === "tree" ? `${p.where}:${p.line}` : p.where);
const rules = [...new Set(entries.map((e) => `${e.sev}\t${e.id}`))].map((k) => k.split("\t")).sort((x, y) => order[x[0]] - order[y[0]] || x[1].localeCompare(y[1]));
const ref7 = git("rev-parse", "--short", ref).trim();
if (asJson) {
  const view = (e) => ({ rule: e.id, sev: e.sev, fp: e.fp, value: e.masked, inTree: inTree(e), places: e.places.length, first: e.places.slice(0, 5).map(place) });
  const s = JSON.stringify({ ref: ref7, open: open.map(view), fixtures: fixtures.map(view), allowed: allowedN }, null, 2);
  if (out) writeFileSync(out, s); else console.log(s);
} else {
  const L = [`# Publish scan (D92 step 3) at ${ref7}`, "",
    `Scopes: ${[historyOnly ? "" : "tree", treeOnly ? "" : "history, commits"].filter(Boolean).join(", ")}. One line per distinct value, shown masked with a`,
    "fingerprint (sha256, 8 hex) so it can be followed without being shown. Fixtures are secret-shaped values that read as",
    `placeholders. Allowed by tools/publish-scan.allow: ${allowedN}.`, "",
    "| Severity | Rule | Open values (in tree) | Fixtures |", "|---|---|---|---|"];
  for (const [sev, id] of rules) {
    const o = open.filter((e) => e.id === id), fx = fixtures.filter((e) => e.id === id);
    if (o.length + fx.length === 0) continue;
    L.push(`| ${sev} | ${id} | ${o.length} (${o.filter(inTree).length}) | ${fx.length} |`);
  }
  for (const [sev, id] of rules) {
    const o = open.filter((e) => e.id === id).sort((x, y) => Number(inTree(y)) - Number(inTree(x)) || y.places.length - x.places.length);
    if (o.length === 0) continue;
    L.push("", `## ${sev}: ${id} (${o.length})`);
    for (const e of o) L.push(`- \`${e.fp}\` ${e.masked}${inTree(e) ? " **in tree**" : ""}, ${e.places.length} place(s): ${e.places.slice(0, 3).map((p) => `\`${place(p)}\``).join(", ")}`);
  }
  if (fixtures.length) {
    L.push("", `## Fixtures (${fixtures.length}): secret-shaped, read as placeholders`);
    for (const e of fixtures) L.push(`- ${e.id} \`${e.fp}\` ${e.masked}, ${e.places.length} place(s), first \`${place(e.places[0])}\``);
  }
  const s = L.join("\n") + "\n";
  if (out) writeFileSync(out, s); else process.stdout.write(s);
}
process.exit(open.some((e) => e.sev === "high") ? 1 : 0);
