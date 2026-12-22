// Tests for tools/test-changed.mjs (node --test tools/test-changed.test.mjs). [automapal-orcie-be-2]
import assert from "node:assert/strict";
import { test } from "node:test";
import { distPath, plan, readPackages } from "./test-changed.mjs";

const root = new URL("..", import.meta.url).pathname;
const packages = readPackages(root);
const projects = ["agent", "cloud", "contract", "relay", "server/listeners", "server/peers", "server/units", "web"];

test("reads the repo's packages and their @orcie dependencies", () => {
  const server = packages.find((p) => p.dir === "packages/server");
  assert.equal(server?.name, "@orcie/server");
  assert.ok(server.deps.includes("@orcie/contract"));
  assert.ok(packages.some((p) => p.dir === "apps/web"));
});

test("a server source file runs the server's three projects, related to that file only", () => {
  const p = plan(["packages/server/src/domain/totp.ts"], packages, projects);
  assert.deepEqual(p.projects, ["server/listeners", "server/peers", "server/units"]);
  assert.deepEqual(p.files, ["packages/server/src/domain/totp.ts"]);
});

test("a contract source file runs contract and its direct dependents, who get it as its dist path", () => {
  const p = plan(["packages/contract/src/routes.ts"], packages, projects);
  for (const x of ["contract", "relay", "cloud", "web", "server/units"]) assert.ok(p.projects.includes(x), x);
  assert.ok(!p.projects.includes("agent"), "agent doesn't depend on contract");
  assert.deepEqual(p.files, ["packages/contract/dist/src/routes.js", "packages/contract/src/routes.ts"]);
});

test("docs, a package with no project, and files outside packages run nothing", () => {
  const p = plan(["docs/spec/01.md", "packages/server/README.md", "tools/e2e.sh", "packages/e2e/tests/x.spec.ts"], packages, projects);
  assert.deepEqual(p, { touched: ["packages/e2e"], projects: [], files: [] });
});

test("a web file runs only web", () => {
  assert.deepEqual(plan(["apps/web/src/CloudSection.tsx"], packages, projects).projects, ["web"]);
});

test("dist paths keep the folder and map the extension", () => {
  assert.equal(distPath("packages/contract/src/a/b.ts"), "packages/contract/dist/src/a/b.js");
  assert.equal(distPath("packages/relay/src/x.mts"), "packages/relay/dist/src/x.mjs");
  assert.equal(distPath("packages/contract/test/a.test.ts"), undefined);
});
