#!/usr/bin/env node
// #680 slice 2 [automapal-orcie-be-2]: run only the test targets a change touches (rule 3, #677), through tools/test-target.sh.
//   node tools/test-changed.mjs                      the commits since origin/main, plus what isn't committed
//   node tools/test-changed.mjs --base A --head B    the files changed from A to B
//   node tools/test-changed.mjs --dry                print the targets, don't run them
// A package folder a change touches runs its projects of the root vitest.config.mts in full; a change only inside one of its
// test folders (apps/web/test/chat/...) runs just that folder's project (web/chat) when there is one. Its direct dependents (an @orcie/*
// dependency in their package.json) run only their tests that `vitest related` finds reaching the change; they import its built
// dist, so the changed source files are given as their dist paths (not built: the dependent runs in full).
// A change to the root config (package.json, the lockfile, vitest.config.mts, tsconfig*, .nvmrc), tools/test-target.sh or this
// file runs every target (other tools/ scripts have their own sh/node tests and run nothing here); one to
// vitest.config.mts, tools/test-target.sh or this file also runs this picker's own tests (tools/test-changed.test.mjs) first.
// Pre-push runs it only with ORCIE_PRE_PUSH_TESTS=1 (opt-in): on a server change `vitest related` still reaches nearly every
// server test (they all import server.ts), so it saves nothing there yet.
// ORCIE_TEST_WORKERS caps the workers (default 4), as in tools/test-target.sh.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;
const PACKAGE_PARENTS = ["packages", "apps"];

/** The package folders of the repo, with their npm name and their @orcie/* dependencies. */
export function readPackages(root) {
  const out = [];
  for (const parent of PACKAGE_PARENTS) {
    const at = join(root, parent);
    if (!existsSync(at)) continue;
    for (const name of readdirSync(at).sort()) {
      const pj = join(at, name, "package.json");
      if (!existsSync(pj)) continue;
      const p = JSON.parse(readFileSync(pj, "utf8"));
      const deps = Object.keys({ ...p.dependencies, ...p.devDependencies }).filter((d) => d.startsWith("@orcie/"));
      out.push({ dir: `${parent}/${name}`, name: p.name, deps });
    }
  }
  return out;
}

/** A source file of a package as its dependents load it: src/x.ts → dist/src/x.js (tsc keeps the folder). */
export function distPath(file) {
  const m = /^((?:packages|apps)\/[^/]+)\/(src\/.+)\.(ts|tsx|mts|cts)$/.exec(file);
  if (!m) return undefined;
  const ext = m[3] === "mts" ? "mjs" : m[3] === "cts" ? "cjs" : "js";
  return `${m[1]}/dist/${m[2]}.${ext}`;
}

const PICKER = /^(vitest\.config\.mts|tools\/test-target\.sh|tools\/test-changed(\.test)?\.mjs)$/;
const ROOT_CONFIG = /^(package\.json|package-lock\.json|vitest\.config\.[cm]?[jt]s|tsconfig[^/]*\.json|\.nvmrc|tools\/test-target\.sh|tools\/test-changed\.mjs)$/;

/**
 * The targets for a list of changed files (repo-relative): `[{ project, related? }]`, sorted by project. `related` (files for
 * `vitest related`) is set when only a dependent's tests reaching them need to run; without it the project runs in full.
 * `projects` is every project name of the root config (tools/test-target.sh --list); a package's projects are the one named
 * after its folder, or the ones under `<folder>/` (server/peers, ...); a file in `<package>/test/<f>/` picks only the project
 * `<folder>/<f>` when it exists (web/chat). A package with no project (e2e) adds nothing.
 * `built(path)` says whether a dist file exists. `full` is the root config or tools file that makes everything run.
 * `selfTest` is true when the picker itself (or the config and script it reads) changed, so its own node tests run too.
 */
