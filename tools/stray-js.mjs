// Stale compiled files next to the TypeScript sources (lead #294). [automapal-orcie-be-3]
// A `tsc -p tsconfig.json` without --noEmit (the build uses tsconfig.build.json and writes to dist/) leaves x.js and x.d.ts beside
// x.ts. .gitignore hides them, so `git status` and the CI dirty-tree check never see them, but Vite resolves an existing
// `./x.js` before it falls back to x.ts: vitest then runs the old compiled code and the tests disagree with the edits, and a
// stale `test/foo.test.js` runs as an extra test file. This finds every such file under {packages,apps}/*/{src,test,test-support}.
// It runs in tools/local-ci.sh and at the top of every package's vitest config, so a stale file fails loudly instead of winning.
//   node tools/stray-js.mjs          list them and exit 1 if there are any
//   node tools/stray-js.mjs --fix    delete them (only compiled output whose .ts/.tsx source sits beside it)
import { readdirSync, existsSync, rmSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIRS = ["src", "test", "test-support"];
// Compiled output of x.ts: x.js, x.js.map, x.d.ts, x.d.ts.map.
const COMPILED = /^(.+?)(\.js|\.js\.map|\.d\.ts|\.d\.ts\.map)$/;

function walk(dir, out) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  const names = new Set(entries.map((e) => e.name));
  for (const e of entries) {
    if (e.isDirectory()) { if (e.name !== "node_modules") walk(join(dir, e.name), out); continue; }
    const m = COMPILED.exec(e.name);
    // x.d.ts matches as stem "x" (not "x.d"), so a hand-written x.d.ts with no x.ts beside it is left alone.
    if (m && (names.has(`${m[1]}.ts`) || names.has(`${m[1]}.tsx`))) out.push(join(dir, e.name));
  }
}

/** Stale compiled files in one package folder (its src, test and test-support). */
export function findStrayInPackage(pkgDir) {
  const out = [];
  for (const d of DIRS) walk(join(pkgDir, d), out);
  return out.sort();
}

// apps/web too (be on #5037): its tsconfig.json has noEmit, but a `tsc` with other flags there would still leave x.js beside x.tsx.
const TOPS = ["packages", "apps"];

/** Stale compiled files in every packages/* and apps/* folder under the repo root. */
export function findStray(root) {
  return TOPS.map((t) => join(root, t)).filter((d) => existsSync(d)).flatMap((d) =>
    readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => findStrayInPackage(join(d, e.name))));
}

function message(files, root) {
  const list = files.slice(0, 20).map((f) => `  ${relative(root, f)}`).join("\n");
  const more = files.length > 20 ? `\n  ... and ${files.length - 20} more` : "";
  return `${files.length} stale compiled file(s) sit next to their .ts source; vitest would import the old .js instead of the .ts:\n` +
    `${list}${more}\nThey come from a tsc run without --noEmit. Delete them with: node tools/stray-js.mjs --fix`;
}

/** For a vitest config: throw if the package (the folder holding the config) has stale compiled files. */
export function assertNoStrayJs(configUrl) {
  const pkgDir = fileURLToPath(new URL(".", configUrl));
  const files = findStrayInPackage(pkgDir);
  if (files.length) throw new Error(message(files, resolve(pkgDir, "../..")));
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const files = findStray(root);
  if (process.argv.includes("--fix")) {
    for (const f of files) rmSync(f);
    console.log(`stray-js: deleted ${files.length} stale compiled file(s)`);
  } else if (files.length) {
    console.error(message(files, root));
    process.exit(1);
  }
}
