// Builds dist/index.json, the plugin store's index (automapal/orcie#1538 step 3), in the form of docs/design/plugin-store.md §2.2.
// [automapal-orcie-fe-3]
//
//   node tools/check-all.mjs      # packs and checks every folder, then writes dist/index.json (seq 1, no history)
//   node tools/build-index.mjs [--previous <index.json>] [--now <ISO time>] [--base-url https://mirror.example/download/]
//
// CI on merge (§4.3) runs build-index.mjs with --previous set to the `store` release's current index.json, so `seq` goes up by 1,
// older versions keep their entry and `publishedAt`, and `index.json.sig` (§2.3) is made from the result in the next step.
//
// What is listed, per folder:
// - Only signed versions (§6: an unsigned package is never listed). A version is signed when plugins/<folder>/releases/<version>.sig
//   exists (§4.1). The current version's .sig is checked against dist/<folder>.orcieplugin with the same checkPackage Orcie runs at
//   install; an older version's .sig against the sha256 the previous index lists for it (with no previous index, as in check-all, it
//   is only noted). Removing a .sig pulls that version (§4.3).
// - `authorKey` is sig.author.key, the same in every version and equal to plugins/<folder>/author.json's `key` (§4.2).
// - `summary.en` is the first paragraph of README.md and `summary["zh-CN"]` of README.zh-CN.md, as plain text, 200 characters at
//   most. They are checked for every folder, signed or not, so signing a version never finds a README problem late.
// - `categories` and `grants` come from the package's own manifest, never from the author's choice (§2.2, §6).
// The index makes no "verified" claim: a server works out the badge from each `sig`, and checks sha256 and signatures again at install.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const INDEX_VERSION = 1;
export const SUMMARY_MAX = 200;
export const VERSIONS_MAX = 20;
export const EXPIRES_DAYS = 14;
const PLUGINS_MAX = 500;
const INDEX_BYTES_MAX = 2 * 1024 * 1024;
export const RELEASE_BASE = "https://github.com/automapal/orcie-plugins/releases/download/";
const SOURCE_BASE = "https://github.com/automapal/orcie-plugins/tree/main/plugins/";
/** §3.1: the hosts a server fetches packages from. A --base-url mirror is the owner's choice and isn't checked against it. */
const URL_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];
const CATEGORIES = ["notify", "signin", "hooks"];
const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/; // strict semver, no prerelease or build part (§4.2)

