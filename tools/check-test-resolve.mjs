#!/usr/bin/env node
// [automapal-orcie-be-3] QA-1 #916: every import in a test resolves to a file in the checkout, and to one file only.
// It covers the tracked test files (*.test.*, *.spec.*) and their helpers (test/, tests/, test-support/, e2e/) in every package.
//   Relative ("./x.js"): the file, or its TypeScript source (x.ts, x.tsx, x.mts for x.mjs). It is refused when nothing is there
//   (a missing path) and when both x.js and x.ts are there (a .js shadow: Node loads one, vitest the other, and one is stale).
//   A package name: node: and other built-ins pass; @orcie/* is resolved through its package.json "exports" (or "main") to a
//   tracked file, so a subpath missing from the map or pointing at nothing is refused. A target under dist/ is built by CI first
//   (BUILT below) and is only checked to be a declared export. Other packages must be in node_modules (a missing dependency).
//   Also read: require.resolve / createRequire(...).resolve("x") (as an import), and new URL("../x", import.meta.url) (as written).
// Known cases are listed in tools/check-test-resolve.allow as "<file> <import as written>  # why"; a stale entry fails too.
// Usage: node tools/check-test-resolve.mjs   (inside the git checkout; prints each refused import as file: "import" why)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const allowFile = process.env.ORCIE_TEST_RESOLVE_ALLOW ?? join(root, "tools/check-test-resolve.allow");
const tracked = new Set(execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean));
const code = /\.(?:[cm]?[jt]sx?)$/;
const isTest = (f) => code.test(f) && !f.endsWith(".d.ts") && !/(^|\/)node_modules\//.test(f) &&
  (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f) || /(^|\/)(?:test|tests|test-support|__tests__)\//.test(f) || /^packages\/e2e\//.test(f));
// Tracked files only: an untracked or built file next to the source is what a fresh CI checkout won't have.
const isFile = (p) => tracked.has(p);
const builtins = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
// Targets CI builds before the tests run (tools/local-ci.sh, the workflow): checked as declared, not as present.
const BUILT = /(^|\/)dist(?:\/|$)/;

