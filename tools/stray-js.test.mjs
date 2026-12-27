// Tests for tools/stray-js.mjs (node --test tools/stray-js.test.mjs), lead #294. [automapal-orcie-be-3]
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { findStray, findStrayInPackage, assertNoStrayJs } from "./stray-js.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const PACKAGES = ["agent", "cloud", "contract", "plugin-sdk", "relay", "server"];

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "stray-js-"));
  const pkg = join(dir, "packages", "p");
  for (const d of ["src/sub", "test", "test-support"]) mkdirSync(join(pkg, d), { recursive: true });
  for (const f of ["src/a.ts", "src/sub/b.ts", "src/c.tsx", "test/a.test.ts", "test-support/h.ts"]) writeFileSync(join(pkg, f), "");
  // Not compiled output of a .ts beside it: a hand-written declaration, a plain .mjs and a .js with no .ts.
  for (const f of ["test/jsdom.d.ts", "src/tool.mjs", "src/plain.js"]) writeFileSync(join(pkg, f), "");
  return { dir, pkg };
}

test("a clean package has no stray files", () => {
  const { dir, pkg } = fixture();
  try { assert.deepEqual(findStrayInPackage(pkg), []); assert.deepEqual(findStray(dir), []); } finally { rmSync(dir, { recursive: true }); }
});

test("finds x.js, x.d.ts and their maps beside x.ts or x.tsx, in src, test and test-support", () => {
  const { dir, pkg } = fixture();
  const stale = ["src/a.js", "src/a.d.ts", "src/a.js.map", "src/a.d.ts.map", "src/sub/b.js", "src/c.js", "test/a.test.js", "test-support/h.js"];
  for (const f of stale) writeFileSync(join(pkg, f), "");
  try {
    assert.deepEqual(findStray(dir).map((f) => relative(pkg, f)).sort(), [...stale].sort());
    assert.throws(() => assertNoStrayJs(pathToFileURL(join(pkg, "vitest.config.ts"))), /8 stale compiled file\(s\)[\s\S]*src\/a\.js[\s\S]*--fix/);
  } finally { rmSync(dir, { recursive: true }); }
});

test("apps/* is scanned like packages/*", () => {
  const { dir } = fixture();
  const web = join(dir, "apps", "web");
  for (const d of ["src/ui", "test"]) mkdirSync(join(web, d), { recursive: true });
  for (const f of ["src/ui/App.tsx", "test/app.test.tsx", "src/ui/App.js", "test/app.test.js"]) writeFileSync(join(web, f), "");
  try {
    assert.deepEqual(findStray(dir).map((f) => relative(dir, f)).sort(), ["apps/web/src/ui/App.js", "apps/web/test/app.test.js"]);
  } finally { rmSync(dir, { recursive: true }); }
});

test("a repo with only apps/ (no packages/) is still scanned", () => {
  const dir = mkdtempSync(join(tmpdir(), "stray-js-"));
  mkdirSync(join(dir, "apps/web/src"), { recursive: true });
  for (const f of ["src/a.ts", "src/a.js"]) writeFileSync(join(dir, "apps/web", f), "");
  try { assert.deepEqual(findStray(dir).map((f) => relative(dir, f)), ["apps/web/src/a.js"]); } finally { rmSync(dir, { recursive: true }); }
});

test("node_modules and dist are not looked at", () => {
  const { dir, pkg } = fixture();
  mkdirSync(join(pkg, "src/node_modules"), { recursive: true });
  for (const f of ["src/node_modules/m.ts", "src/node_modules/m.js"]) writeFileSync(join(pkg, f), "");
  mkdirSync(join(pkg, "dist")); writeFileSync(join(pkg, "dist/a.js"), ""); writeFileSync(join(pkg, "dist/a.ts"), "");
  try { assert.deepEqual(findStray(dir), []); } finally { rmSync(dir, { recursive: true }); }
});

