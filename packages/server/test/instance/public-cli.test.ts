// `orcie public on|off|status|link` (L2.5): settings only; `up` passes them to the server as ORCIE_PUBLIC_HOST/PORT.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publicCommand, readSettings, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

let root: string, dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-pubcli-")); dataDir = join(root, "data"); mkdirSync(dataDir);
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8089, mode: "fake", image: "orcie-agent:1", model: "m" }));
  writeFileSync(join(dataDir, "service-token"), "tok\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function world(post?: (u: string) => { status: number; body: unknown } | undefined) {
  const out: string[] = []; const posted: string[] = [];
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: async () => ({ code: 0, stdout: "", stderr: "" }), portFree: async () => true,
    get: async () => undefined, post: async (u) => { posted.push(u); return post?.(u); },
    spawnServer: () => 1, alive: () => false, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
  };
  return { deps, out, posted };
}

describe("orcie public", () => {
  it("on saves the name and a port (default: Orcie's port + 1); off removes both; status says which", async () => {
    const w = world();
    expect(await publicCommand(w.deps, ["on", "App.Example.com"])).toBe(0);
    expect(readSettings(w.deps)).toMatchObject({ publicHost: "app.example.com", publicPort: 8090 });
    expect(w.out.join("\n")).toMatch(/127\.0\.0\.1:8090.*nowhere else[\s\S]*Two-step sign-in is required[\s\S]*orcie restart/);
    await publicCommand(w.deps, ["status"]);
    expect(w.out.at(-1)).toMatch(/https:\/\/app\.example\.com/);
    expect(await publicCommand(w.deps, ["on", "app.example.com", "--port=9000"])).toBe(0);
    expect(readSettings(w.deps)?.publicPort).toBe(9000);
    expect(await publicCommand(w.deps, ["off"])).toBe(0);
    const s = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(s["publicHost"]).toBeUndefined(); expect(s["publicPort"]).toBeUndefined();
  });
  it("refuses a bad name or port and changes nothing", async () => {
    const w = world();
    for (const a of [["on"], ["on", "127.0.0.1"], ["on", "localhost"], ["on", "a_b.example.com"], ["on", "app.example.com", "--port=8089"], ["on", "app.example.com", "--port=80"], ["sideways"]]) {
      expect(await publicCommand(w.deps, a)).toBe(1);
    }
    expect(readSettings(w.deps)?.publicHost).toBeUndefined();
  });
  it("link asks the local server for a public one-time link with the service token", async () => {
    let w = world();
    expect(await publicCommand(w.deps, ["link"])).toBe(1);
    await publicCommand(w.deps, ["on", "app.example.com"]);
    w = world((u) => (u.endsWith("/api/local-signin/new?public=1") ? { status: 200, body: { link: "https://app.example.com/api/public-signin?token=x" } } : undefined));
    expect(await publicCommand(w.deps, ["link"])).toBe(0);
    expect(w.posted).toEqual(["http://127.0.0.1:8089/api/local-signin/new?public=1"]);
    expect(w.out.at(-1)).toMatch(/https:\/\/app\.example\.com\/api\/public-signin\?token=x/);
    w = world(() => ({ status: 409, body: {} }));
    expect(await publicCommand(w.deps, ["link"])).toBe(1);
    expect(w.out.at(-1)).toMatch(/orcie restart/);
  });
});
