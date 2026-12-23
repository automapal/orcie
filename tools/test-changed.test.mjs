// Tests for tools/test-changed.mjs (node --test tools/test-changed.test.mjs). [automapal-orcie-be-2]
import assert from "node:assert/strict";
import { test } from "node:test";
import { distPath, plan, readPackages } from "./test-changed.mjs";

const root = new URL("..", import.meta.url).pathname;
const packages = readPackages(root);
const projects = ["agent", "cloud", "contract", "relay", "server/listeners", "server/peers", "server/units", "web/app", "web/chat"];

test("reads the repo's packages and their @orcie dependencies", () => {
  const server = packages.find((p) => p.dir === "packages/server");
  assert.equal(server?.name, "@orcie/server");
  assert.ok(server.deps.includes("@orcie/contract"));
  assert.ok(packages.some((p) => p.dir === "apps/web"));
});

const names = (p) => p.targets.map((t) => t.project);

test("a server source file runs the server's three projects in full", () => {
  const p = plan(["packages/server/src/domain/totp.ts"], packages, projects);
  assert.deepEqual(p.targets, [{ project: "server/listeners" }, { project: "server/peers" }, { project: "server/units" }]);
  assert.equal(p.full, undefined);
});

test("a contract source file runs contract in full and its direct dependents related to its dist path", () => {
  const p = plan(["packages/contract/src/routes.ts"], packages, projects);
  assert.deepEqual(p.targets.find((t) => t.project === "contract"), { project: "contract" });
  for (const x of ["relay", "cloud", "web/chat", "server/units"]) {
    assert.deepEqual(p.targets.find((t) => t.project === x), { project: x, related: ["packages/contract/dist/src/routes.js"] }, x);
  }
  assert.ok(!names(p).includes("agent"), "agent doesn't depend on contract");
});

test("a dependent runs in full when the dist isn't built, or the changed file isn't under src", () => {
  const p = plan(["packages/contract/src/routes.ts"], packages, projects, () => false);
  assert.deepEqual(p.targets.find((t) => t.project === "relay"), { project: "relay" });
  const q = plan(["packages/contract/test/x.test.ts"], packages, projects);
  assert.deepEqual(q.targets.find((t) => t.project === "relay"), { project: "relay" });
});

test("a dependent that also changed itself runs in full, once", () => {
  const p = plan(["packages/contract/src/routes.ts", "packages/relay/src/x.ts"], packages, projects);
  assert.deepEqual(p.targets.filter((t) => t.project === "relay"), [{ project: "relay" }]);
});

test("root config or tools changes run every target", () => {
  for (const f of ["vitest.config.mts", "package-lock.json", "package.json", "tsconfig.base.json", "tools/test-target.sh", "tools/test-changed.mjs"]) {
    const p = plan([f, "apps/web/src/a.tsx"], packages, projects);
    assert.equal(p.full, f);
    assert.deepEqual(p.targets, projects.map((project) => ({ project })), f);
  }
  assert.equal(plan(["packages/server/package.json"], packages, projects).full, undefined);
  for (const f of ["tools/e2e.sh", "tools/walk-226.sh", "tools/release-status.mjs", "tools/test-changed.test.mjs"]) {
    assert.equal(plan([f], packages, projects).full, undefined, f);
    assert.deepEqual(plan([f], packages, projects).targets, [], f);
  }
});

test("a change to the picker, its script or the root vitest config also runs the picker's own tests", () => {
  for (const f of ["vitest.config.mts", "tools/test-target.sh", "tools/test-changed.mjs", "tools/test-changed.test.mjs"]) {
    assert.equal(plan([f], packages, projects).selfTest, true, f);
  }
  for (const f of ["tools/e2e.sh", "package.json", "apps/web/src/a.tsx"]) assert.equal(plan([f], packages, projects).selfTest, false, f);
});

test("docs, a package with no project, and files outside packages run nothing", () => {
  const p = plan(["docs/spec/01.md", "packages/server/README.md", "packages/e2e/tests/x.spec.ts"], packages, projects);
  assert.deepEqual(p.targets, []);
});

test("a web source file runs every web folder", () => {
  assert.deepEqual(plan(["apps/web/src/CloudSection.tsx"], packages, projects).targets, [{ project: "web/app" }, { project: "web/chat" }]);
});

test("a change inside one test folder runs only that folder's project [automapal-orcie-fe]", () => {
  assert.deepEqual(plan(["apps/web/test/chat/send.test.ts"], packages, projects).targets, [{ project: "web/chat" }]);
  assert.deepEqual(plan(["apps/web/test/chat/send.test.ts", "apps/web/test/app/u2.test.tsx"], packages, projects).targets, [{ project: "web/app" }, { project: "web/chat" }]);
  // the shared setup, a folder with no project of its own, or a source file next to it: the whole package
  for (const f of ["apps/web/test/setup.ts", "apps/web/test/nope/x.test.ts"]) assert.deepEqual(names(plan([f], packages, projects)), ["web/app", "web/chat"], f);
  assert.deepEqual(names(plan(["apps/web/test/chat/send.test.ts", "apps/web/src/send.ts"], packages, projects)), ["web/app", "web/chat"]);
  // server's groups aren't folders yet: a server test still runs all three
  assert.equal(plan(["packages/server/test/totp.test.ts"], packages, projects).targets.length, 3);
});

test("dist paths keep the folder and map the extension", () => {
  assert.equal(distPath("packages/contract/src/a/b.ts"), "packages/contract/dist/src/a/b.js");
  assert.equal(distPath("packages/relay/src/x.mts"), "packages/relay/dist/src/x.mjs");
  assert.equal(distPath("packages/contract/test/a.test.ts"), undefined);
});
