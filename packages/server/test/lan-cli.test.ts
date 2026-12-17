// D136: `orcie lan on` and `orcie lan link` say when two-step isn't set up (it can't be set up over the home network).
// Platform-neutral. Author: automapal-backend-dev-2.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lanCommand, type Deps } from "../src/cli/ops.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";

let root = "", dataDir = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-lancli-")); dataDir = join(root, "data"); mkdirSync(dataDir);
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8089, mode: "fake", image: "orcie-agent:1", model: "m" }));
  writeFileSync(join(dataDir, "service-token"), "tok\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function world(status: unknown) {
  const out: string[] = [];
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: async () => ({ code: 0, stdout: "", stderr: "" }), portFree: async () => true,
    get: async (u) => (u.endsWith("/api/status") ? { status: 200, body: status } : undefined),
    post: async (u) => (u.includes("local-signin") ? { status: 200, body: { link: "http://10.0.0.5:7787/api/lan-signin?token=t" } } : { status: 200, body: {} }),
    spawnServer: () => 1, alive: () => false, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
  } as Deps;
  return { deps, text: () => out.join("\n") };
}
const SAYS = /Two-step sign-in isn't set up yet[\s\S]*can't be set up over the home network[\s\S]*127\.0\.0\.1:8089/;

describe("D136: lan on and lan link warn when two-step isn't set up", () => {
  it("both warn, with where to set it up", async () => {
    const on = world({ version: "1", build: "x", twoStep: false });
    expect(await lanCommand(on.deps, ["on", "--port=7911"])).toBe(0);
    expect(on.text()).toMatch(SAYS);
    writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8089, mode: "fake", image: "orcie-agent:1", model: "m", lanPort: 7911 }));
    const link = world({ version: "1", build: "x", twoStep: false });
    expect(await lanCommand(link.deps, ["link"])).toBe(0);
    expect(link.text()).toMatch(SAYS);
    expect(link.text()).toContain("lan-signin?token=");
  });
  it("say nothing when it is set up, or when the server is older and doesn't say", async () => {
    for (const status of [{ version: "1", build: "x", twoStep: true }, { version: "1", build: "x" }]) {
      const w = world(status);
      await lanCommand(w.deps, ["on", "--port=7911"]); await lanCommand(w.deps, ["link"]);
      expect(w.text()).not.toMatch(/Two-step sign-in isn't set up/);
    }
  });
});