export function plan(changed, packages, projects, built = () => true) {
  const of = (dir) => { const n = dir.split("/").pop(); return projects.filter((p) => p === n || p.startsWith(`${n}/`)); };
  const pkgOf = (f) => packages.find((p) => f.startsWith(`${p.dir}/`));
  const whole = new Set(), related = new Map(), touched = new Set();
  const fullBy = changed.find((f) => ROOT_CONFIG.test(f));
  const selfTest = changed.some((f) => PICKER.test(f));
  if (fullBy) return { full: fullBy, selfTest, touched: [], targets: projects.map((project) => ({ project })) };
  for (const f of changed) {
    if (!CODE.test(f) || f.includes("/dist/") || f.includes("/node_modules/")) continue;
    const p = pkgOf(f);
    if (!p) continue;
    touched.add(p.dir);
    const folder = f.slice(p.dir.length).match(/^\/test\/([^/]+)\//)?.[1];
    const own = folder && `${p.dir.split("/").pop()}/${folder}`;
    if (own && projects.includes(own)) whole.add(own);
    else of(p.dir).forEach((x) => whole.add(x));
    const dist = distPath(f);
    for (const d of packages.filter((d) => d.deps.includes(p.name))) {
      for (const x of of(d.dir)) {
        if (!dist || !built(dist)) { whole.add(x); continue; }
        if (!related.has(x)) related.set(x, new Set());
        related.get(x).add(dist);
      }
    }
  }
  const targets = [...whole].map((project) => ({ project }));
  for (const [project, files] of related) if (!whole.has(project)) targets.push({ project, related: [...files].sort() });
  targets.sort((x, y) => x.project.localeCompare(y.project));
  return { full: undefined, selfTest, touched: [...touched].sort(), targets };
}

function changedFiles(root, base, head) {
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
  const from = base ?? git("merge-base", "origin/main", head ?? "HEAD").trim();
  const names = git("diff", "--name-only", "--diff-filter=d", from, ...(head ? [head] : [])).split("\n");
  if (!head) names.push(...git("ls-files", "--others", "--exclude-standard").split("\n")); // new, not yet added
  return [...new Set(names.filter(Boolean))].filter((f) => existsSync(join(root, f)));
}

function projectNames(root) {
  const out = execFileSync(join(root, "tools/test-target.sh"), ["--list"], { cwd: root, encoding: "utf8" });
  return out.split("\n").filter(Boolean);
}

function main(argv) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const target = join(root, "tools/test-target.sh");
  const p = plan(changedFiles(root, arg("--base"), arg("--head")), readPackages(root), projectNames(root), (f) => existsSync(join(root, f)));
  const failed = [];
  if (p.selfTest) {
    console.log("test-changed: the picker changed, node --test tools/test-changed.test.mjs");
    if (!argv.includes("--dry") && spawnSync(process.execPath, ["--test", join(root, "tools/test-changed.test.mjs")], { cwd: root, stdio: "inherit" }).status !== 0) failed.push("tools/test-changed.test.mjs");
  }
  if (!p.targets.length && !failed.length) { console.log("test-changed: no package code changed, no tests to run"); return 0; }
  console.log(p.full ? `test-changed: ${p.full} changed, every target runs` : `test-changed: ${p.touched.join(", ")} changed`);
  for (const t of p.targets) {
    const args = [t.project, ...(t.related ? ["--related", ...t.related] : [])];
    console.log(`test-changed: tools/test-target.sh ${t.related ? `${t.project} --related (${t.related.length} files)` : t.project}`);
    if (argv.includes("--dry")) continue;
    const started = Date.now();
    const r = spawnSync(target, args, { cwd: root, stdio: "inherit" });
    console.log(`test-changed: ${t.project} ${r.status === 0 ? "passed" : "FAILED"} in ${Math.round((Date.now() - started) / 1000)} s`);
    if (r.status !== 0) failed.push(t.project);
  }
  if (failed.length) { console.error(`test-changed: failed: ${failed.join(", ")}`); return 1; }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
