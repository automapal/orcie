#!/usr/bin/env node
// D121: the server's release build as bundles. Each entry the `orcie` wrapper or the CLI runs by path becomes one ESM file at
// the same path it has in dist/, with the contract, the relay client and @bufbuild/protobuf inside it, so a release needs no
// node_modules and installs no dependencies. Not minified, one bundle per entry (no shared chunks, so each file's
// import.meta.url, which main.ts and cli/orcie.ts use to find the release root, is where it always was), and a source map
// beside each, whose paths are relative to it.
//   node scripts/bundle-server.mjs <out-dir>      writes <out-dir>/packages/server/dist/...
import { build } from "esbuild";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2];
if (!out) { console.error("usage: bundle-server.mjs <out-dir>"); process.exit(2); }
export const ENTRIES = ["main", "cli/orcie", "cli/signin", "cli/twofa-setup-code", "cli/twofa-enroll", "cli/twofa-reset", "cli/update-check", "cli/login-start"];
const server = join(repo, "packages/server");
const dist = join(out, "packages/server/dist");

const r = await build({
  absWorkingDir: repo,
  entryPoints: Object.fromEntries(ENTRIES.map((e) => [e, join(server, "src", `${e}.ts`)])),
  outdir: dist, bundle: true, splitting: false, format: "esm", platform: "node", target: "node22",
  minify: false, sourcemap: "linked", sourcesContent: true, legalComments: "eof", logLevel: "warning", metafile: true,
  // Some bundled CommonJS may call require(); in ESM that needs one made for the file.
  banner: { js: 'import { createRequire as __orcieCreateRequire } from "node:module"; const require = __orcieCreateRequire(import.meta.url);' },
  // The contract and relay are resolved from their TypeScript source, not a built copy that could be stale.
  alias: { "@orcie/contract": join(repo, "packages/contract/src/index.ts"), "@orcie/relay": join(repo, "packages/relay/src/index.ts") },
});
// Source maps: esbuild names each source relative to the map, which from a build folder outside the repo climbs to / and back
// down through the builder's own path (the commander's Mac run on fbf528f1). Rewrite each one to where the file sits in the repo,
// seen from where the map sits in the release (which keeps the repo's layout): ../src/main.ts, ../../contract/src/index.ts. A
// source outside the repo, or one that would still climb above the release root, stops the build.
for (const e of ENTRIES) {
  const file = join(dist, `${e}.js.map`), mapDir = dirname(file);
  const inRelease = relative(out, mapDir).split(sep).join("/"); // e.g. packages/server/dist/cli
  const map = JSON.parse(readFileSync(file, "utf8"));
  map.sources = map.sources.map((s) => {
    const fromRepo = relative(repo, resolve(mapDir, s)).split(sep).join("/");
    if (fromRepo.startsWith("../") || isAbsolute(fromRepo)) { console.error(`${e}.js.map names a file outside the repo: ${fromRepo}`); process.exit(1); }
    const rel = posix.relative(inRelease, fromRepo);
    if (posix.normalize(posix.join(inRelease, rel)).startsWith("../")) { console.error(`${e}.js.map source climbs above the release: ${rel}`); process.exit(1); }
    return rel;
  });
  delete map.sourceRoot;
  writeFileSync(file, JSON.stringify(map));
}
// Only our own source goes in, plus npm packages THIRD_PARTY_NOTICES already lists (a "## name version" heading): anything else would be an unlisted dependency.
const listed = new Set([...readFileSync(join(repo, "THIRD_PARTY_NOTICES.md"), "utf8").matchAll(/^## (\S+) \S+$/gm)].map((m) => m[1]));
const pkgOf = (p) => { const m = p.split("node_modules/").pop().split("/"); return m[0].startsWith("@") ? `${m[0]}/${m[1]}` : m[0]; };
const foreign = Object.keys(r.metafile.inputs).filter((p) => p.includes("node_modules") && !listed.has(pkgOf(p)));
if (foreign.length) { console.error(`the server bundle took in npm packages, which THIRD_PARTY_NOTICES must then list: ${foreign.slice(0, 5).join(", ")}`); process.exit(1); }
