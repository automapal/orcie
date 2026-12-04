import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const root = mkdtempSync(`${tmpdir()}/orcie-deploy-`), origin = `${root}/origin.git`, repo = `${root}/repo`, work = `${root}/work`, state = `${root}/state`, bin = `${root}/bin`;
const SCRIPT = new URL("../../scripts/deploy-watch.sh", import.meta.url).pathname, OWNER_EMAIL = "secret-owner@example.invalid";
const sh = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
let srv: ChildProcess, PORT = 0; 
const f = (n: string, v?: string) => v === undefined ? (existsSync(`${root}/${n}`) ? readFileSync(`${root}/${n}`, "utf8").trim() : "") : writeFileSync(`${root}/${n}`, v);
const script = (name: string, body: string) => { writeFileSync(`${bin}/${name}`, `#!/bin/bash\n${body}\n`); chmodSync(`${bin}/${name}`, 0o755); };

before(async () => {
  mkdirSync(bin, { recursive: true }); mkdirSync(state, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]); execFileSync("git", ["clone", "-q", origin, work], { stdio: "ignore" });
  writeFileSync(`${work}/a.txt`, "1"); sh(work, "add", "."); sh(work, "commit", "-qm", "one"); sh(work, "push", "-q", "origin", "main");
  execFileSync("git", ["clone", "-q", origin, repo], { stdio: "ignore" });
  script("gh", `case "$2" in *"/pulls") case "$*" in *'.base.ref == "main"'*) echo "$(cat ${root}/prs 2>/dev/null || echo 1)";; *) echo 0;; esac;; *"/check-runs") echo "$(cat ${root}/ci 2>/dev/null || echo success)";; esac`);
  script("notify", `echo "$*" >> ${root}/notes.log`);
  script("restart", `git -C ${repo} rev-parse HEAD > ${root}/running.sha; echo restart >> ${root}/restarts.log`);
  script("pass", "exit 0"); script("fail", "exit 1");
  writeFileSync(`${root}/health-server.mjs`, `import { createServer } from "node:http"; import { readFileSync, existsSync } from "node:fs";
    const f = (n) => existsSync("${root}/" + n) ? readFileSync("${root}/" + n, "utf8").trim() : "";
    const s = createServer((req, res) => { if (req.url === "/healthz") { const bad = f("bad.sha"); res.writeHead(bad && f("running.sha") === bad ? 500 : 200).end("{}"); } else if (req.url === "/api/state" || req.url === "/api/me") res.writeHead(f("smoke.break") ? 200 : 401).end("{}"); else if (req.url === "/auth/stub") res.writeHead(f("smoke.stub") ? 200 : 404).end("{}"); else if (req.url === "/api/activity") res.writeHead(200).end(f("busy.json") || '{"busy":[],"typing":[]}'); else res.writeHead(404).end(); });
    s.listen(0, "127.0.0.1", () => console.log(s.address().port));`);
  srv = spawn("node", [`${root}/health-server.mjs`], { stdio: ["ignore", "pipe", "inherit"] });
  PORT = await new Promise<number>((r) => srv.stdout!.once("data", (d) => r(Number(String(d).trim()))));
});
after(() => { srv?.kill(); rmSync(root, { recursive: true, force: true }); });