/** The import specifiers written in a file: static and dynamic import, export from, vi.mock and vi.importActual. */
export function specifiers(text) {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/^\s*\/\/.*$/gm, "");
  const out = new Set();
  const res = [
    /(?:^|[^\w$.])(?:import|export)\s[^"'`;]*?\sfrom\s*["']([^"'\n]+)["']/g,
    /(?:^|;)\s*import\s*["']([^"'\n]+)["']/gm, // a side-effect import starts a statement (not "… import", "x" in a string)
    /(?:^|[^\w$.])import\s*\(\s*["']([^"'\n]+)["']\s*[,)]/g,
    /\bvi\.(?:mock|doMock|importActual|importMock)\s*\(\s*["']([^"'\n]+)["']/g,
    // #916's tests find the scripts they spawn by package name: createRequire(import.meta.url).resolve("@orcie/browser/main").
    /(?:\brequire|\bcreateRequire\s*\([^()]*\)|\breq)\.resolve\s*\(\s*["']([^"'\n]+)["']/g,
  ];
  for (const re of res) for (const m of src.matchAll(re)) out.add(m[1]);
  return [...out];
}

/** Files a test reads by address: new URL("../x", import.meta.url). They are checked as written (no .ts for .js). */
export function urls(text) {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return [...new Set([...src.matchAll(/\bnew URL\(\s*["'](\.{1,2}\/[^"'\n]*)["']\s*,\s*import\.meta\.url\s*\)/g)].map((m) => m[1]))];
}
/** Why a URL path is not in the checkout: a file, or a folder with a tracked file in it. dist/ is built first. */
export function checkUrl(file, u) {
  const p = normalize(join(dirname(file), u.split(/[?#]/)[0]));
  if (p.startsWith("..")) return `is outside the checkout (${p})`;
  if (BUILT.test(p)) return undefined;
  const d = p.replace(/\/$/, "");
  if (tracked.has(d) || d === "." || [...tracked].some((t) => t.startsWith(`${d}/`))) return undefined;
  return `does not resolve: no ${p} in the checkout`;
}

const TS_FOR = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };
/** A relative import: the files it can load. More than one is a shadow; none is a missing path. */
function relTargets(p) {
  const ext = /\.[cm]?jsx?$/.exec(p)?.[0];
  if (ext) return [p, ...TS_FOR[ext].map((e) => p.slice(0, -ext.length) + e)].filter(isFile);
  if (/\.(?:[cm]?tsx?|json|css|html|txt|svg|png|md|sh|yaml|yml|wasm)$/.test(p)) return isFile(p) ? [p] : [];
  const one = [".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"].map((e) => p + e).filter(isFile);
  return one.slice(0, 1);
}

const pkgCache = new Map();
/** The workspace packages by name: name -> folder, from the root package.json "workspaces" ("packages/*", "tools"). */
const workspace = (() => {
  const m = new Map();
  let globs = [];
  try { const w = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).workspaces; globs = Array.isArray(w) ? w : w?.packages ?? []; } catch { /* no root package */ }
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const res = globs.map((g) => new RegExp(`^${esc(g.replace(/\/$/, "")).replaceAll("**", "\0").replaceAll("*", "[^/]+").replaceAll("\0", ".*")}/package\\.json$`));
  for (const f of tracked) if (f === "package.json" || res.some((r) => r.test(f))) {
    try { const j = JSON.parse(readFileSync(join(root, f), "utf8")); if (j.name) m.set(j.name, dirname(f)); } catch { /* not JSON */ }
  }
  return m;
})();
const CONDS = ["import", "node", "default", "module", "require", "types"];
function pickCond(t) {
  if (typeof t === "string" || t === null) return t;
  if (Array.isArray(t)) { for (const x of t) { const r = pickCond(x); if (r) return r; } return undefined; }
  for (const c of CONDS) if (c in t) { const r = pickCond(t[c]); if (r) return r; }
  return undefined;
}
/** "@orcie/x/sub" through x's exports: the target path in the repo, or why it can't be one. */
function exportTarget(dir, j, sub) {
  const key = sub === "" ? "." : `./${sub}`;
  const ex = j.exports;
  if (ex === undefined) return sub === "" ? join(dir, j.main ?? "index.js") : join(dir, sub);
  const map = typeof ex === "string" || Array.isArray(ex) || !Object.keys(ex).some((k) => k.startsWith(".")) ? { ".": ex } : ex;
  if (key in map) { const t = pickCond(map[key]); return t ? join(dir, t) : { why: `is not exported for import by ${j.name}` }; }
  for (const [k, v] of Object.entries(map)) {
    const star = k.indexOf("*");
    if (star < 0 || !key.startsWith(k.slice(0, star)) || !key.endsWith(k.slice(star + 1)) || key.length < k.length - 1) continue;
    const t = pickCond(v);
    if (t) return join(dir, t.replaceAll("*", key.slice(star, key.length - (k.length - star - 1))));
  }
  return { why: `is not in the "exports" of ${j.name}` };
}
function nodeModulesHas(from, name) {
  for (let d = dirname(from); ; d = dirname(d)) {
    if (existsSync(join(root, d, "node_modules", name, "package.json"))) return true;
    if (d === "." || d === "/" || d === "") return existsSync(join(root, "node_modules", name, "package.json"));
  }
}

/** Why an import does not resolve to one file, or undefined when it does. */
export function check(file, spec) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec) && !spec.startsWith("node:")) return undefined; // virtual:, data:, https:
  if (spec.startsWith(".") || spec.startsWith("/")) {
    const p = normalize(join(dirname(file), spec.split("?")[0]));
    if (p.startsWith("..")) return `is outside the checkout (${p})`;
    const t = relTargets(p);
    if (t.length === 0) return `does not resolve: no ${p} (or its .ts source) in the checkout`;
    if (t.length > 1) return `is shadowed: ${t.join(" and ")} are both tracked; one of them is stale`;
    return undefined;
  }
  if (builtins.has(spec) || spec.startsWith("node:")) return builtins.has(spec) ? undefined : `is not a Node built-in`;
  const parts = spec.split("/");
  const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const sub = parts.slice(spec.startsWith("@") ? 2 : 1).join("/");
  const dir = workspace.get(name);
  if (dir === undefined) return nodeModulesHas(file, name) ? undefined : `is not installed (no node_modules/${name})`;
  let j = pkgCache.get(dir);
  if (!j) { j = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")); pkgCache.set(dir, j); }
  const t = exportTarget(dir, j, sub);
  if (typeof t === "object") return t.why;
  if (BUILT.test(relative(dir, t))) return undefined;
  const got = relTargets(t);
  if (got.length === 0) return `resolves to ${t} through ${name}'s package.json, which is not in the checkout`;
  if (got.length > 1) return `resolves to ${t}, shadowed: ${got.join(" and ")} are both tracked`;
  return undefined;
}

function main() {
  const allowed = new Map();
  if (existsSync(allowFile)) for (const raw of readFileSync(allowFile, "utf8").split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    if (line) { const [f, s] = line.split(/\s+/); allowed.set(`${f}\t${s}`, false); }
  }
  let bad = 0;
  const files = [...tracked].filter(isTest).sort();
  for (const f of files) {
    let text; try { text = readFileSync(join(root, f), "utf8"); } catch { continue; }
    for (const s of specifiers(text)) {
      const why = check(f, s);
      if (why === undefined) continue;
      const k = `${f}\t${s}`;
      if (allowed.has(k)) { allowed.set(k, true); continue; }
      console.error(`${f}: "${s}" ${why}`); bad++;
    }
    for (const u of urls(text)) {
      const why = checkUrl(f, u);
      if (why === undefined) continue;
      const k = `${f}\t${u}`;
      if (allowed.has(k)) { allowed.set(k, true); continue; }
      console.error(`${f}: new URL("${u}") ${why}`); bad++;
    }
  }
  for (const [k, used] of allowed) if (!used) { const [f, s] = k.split("\t"); console.error(`${f}: the allow entry "${s}" matches no refused import any more; remove it from ${relative(root, allowFile)}`); bad++; }
  if (bad) { console.error(`${bad} test import(s) don't resolve to one file (QA-1 #916). Fix the path, drop the stale file, or add the subpath to the package's "exports".`); process.exit(1); }
  console.log(`test-resolve check: ok (${files.length} files)`);
}
// Compare real paths: /var/folders is a link to /private/var/folders, so a check run from a temp checkout never ran (#942 release).
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) main();
