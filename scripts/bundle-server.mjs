#!/usr/bin/env node
// D121: the server's release build as bundles. Each entry the `orcie` wrapper or the CLI runs by path becomes one ESM file at
// the same path it has in dist/, with the contract, the relay client and @bufbuild/protobuf inside it, so a release needs no
// node_modules and installs no dependencies. Not minified, one bundle per entry (no shared chunks, so each file's
// import.meta.url, which main.ts and cli/orcie.ts use to find the release root, is where it always was), and a source map
// beside each, whose paths are relative to it.
//   node scripts/bundle-server.mjs <out-dir>      writes <out-dir>/packages/server/dist/...
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2];
if (!out) { console.error("usage: bundle-server.mjs <out-dir>"); process.exit(2); }
export const ENTRIES = ["main", "cli/orcie", "cli/signin", "cli/twofa-setup-code", "cli/twofa-reset", "cli/update-check"];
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
// Source maps name files relative to the map (esbuild's default); check no absolute path slipped in.
for (const e of ENTRIES) {
  const map = JSON.parse(readFileSync(join(dist, `${e}.js.map`), "utf8"));
  const abs = map.sources.filter((s) => s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s));
  if (abs.length) { console.error(`${e}.js.map names absolute paths: ${abs.slice(0, 3).join(", ")}`); process.exit(1); }
}
// Only our own source goes in: anything from node_modules would be a dependency to list in THIRD_PARTY_NOTICES.
const foreign = Object.keys(r.metafile.inputs).filter((p) => p.includes("node_modules"));
if (foreign.length) { console.error(`the server bundle took in npm packages, which THIRD_PARTY_NOTICES must then list: ${foreign.slice(0, 5).join(", ")}`); process.exit(1); }