test("the CLI exits 1 on stray files and --fix deletes only them", () => {
  // The CLI scans the repo it lives in, so run a copy of it inside the fixture.
  const { dir, pkg } = fixture();
  mkdirSync(join(dir, "tools"));
  writeFileSync(join(dir, "tools/stray-js.mjs"), readFileSync(join(root, "tools/stray-js.mjs")));
  writeFileSync(join(pkg, "src/a.js"), "");
  try {
    const cli = (...a) => spawnSync(process.execPath, [join(dir, "tools/stray-js.mjs"), ...a], { encoding: "utf8" });
    const r = cli();
    assert.equal(r.status, 1); assert.match(r.stderr, /packages\/p\/src\/a\.js/);
    assert.equal(cli("--fix").status, 0);
    assert.ok(!existsSync(join(pkg, "src/a.js")));
    for (const f of ["src/a.ts", "src/plain.js", "src/tool.mjs", "test/jsdom.d.ts"]) assert.ok(existsSync(join(pkg, f)), f);
    assert.equal(cli().status, 0);
  } finally { rmSync(dir, { recursive: true }); }
});

// The wiring: every TypeScript package's vitest config refuses to run with stale compiled files, and a stray
// `tsc -p tsconfig.json` (the non-build config) can't write them in the first place.
test("every package's vitest config calls assertNoStrayJs", () => {
  for (const p of PACKAGES) {
    const cfg = join(root, "packages", p, "vitest.config.ts");
    assert.ok(existsSync(cfg), `${p} has a vitest.config.ts`);
    assert.match(readFileSync(cfg, "utf8"), /assertNoStrayJs\(import\.meta\.url\)/, `${p}/vitest.config.ts`);
  }
});

// Root and tools/test-target.sh runs go through vitest.config.mts: each package's project must extend that package's
// config, or its guard never fires there (lead #297: contract ran as `pkg("packages/contract", false)`).
test("the root vitest.config.mts runs every package on its own vitest.config.ts", () => {
  const rootCfg = readFileSync(join(root, "vitest.config.mts"), "utf8");
  for (const p of PACKAGES) {
    assert.match(rootCfg, new RegExp(`pkg\\("packages/${p}", "vitest\\.config\\.ts"`), `vitest.config.mts project for ${p}`);
  }
});

// [automapal-orcie-be-2] lead #327: when the guard stops `vitest list`, tools/test-target.sh shows its error (naming the
// stale file) instead of dropping it and reporting "has no project". Runs a copy of the script on a fake vitest.
test("tools/test-target.sh passes the guard's error through when vitest can't load the config", () => {
  const dir = mkdtempSync(join(tmpdir(), "test-target-"));
  try {
    mkdirSync(join(dir, "tools")); mkdirSync(join(dir, "node_modules/.bin"), { recursive: true }); mkdirSync(join(dir, "packages/contract"), { recursive: true });
    writeFileSync(join(dir, "tools/test-target.sh"), readFileSync(join(root, "tools/test-target.sh")));
    const fake = join(dir, "node_modules/.bin/vitest");
    writeFileSync(fake, "#!/bin/sh\necho 'Error: 1 stale compiled file(s) sit next to their .ts source:' >&2\necho '  packages/contract/src/x.js' >&2\nexit 1\n", { mode: 0o755 });
    for (const target of ["packages/contract", "contract", "--list"]) {
      const r = spawnSync("bash", [join(dir, "tools/test-target.sh"), target], { encoding: "utf8" });
      assert.equal(r.status, 2, target);
      assert.match(r.stderr, /stale compiled file[\s\S]*packages\/contract\/src\/x\.js/, target);
      assert.doesNotMatch(r.stderr, /no project/, target);
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test("the non-build tsconfig.json of agent, cloud, relay and server can't emit", () => {
  for (const p of PACKAGES.filter((x) => x !== "contract")) {
    const cfg = JSON.parse(readFileSync(join(root, "packages", p, "tsconfig.json"), "utf8"));
    assert.equal(cfg.compilerOptions?.noEmit, true, `${p}/tsconfig.json noEmit`);
  }
});

test("local CI runs the check and its tests", () => {
  const ci = readFileSync(join(root, "tools/local-ci.sh"), "utf8");
  assert.match(ci, /node --test tools\/stray-js\.test\.mjs/);
  assert.match(ci, /node tools\/stray-js\.mjs \|\|/);
});