/** The first paragraph after the README's `# ` title, with Markdown links, code and emphasis made plain. */
export function describe(readme) {
  const paras = readme.replace(/\r\n/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const first = paras.find((p) => !p.startsWith("#"));
  if (!first || /^([-*+]|\d+\.|```|\||>)/.test(first)) return undefined;
  const text = first
    .replace(/\s*\[[^\]]*\]\((\.\/)?README(\.[A-Za-z-]+)?\.md\)/g, "") // the link to the other language's README
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // [text](url) -> text
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
  return text || undefined;
}

const triple = (v) => v.split(".").map(Number);
/** Newer first. Both are RELEASE versions. */
const newerFirst = (a, b) => { const x = triple(a), y = triple(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; };
/** ISO time to the second, as in the §2.2 example. */
const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** §2.2 `grants`: the Browse list's hint, from the manifest. */
const grantsOf = (m, categories) => ({
  net: [...(m.net ?? [])],
  secrets: (m.secrets ?? []).map((s) => (s.url ? { name: s.name, url: true } : { name: s.name })),
  ports: categories,
  people: [...(m.people ?? [])],
});

function readSummary(dir) {
  const problems = [];
  const summary = {};
  for (const [lang, file] of [["en", "README.md"], ["zh-CN", "README.zh-CN.md"]]) {
    const path = join(dir, file);
    if (!existsSync(path)) { if (lang === "en") problems.push(`${file} is missing: its first paragraph is the store's summary`); continue; }
    const text = describe(readFileSync(path, "utf8"));
    if (!text) problems.push(`${file} needs a first paragraph under its title: it is the store's summary.${lang}`);
    else if (text.length > SUMMARY_MAX) problems.push(`${file}'s first paragraph is ${text.length} characters; summary.${lang} takes ${SUMMARY_MAX}`);
    else summary[lang] = text;
  }
  return { summary, problems };
}

/** The versions plugins/<folder>/releases/ has a .sig for, as `{version, bytes}`. */
function readSigs(dir) {
  const rel = join(dir, "releases");
  if (!existsSync(rel)) return [];
  return readdirSync(rel).filter((n) => n.endsWith(".sig")).sort().map((n) => ({ version: n.slice(0, -4), bytes: readFileSync(join(rel, n)) }));
}

function checkPrevious(previous) {
  if (previous === undefined) return [];
  if (!previous || previous.v !== INDEX_VERSION || !Number.isSafeInteger(previous.seq) || previous.seq < 0 || !Array.isArray(previous.plugins)) {
    return ["the previous index isn't a v1 index with an integer seq and a plugins list"];
  }
  return [];
}

/**
 * Builds the index from dist/<folder>.orcieplugin and plugins/<folder>/ for each folder. Returns `{ index, problems, notes }`:
 * a problem means the index must not be published; a note is something left out on purpose (an unsigned or pulled version).
 * `sdk` is @orcie/plugin-sdk. `previous` is the last published index, if any. `now` is a Date.
 */
export function buildIndex({ root, folders, sdk, previous, now = new Date(), baseUrl = RELEASE_BASE }) {
  const { checkPackage, verifyPackageSignatures, parseSignatureFile } = sdk;
  const dist = join(root, "dist");
  const problems = checkPrevious(previous);
  const notes = [];
  const prevById = new Map(problems.length ? [] : (previous?.plugins ?? []).map((p) => [p.id, p]));
  const generatedAt = iso(now);
  const plugins = [];

  for (const folder of folders) {
    const dir = join(root, "plugins", folder);
    const before = problems.length;
    const fail = (msg) => problems.push(`plugins/${folder}: ${msg}`);
    const file = `${folder}.orcieplugin`;
    if (!existsSync(join(dist, file))) { fail(`no dist/${file}: run node tools/check-all.mjs first`); continue; }
    const bytes = readFileSync(join(dist, file));
    const r = checkPackage(bytes);
    if (!r.ok) { fail(`refused: ${r.code} ${r.detail ?? ""}`.trim()); continue; }
    const m = r.manifest;
    const { summary, problems: readmeProblems } = readSummary(dir);
    readmeProblems.forEach(fail);
    if (!RELEASE.test(m.version)) fail(`version ${m.version} isn't a release version: the store takes no prereleases (plugin-store.md §4.2)`);
    const prev = prevById.get(m.id);
    prevById.delete(m.id);
    const prevVersions = new Map((prev?.versions ?? []).map((v) => [v.version, v]));
    const categories = CATEGORIES.filter((k) => m.ports[k]?.length);

    const versions = [];
    const keys = new Set();
    for (const s of readSigs(dir)) {
      const at = `releases/${s.version}.sig`;
      const sig = parseSignatureFile(s.bytes);
      if (!sig) { fail(`${at} isn't a v1 signature file`); continue; }
      if (s.version === m.version) {
        const signed = checkPackage(bytes, { signature: s.bytes });
        if (!signed.ok) { fail(`${at} doesn't sign dist/${file}: ${signed.code} ${signed.detail ?? ""}`.trim()); continue; }
        const old = prevVersions.get(m.version);
        if (old && old.sha256 !== r.digest) { fail(`version ${m.version} is published with other bytes (sha256 ${old.sha256}): change the version`); continue; }
        const url = `${baseUrl}${m.id}-v${m.version}/${m.id}-${m.version}.orcieplugin`;
        const u = new URL(url);
        if (u.protocol !== "https:" || (baseUrl === RELEASE_BASE && !URL_HOSTS.includes(u.hostname))) { fail(`${url} isn't an https URL on the store's host list`); continue; }
        versions.push({
          version: m.version, orcieApi: m.orcieApi, url, sha256: r.digest, size: bytes.length, sig,
          grants: grantsOf(m, categories), publishedAt: old?.publishedAt ?? generatedAt,
        });
      } else {
        // An older version: its bytes are in its release, and the previous index has their sha256.
        const old = prevVersions.get(s.version);
        if (!old && previous === undefined) { notes.push(`plugins/${folder}: ${at} is for an older version; it is checked against the published index on merge (--previous)`); continue; }
        if (!old) { fail(`${at} is for neither the current version (${m.version}) nor a version the previous index lists`); continue; }
        const c = verifyPackageSignatures({ id: m.id, version: s.version, digest: old.sha256, signature: s.bytes });
        if (!c.ok) { fail(`${at} doesn't sign the published ${s.version}: ${c.code}`); continue; }
        versions.push({ ...old, sig }); // the .sig may have gained an Orcie counter-signature (§4.3)
      }
      keys.add(sig.author.key);
    }
    for (const v of prevVersions.keys()) if (!versions.some((e) => e.version === v) && v !== m.version) notes.push(`plugins/${folder}: ${m.id} ${v} has no releases/${v}.sig any more, so it is pulled`);

    if (!versions.some((v) => v.version === m.version) && problems.length === before) notes.push(`plugins/${folder}: ${m.id} ${m.version} is unsigned (no releases/${m.version}.sig), so it isn't listed`);
    if (!versions.length || problems.length > before) continue;

    // The author key (§4.2): one key per id, the one in author.json, and the one the previous index pinned.
    const authorPath = join(dir, "author.json");
    let pinned;
    try { pinned = JSON.parse(readFileSync(authorPath, "utf8")).key; } catch { /* checked below */ }
    if (typeof pinned !== "string") { fail("author.json with the author's public key (`key`) is missing or unreadable: the first publish writes it"); continue; }
    if (keys.size > 1 || !keys.has(pinned)) { fail("every releases/*.sig must be signed by the key in author.json"); continue; }
    if (prev && prev.authorKey !== pinned) { fail(`author.json's key differs from the published authorKey ${prev.authorKey}`); continue; }

    // Version rules (§4.2) for a version that is new to the index.
    if (!prevVersions.has(m.version)) {
      const [major] = triple(m.version);
      const published = [...prevVersions.keys()].filter((v) => RELEASE.test(v));
      const sameMajor = published.filter((v) => triple(v)[0] === major);
      const bar = sameMajor.length ? sameMajor : published;
      const higher = bar.find((v) => newerFirst(m.version, v) >= 0);
      if (higher) { fail(`version ${m.version} must be higher than the published ${higher}`); continue; }
    }

    versions.sort((a, b) => newerFirst(a.version, b.version));
    if (versions.length > VERSIONS_MAX) notes.push(`plugins/${folder}: ${m.id} keeps its ${VERSIONS_MAX} newest versions; ${versions.slice(VERSIONS_MAX).map((v) => v.version).join(", ")} drop out`);
    plugins.push({
      id: m.id, name: m.name, author: m.author, summary, categories,
      source: `${SOURCE_BASE}${folder}`, authorKey: pinned, versions: versions.slice(0, VERSIONS_MAX),
    });
  }
  for (const id of prevById.keys()) notes.push(`${id} is in the previous index but no folder has it any more, so it is dropped`);

  const ids = plugins.map((p) => p.id);
  for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) problems.push(`id "${id}" is in the index twice`);
  plugins.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (plugins.length > PLUGINS_MAX) problems.push(`the index lists ${plugins.length} plugins; a server takes ${PLUGINS_MAX}`);
  const index = {
    v: INDEX_VERSION,
    seq: (previous?.seq ?? 0) + 1,
    generatedAt,
    expiresAt: iso(new Date(now.getTime() + EXPIRES_DAYS * 86_400_000)),
    plugins,
  };
  const size = Buffer.byteLength(serialize(index));
  if (size > INDEX_BYTES_MAX) problems.push(`index.json is ${size} bytes; a server takes ${INDEX_BYTES_MAX}`);
  return { index, problems, notes };
}

const serialize = (index) => `${JSON.stringify(index, null, 2)}\n`;

/** Writes dist/index.json unless there is a problem. */
export function writeIndex(o) {
  const out = buildIndex(o);
  if (!out.problems.length) writeFileSync(join(o.root, "dist", "index.json"), serialize(out.index));
  return out;
}

/** What check-all and the CLI print: the listed versions, or that none is signed yet. */
export const listed = (index) => (index.plugins.length ? index.plugins.map((p) => `${p.id} ${p.versions.map((v) => v.version).join(" ")}`).join(", ") : "no signed versions yet");

// The real path of argv[1]: import.meta.url is always the real path, so through a symlinked path (macOS's /var is /private/var)
// a plain compare never matches and the CLI would exit 0 having done nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const opt = (name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] ?? "" : undefined; };
  const usage = (msg) => { console.error(msg); process.exit(2); };
  const baseUrl = opt("--base-url") ?? RELEASE_BASE;
  if (!/^https:\/\/[^\s/]+\/(\S*\/)?$/.test(baseUrl)) usage("--base-url must be an https URL ending in /");
  const nowArg = opt("--now");
  const now = nowArg === undefined ? new Date() : new Date(nowArg);
  if (Number.isNaN(now.getTime())) usage("--now must be an ISO time");
  const prevPath = opt("--previous");
  let previous;
  if (prevPath !== undefined) { try { previous = JSON.parse(readFileSync(prevPath, "utf8")); } catch (e) { usage(`can't read --previous ${prevPath}: ${e.message}`); } }
  const orcieDir = resolve(process.env.ORCIE_DIR ?? join(root, "..", "orcie"));
  const sdkEntry = join(orcieDir, "packages", "plugin-sdk", "dist", "index.js");
  if (!existsSync(sdkEntry)) usage(`can't find the plugin SDK at ${sdkEntry}. See tools/check-all.mjs.`);
  const sdk = await import(pathToFileURL(sdkEntry).href);
  const pluginsDir = join(root, "plugins");
  const folders = readdirSync(pluginsDir).filter((n) => statSync(join(pluginsDir, n)).isDirectory()).sort();
  const { index, problems, notes } = writeIndex({ root, folders, sdk, previous, now, baseUrl });
  for (const n of notes) console.log(`note ${n}`);
  for (const p of problems) console.error(`FAIL ${p}`);
  if (problems.length) process.exit(1);
  console.log(`ok   dist/index.json: seq ${index.seq}, ${listed(index)}`);
}