const push = (file: string, content: string, msg = "change") => { mkdirSync(`${work}/${file.split("/").slice(0, -1).join("/") || "."}`, { recursive: true }); writeFileSync(`${work}/${file}`, content); sh(work, "add", "."); sh(work, "commit", "-qm", msg); sh(work, "push", "-q", "origin", "main"); return sh(work, "rev-parse", "HEAD"); };
const run = (mode: string | null, env: Record<string, string> = {}) => {
  if (mode === null) rmSync(`${state}/deploy.mode`, { force: true }); else writeFileSync(`${state}/deploy.mode`, mode);
  return spawnSync("bash", [SCRIPT], { encoding: "utf8", env: { ...process.env, ORCIE_REPO: repo, ORCIE_DIR: state, ORCIE_DEPLOY_GH: `${bin}/gh`, ORCIE_DEPLOY_NOTIFY: `${bin}/notify`, ORCIE_DEPLOY_RESTART: `${bin}/restart`, ORCIE_DEPLOY_TEST: `${bin}/pass`,
    ORCIE_DEPLOY_HEALTH: `http://127.0.0.1:${PORT}/healthz`, ORCIE_DEPLOY_ACTIVITY: `http://127.0.0.1:${PORT}/api/activity`, ORCIE_DEPLOY_HEALTH_TIMEOUT: "3", ORCIE_DEPLOY_IDLE_TIMEOUT: "2", ORCIE_OWNER_EMAIL: OWNER_EMAIL, ...env } });
};
const head = () => sh(repo, "rev-parse", "HEAD"), notes = () => f("notes.log"), restarts = () => (f("restarts.log").match(/restart/g) ?? []).length;
const reset = () => { for (const n of ["prs", "ci", "busy.json", "bad.sha", "running.sha", "smoke.break", "smoke.stub"]) rmSync(`${root}/${n}`, { force: true }); for (const n of ["deploy.approved", "deploy.asked", "deploy.failed"]) rmSync(`${state}/${n}`, { force: true });
  sh(repo, "fetch", "-q", "origin"); sh(repo, "reset", "-q", "--hard", "origin/main"); writeFileSync(`${state}/deployed-sha`, head()); }; 

