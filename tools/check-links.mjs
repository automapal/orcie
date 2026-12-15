#!/usr/bin/env node
// Relative-link check for the public export (D92 step 4): every inline or reference-style markdown link to a local path must
// point at a file or folder that exists, and --forbid <regex> fails on any markdown line matching it (e.g. a mention of a
// private folder). Usage: node tools/check-links.mjs <root> [--forbid <regex>]... Exit 1 on any finding. Author: automapal-backend-dev-2.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

const args = process.argv.slice(2);
const root = args.shift();
if (!root) { console.error("usage: check-links.mjs <root> [--forbid <regex>]..."); process.exit(2); }
const forbid = [];
for (let i = 0; i < args.length; i += 2) { if (args[i] !== "--forbid" || !args[i + 1]) { console.error("bad argument: " + args[i]); process.exit(2); } forbid.push(new RegExp(args[i + 1])); }

const SKIP = new Set([".git", "node_modules", "dist"]);
const mdFiles = (d, out = []) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(d, e.name);
    if (e.isDirectory()) mdFiles(p, out); else if (e.name.endsWith(".md") && statSync(p).size < 2_000_000) out.push(p);
  }
  return out;
};
const LINK = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|^\s*\[[^\]]+\]:\s*<?(\S+?)>?\s*(?:"[^"]*")?$/g;
const findings = [];
for (const f of mdFiles(root)) {
  if (f.endsWith("THIRD_PARTY_NOTICES.md")) continue; // generated licence texts
  let fence = false;
  readFileSync(f, "utf8").split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
    const at = `${relative(root, f)}:${i + 1}`;
    for (const re of forbid) if (re.test(line)) findings.push(`${at}: mentions ${re}`);
    if (fence) return;
    for (const m of line.matchAll(LINK)) {
      let t = m[1] ?? m[2];
      if (!t || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith("#") || t.startsWith("//")) continue;
      t = decodeURIComponent(t.replace(/[#?].*$/, ""));
      if (!t) continue;
      const target = t.startsWith("/") ? join(root, t) : normalize(join(dirname(f), t));
      if (relative(root, target).startsWith("..") || !existsSync(target)) findings.push(`${at}: dangling link ${m[1] ?? m[2]}`);
    }
  });
}
for (const x of findings) console.error(x);
console.error(findings.length ? `check-links: ${findings.length} finding(s)` : "check-links: ok");
process.exit(findings.length ? 1 : 0);
