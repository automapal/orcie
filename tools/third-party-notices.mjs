#!/usr/bin/env node
// D92 step 3 (Author: automapal-frontend-dev): writes THIRD_PARTY_NOTICES.md, the licences of every third-party npm package the
// public packages ship (production dependencies, all levels), each with its licence text from node_modules. The private cloud
// (@orcie/cloud) and dev dependencies are left out. Code vendored into the repo is listed in docs/THIRD_PARTY.md, which this
// file points to; that list keeps its own licence texts in place.
//
//   node tools/third-party-notices.mjs            writes THIRD_PARTY_NOTICES.md at the repo root
//   node tools/third-party-notices.mjs --check    exits 1 when the committed file is out of date (or a package has no licence)
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRIVATE_WORKSPACES = new Set(["@orcie/cloud"]);
const check = process.argv.includes("--check");

let tree;
try { tree = JSON.parse(execFileSync("npm", ["ls", "--omit=dev", "--all", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] })); }
catch (e) { tree = JSON.parse(e.stdout ?? "{}"); } // npm ls exits 1 on a peer-dependency warning; its JSON is still whole
const isWorkspace = (d) => typeof d.resolved === "string" && d.resolved.startsWith("file:");
const found = new Map(); // name@version → { name, version, path? }
function walk(deps) {
  for (const [name, d] of Object.entries(deps ?? {})) {
    if (isWorkspace(d) || name.startsWith("@orcie/")) { if (!PRIVATE_WORKSPACES.has(name)) walk(d.dependencies); continue; }
    if (name.startsWith("@types/")) continue; // type declarations only: nothing of them is in a bundle
    const key = `${name}@${d.version}`;
    if (found.has(key)) continue;
    found.set(key, { name, version: d.version });
    walk(d.dependencies);
  }
}
walk(tree.dependencies);

/** The installed copy of name@version: the root's node_modules first, then any workspace's. */
function dirOf(name, version) {
  const tries = [join(root, "node_modules", name), ...readdirSync(join(root, "packages")).map((p) => join(root, "packages", p, "node_modules", name)), ...readdirSync(join(root, "apps")).map((p) => join(root, "apps", p, "node_modules", name))];
  for (const t of tries) { try { if (JSON.parse(readFileSync(join(t, "package.json"), "utf8")).version === version) return t; } catch { /* not here */ } }
  return undefined;
}
/** Licence texts a package keeps outside its root, as the repo ships them (QA on 93b06401: noVNC's MPL-2.0, BSD and pako texts). */
const EXTRA_TEXTS = { "@novnc/novnc": "apps/web/public/third-party/novnc" };
const LICENCE_FILE = /^(?:licen[cs]e|copying|notice)(?:[.-].*)?$/i;
const problems = [], noFile = [];
const entries = [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true })).map((p) => {
  const dir = dirOf(p.name, p.version);
  if (!dir) { problems.push(`${p.name}@${p.version}: not installed (run npm ci)`); return { ...p, licence: "?", texts: [] }; }
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const licence = typeof pkg.license === "string" ? pkg.license : Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type).join(" OR ") : pkg.license?.type ?? "";
  const texts = readdirSync(dir).filter((f) => LICENCE_FILE.test(f) && existsSync(join(dir, f))).sort().map((f) => ({ file: f, text: readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n").trim() }));
  const extra = EXTRA_TEXTS[p.name];
  if (extra) for (const f of readdirSync(join(root, extra)).sort()) if (!texts.some((t) => t.file === f)) texts.push({ file: `${extra}/${f}`, text: readFileSync(join(root, extra, f), "utf8").replace(/\r\n/g, "\n").trim() });
  if (!licence) problems.push(`${p.name}@${p.version}: no licence in package.json`);
  if (texts.length === 0) noFile.push(`${p.name}@${p.version} (${licence || "no licence"})`); // listed in the file; not a failure
  return { ...p, licence: licence || "?", repo: typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url, texts };
});

const fence = (t) => { const n = Math.max(3, ...[...t.matchAll(/`+/g)].map((m) => m[0].length + 1)); return "`".repeat(n) + "text\n" + t + "\n" + "`".repeat(n); };
const NO_FILE_TEXT = {
  // Packages that ship no licence file but whose licence needs its notice to travel with the code (qrcode.mjs is in the server bundle).
  "qrcode-generator": "The npm package ships no licence file. Its package.json says MIT, and the header of `dist/qrcode.mjs` names the MIT licence and the copyright below. The standard MIT text follows.\n\nHeader of dist/qrcode.mjs:\n\n```text\nQR Code Generator for JavaScript\n\nCopyright (c) 2009 Kazuhiko Arase\n\nURL: http://www.d-project.com/\n\nLicensed under the MIT license:\n http://www.opensource.org/licenses/mit-license.php\n\nThe word 'QR Code' is registered trademark of\nDENSO WAVE INCORPORATED\n http://www.denso-wave.com/qrcode/faqpatent-e.html\n```\n\nMIT licence:\n\n```text\nMIT License\n\nCopyright (c) 2009 Kazuhiko Arase\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the \"Software\"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n```\n",
};
const counts = new Map(); for (const e of entries) counts.set(e.licence, (counts.get(e.licence) ?? 0) + 1);
const L = [
  "# Third-party notices", "",
  "Orcie is licensed under the Apache License 2.0 (see `LICENSE` and `NOTICE`). It ships the third-party npm packages below,",
  "each under its own licence. Generated by `node tools/third-party-notices.mjs` from the installed production dependencies;",
  "don't edit by hand. Code vendored into this repository is listed in `docs/THIRD_PARTY.md` with its licence beside it.", "",
  `${entries.length} packages: ${[...counts].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} ${n}`).join(", ")}.`, "",
  "| Package | Version | Licence |", "|---|---|---|",
  ...entries.map((e) => `| ${e.name} | ${e.version} | ${e.licence} |`), "",
];
for (const e of entries) {
  L.push(`## ${e.name} ${e.version}`, "", `Licence: ${e.licence}${e.repo ? `. Source: ${e.repo.replace(/^git\+/, "").replace(/\.git$/, "")}` : ""}.`, "");
  for (const t of e.texts) L.push(`${t.file}:`, "", fence(t.text), "");
  if (e.texts.length === 0 && NO_FILE_TEXT[e.name]) L.push(NO_FILE_TEXT[e.name]);
  else if (e.texts.length === 0) L.push(`The npm package ships no licence file. Its licence is ${e.licence}, as its package.json says; the text is in the source repository.`, "");
}
const text = L.join("\n");
const target = join(root, "THIRD_PARTY_NOTICES.md");
if (noFile.length) console.error(`third-party-notices: no licence file in the package (noted in the file): ${noFile.join(", ")}`);
if (problems.length) console.error(problems.map((p) => `third-party-notices: ${p}`).join("\n"));
if (check) {
  const now = existsSync(target) ? readFileSync(target, "utf8") : "";
  if (now !== text) { console.error("third-party-notices: THIRD_PARTY_NOTICES.md is out of date; run node tools/third-party-notices.mjs"); process.exit(1); }
  process.exit(problems.length ? 1 : 0);
}
writeFileSync(target, text);
console.log(`THIRD_PARTY_NOTICES.md: ${entries.length} packages${problems.length ? `, ${problems.length} problem(s) above` : ""}`);