test("disabled by default: with no deploy.mode nothing happens, even with a new green commit", () => {
  reset(); const before = head(); push("docs/a.md", "2"); const r = run(null); assert.equal(r.status, 0); assert.equal(head(), before); assert.equal(restarts(), 0);
  writeFileSync(`${state}/deploy.mode`, "off"); assert.equal(run("off").status, 0); assert.equal(head(), before);
});
test("auto mode: a merged PR with green npm-test on that SHA deploys: fast-forward, restart, healthy, recorded", () => {
  reset(); const sha = push("docs/a.md", "deploy-me"); const r = run("auto"); assert.equal(r.status, 0, r.stderr);
  assert.equal(head(), sha); assert.equal(restarts(), 1); assert.equal(readFileSync(`${state}/deployed-sha`, "utf8").trim(), sha); assert.match(notes(), /deployed/);
});
test("nothing new: no restart", () => { const n = restarts(); run("auto"); assert.equal(restarts(), n); });
test("refuses a commit that is not from a merged pull request, and one whose npm-test is red or missing", () => {
  reset(); const prev = head(); push("docs/a.md", "3");
  f("prs", "0"); run("auto"); assert.equal(head(), prev); assert.match(notes(), /not from a merged pull request/);
  f("prs", "1"); f("ci", "bad"); run("auto"); assert.equal(head(), prev); assert.match(notes(), /npm-test is not green/);
  f("ci", "none"); run("auto"); assert.equal(head(), prev);
});
test("tests that fail in the temp worktree stop the deploy", () => {
  reset(); push("docs/a.md", "tests-fail"); const prev = head(); const r = run("auto", { ORCIE_DEPLOY_TEST: `${bin}/fail` }); assert.equal(r.status, 0); assert.equal(head(), prev); assert.match(notes(), /npm test failed/);
});
test("a busy agent postpones the deploy and says so; an idle one lets it through", () => {
  reset(); push("docs/a.md", "busy"); const prev = head(); f("busy.json", '{"busy":[{"agent":"alice","conversations":["dm:alice"]}]}');
  run("auto"); assert.equal(head(), prev); assert.match(notes(), /stayed busy/);
  f("busy.json", ""); run("auto"); assert.notEqual(head(), prev);
});
test("ask mode needs a human OK for the exact SHA, asks once, and the OK is single-use", () => {
  reset(); const prev = head(); const sha = push("docs/a.md", "4");
  run("ask"); assert.equal(head(), prev); assert.match(notes(), new RegExp(`${sha}.*needs the owner's OK`)); const asked = (notes().match(/needs the owner's OK/g) ?? []).length;
  run("ask"); assert.equal((notes().match(/needs the owner's OK/g) ?? []).length, asked); 
  writeFileSync(`${state}/deploy.approved`, "0".repeat(40)); run("ask"); assert.equal(head(), prev); 
  writeFileSync(`${state}/deploy.approved`, sha); run("ask"); assert.equal(head(), sha); assert.equal(existsSync(`${state}/deploy.approved`), false);
});
test("auto mode is an ALLOW-list: everything outside docs/, server/test/ and *.md needs the owner (web, vault, db, workflows, anything new)", () => {
  for (const p of [".github/workflows/x.yml", "cli/orcie", "harness/run.sh", "server/src/authz.ts", "server/src/index.ts", "server/src/vault.ts", "server/src/db.ts", "web/app.js", "package.json", "package-lock.json", "server/package.json", "scripts/deploy-watch.sh", "brand-new/thing.txt"]) {
    reset(); const prev = head(); const sha = push(p, `x${Math.random()}`, `touch ${p}`);
    run("auto"); assert.equal(head(), prev, p); assert.match(notes(), /needs the owner's OK/);
    writeFileSync(`${state}/deploy.approved`, sha); run("auto"); assert.equal(head(), sha, p);
  }
});
test("a deploy whose health check fails is rolled back to the previous SHA and reported", () => {
  reset(); const prev = head(); const bad = push("docs/a.md", "bad"); f("bad.sha", bad);
  const r = run("auto"); assert.equal(r.status, 0); assert.equal(head(), prev); assert.equal(readFileSync(`${state}/deployed-sha`, "utf8").trim(), prev);
  assert.match(notes(), new RegExp(`FAILED ${bad}.*rolled back to ${prev}`)); assert.equal(readFileSync(`${state}/deploy.failed`, "utf8").trim(), bad);
});
test("if the rollback is not healthy either, it says a human is needed", () => {
  reset(); push("docs/a.md", "bad2"); const r = run("auto", { ORCIE_DEPLOY_HEALTH: "http://127.0.0.1:1/healthz" }); 
  assert.equal(r.status, 0); assert.match(notes(), /AND the rollback .* not healthy: needs a human/);
});
test("a second watcher exits at once while one holds the lock; a stale lock from a dead process is cleared", () => {
  reset(); const prev = head(); push("docs/a.md", "5"); mkdirSync(`${state}/deploy.lock`, { recursive: true }); writeFileSync(`${state}/deploy.lock/pid`, String(process.pid));
  run("auto"); assert.equal(head(), prev); 
  writeFileSync(`${state}/deploy.lock/pid`, "999999"); run("auto"); assert.notEqual(head(), prev); assert.equal(existsSync(`${state}/deploy.lock`), false);
});
test("untracked files (such as WORK_ORDER_*.md) do not block a deploy, but a modified tracked file does", () => {
  reset(); writeFileSync(`${repo}/WORK_ORDER_1.md`, "notes"); const sha = push("docs/a.md", "6"); run("auto"); assert.equal(head(), sha); assert.equal(existsSync(`${repo}/WORK_ORDER_1.md`), true); 
  reset(); writeFileSync(`${repo}/a.txt`, "locally edited"); const prev = head(); push("docs/a.md", "7"); run("auto"); assert.equal(head(), prev); assert.match(notes(), /local changes/);
  sh(repo, "checkout", "-q", "--", "a.txt"); rmSync(`${repo}/WORK_ORDER_1.md`, { force: true });
});
test("the OK message says only the owner can approve and that an agent must not approve its own change", () => {
  reset(); push("docs/a.md", "8"); run("ask"); assert.match(notes(), /Only a message from the owner in #orcie/); assert.match(notes(), /must not approve its own change/);
});
test("logs and room posts never contain the owner email, tokens or env contents", () => {
  const all = notes() + f("../state/deploy.log"); assert.doesNotMatch(all, new RegExp(OWNER_EMAIL)); assert.doesNotMatch(all, /Bearer|api-token|password/i);
});

test("auto mode deploys docs, tests and markdown without an OK", () => {
  for (const p of ["docs/new.md", "server/test/x.test.ts", "README.md", "docs/deep/er/page.md"]) { reset(); const sha = push(p, `x${Math.random()}`, `safe ${p}`); run("auto"); assert.equal(head(), sha, p); }
});
test("a commit that failed is not retried on every run; a newer SHA is tried; clearing deploy.failed re-allows it", () => {
  reset(); const bad = push("docs/a.md", "boom"); f("bad.sha", bad); run("auto"); const n = restarts(); assert.match(notes(), /FAILED/);
  run("auto"); run("auto"); assert.equal(restarts(), n, "no second attempt on the same failed commit");
  f("bad.sha", ""); const good = push("docs/a.md", "fixed"); run("auto"); assert.equal(head(), good); 
});
test("the approval is consumed when the attempt starts: a failed deploy is not retried on the same OK", () => {
  reset(); const bad = push("web/x.js", "bad"); f("bad.sha", bad); writeFileSync(`${state}/deploy.approved`, bad); run("ask");
  assert.equal(existsSync(`${state}/deploy.approved`), false); const n = restarts(); run("ask"); assert.equal(restarts(), n);
});
test("auth smoke checks: a version that answers /healthz but serves /api/state without a login, or has the stub on, is rolled back", () => {
  for (const sw of ["smoke.break", "smoke.stub"]) { reset(); const prev = head(); const sha = push("docs/a.md", sw); f(sw, "1"); run("auto"); assert.equal(head(), prev, sw); assert.match(notes(), new RegExp(`FAILED ${sha}.*rolled back`)); rmSync(`${root}/${sw}`, { force: true }); rmSync(`${state}/deploy.failed`, { force: true }); }
});
test("the merged-PR check requires the base branch (a PR merged into another branch does not qualify)", () => {
  reset(); const prev = head(); push("docs/a.md", "other-base"); run("auto", { ORCIE_DEPLOY_BRANCH: "main" }); assert.notEqual(head(), prev); 
  const g = readFileSync(`${bin}/gh`, "utf8"); assert.match(g, /base\.ref == "main"/);
});
test("never rolls back to a commit older than the minimum safe SHA, and refuses to deploy over one on a public host", () => {
  reset(); const first = sh(repo, "rev-list", "--max-parents=0", "HEAD"); const tip = head(); 
  const pubSha = push("docs/a.md", "pub"); sh(repo, "fetch", "-q", "origin"); sh(repo, "reset", "-q", "--hard", first); writeFileSync(`${state}/deployed-sha`, first);
  writeFileSync(`${state}/deploy.approved`, pubSha); 
  const r = run("auto", { ORCIE_DEPLOY_MIN_SAFE_SHA: tip, ORCIE_PUBLIC_HOST: "orcie.example.invalid" }); assert.equal(r.status, 0); assert.match(notes(), /minimum safe SHA.*public host/); assert.equal(head(), first);
  const bad = push("docs/a.md", "unsafe-prev"); f("bad.sha", bad); writeFileSync(`${state}/deploy.approved`, bad); sh(repo, "fetch", "-q", "origin"); sh(repo, "reset", "-q", "--hard", first); writeFileSync(`${state}/deployed-sha`, first); rmSync(`${state}/deploy.failed`, { force: true });
  const r2 = run("auto", { ORCIE_DEPLOY_MIN_SAFE_SHA: tip }); assert.equal(r2.status, 0); 
  assert.match(notes(), /NOT rolling back to code without authorization/); assert.notEqual(head(), first);
});
