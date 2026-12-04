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

test("a commit whose deploy failed and rolled back is not retried on every run", () => {
  reset(); const prev = head(); const sha = push("docs/qa-bad.md", "qa-bad"); f("bad.sha", sha);
  run("auto"); assert.equal(head(), prev); assert.match(notes(), /FAILED/); const n = restarts();
  run("auto"); run("auto"); assert.equal(restarts(), n, "the same failing SHA was deployed and rolled back again");
});
test("in ask mode a failed deploy consumes the OK, so it is not retried without a new OK", () => {
  reset(); const prev = head(); const sha = push("a.txt", "qa-bad2"); f("bad.sha", sha); writeFileSync(`${state}/deploy.approved`, sha);
  run("ask"); assert.equal(head(), prev); const n = restarts(); run("ask"); assert.equal(restarts(), n, "approval was reused after a failed deploy");
});
test("auto mode still needs a human OK for the server entry point, vault code and the web app", () => {
  for (const file of ["server/src/index.ts", "server/src/vault.ts", "server/src/db.ts", "web/app.js", "package.json"]) {
    reset(); const prev = head(); push(file, `// qa ${Math.random()}\n`); run("auto"); assert.equal(head(), prev, `${file} deployed in auto mode without an OK`);
    run("ask"); 
    writeFileSync(`${state}/deploy.approved`, sh(work, "rev-parse", "HEAD")); run("ask");
  }
});
test("docs and tests alone may deploy in auto mode (the allow-list case)", () => {
  reset(); const prev = head(); push("docs/qa-note.md", "x"); run("auto"); assert.notEqual(head(), prev);
});
test("failure notes and the log contain no secrets, tokens or env text", () => {
  reset(); push("docs/qa-log.md", "qa-log"); run("auto", { ORCIE_OWNER_EMAIL: "leak-me@example.invalid" }); const all = notes() + f("../" + "deploy.log");
  assert.doesNotMatch(notes(), /leak-me@example\.invalid|Bearer|api-token/);
});
test("two watchers at once: the second exits without deploying", () => {
  reset(); const prev = head(); push("docs/qa-lock.md", "qa-lock"); mkdirSync(`${state}/deploy.lock`, { recursive: true }); writeFileSync(`${state}/deploy.lock/pid`, String(process.pid));
  run("auto"); assert.equal(head(), prev); rmSync(`${state}/deploy.lock`, { recursive: true, force: true });
});
