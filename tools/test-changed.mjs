#!/usr/bin/env node
// #680 slice 2 [automapal-orcie-be-2]: the tests a change needs, run on their own targets (rule 3, #677).
//   node tools/test-changed.mjs                      the commits since origin/main, plus what isn't committed
//   node tools/test-changed.mjs --base A --head B    the files changed from A to B
//   node tools/test-changed.mjs --dry                print the vitest command, don't run it
// For each package folder a change touches, its projects of the root vitest.config.mts run `vitest related` on the changed files,
// so only the tests whose import graph reaches them run. Its direct dependents (an @orcie/* dependency in their package.json) run
// too: they import the package's built dist, so the changed source files are given to them as their dist paths.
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

/**
 * What to run for a list of changed files (repo-relative): the projects (by name) and the files to give `vitest related`.
 * `projects` is every project name of the root config (tools/test-target.sh --list); a package's projects are the one named
 * after its folder, or the ones under `<folder>/` (server/peers, ...). A package with no project (e2e) adds nothing.
 */
export function plan(changed, packages, projects) {
  const of = (dir) => { const n = dir.split("/").pop(); return projects.filter((p) => p === n || p.startsWith(`${n}/`)); };
  const pkgOf = (f) => packages.find((p) => f.startsWith(`${p.dir}/`));
  const pick = new Set(), files = new Set(), touched = new Set();
  for (const f of changed) {
    if (!CODE.test(f) || f.includes("/dist/") || f.includes("/node_modules/")) continue;
    const p = pkgOf(f);
    if (!p) continue;
    touched.add(p.dir);
    const own = of(p.dir);
    if (own.length) { own.forEach((x) => pick.add(x)); files.add(f); }
    const dist = distPath(f);
    for (const d of packages.filter((d) => d.deps.includes(p.name))) {
      const theirs = of(d.dir);
      if (!theirs.length) continue;
      theirs.forEach((x) => pick.add(x));
      files.add(dist ?? f);
    }
  }
  return { touched: [...touched].sort(), projects: [...pick].sort(), files: [...files].sort() };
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
  const dry = argv.includes("--dry");
  const workers = process.env.ORCIE_TEST_WORKERS ?? "4";
  if (!/^[1-9][0-9]*$/.test(workers)) { console.error(`test-changed: ORCIE_TEST_WORKERS must be a positive number, not '${workers}'`); return 2; }
  const vitest = join(root, "node_modules/.bin/vitest");
  if (!existsSync(vitest)) { console.error("test-changed: node_modules/.bin/vitest is missing; run npm ci first"); return 2; }
  const p = plan(changedFiles(root, arg("--base"), arg("--head")), readPackages(root), projectNames(root));
  if (!p.files.length) { console.log("test-changed: no package code changed, no tests to run"); return 0; }
  const missing = p.files.filter((f) => f.includes("/dist/") && !existsSync(join(root, f)));
  if (missing.length) console.error(`test-changed: not built, so their dependents' tests can't be picked by them (npm run build -w <package>): ${missing.join(" ")}`);
  const args = ["related", "--run", "--passWithNoTests", "--maxWorkers", workers, ...p.projects.flatMap((x) => ["--project", x]), ...p.files];
  console.log(`test-changed: ${p.touched.join(", ")} → ${p.projects.join(", ")}`);
  if (dry) { console.log(["vitest", ...args].join(" ")); return 0; }
  return spawnSync(vitest, args, { cwd: root, stdio: "inherit" }).status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
