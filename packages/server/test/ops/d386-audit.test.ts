// #386 audit (Q40, "orcie reset releases the cloud name"), the Mac's half: reset asks the cloud to free the name with this Orcie's
// own key before anything it needs is deleted, and says plainly what happened. The cloud's half (free_name frees the name at once,
// the certificates are revoked, what an unreleased name does) is packages/cloud/test/d386-audit.test.ts.
// Author: [automapal-orcie-be]
import { generateKeyPairSync, verify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reset, type Deps, type ResetDeps } from "../../src/cli/ops.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createCloudSignIn, SIGN_DELETE } from "../../src/adapters/cloud-client.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";

let root: string; let dataDir: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "orcie-d386-")); dataDir = join(root, ".data"); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

type Cloud = Awaited<ReturnType<ResetDeps["deregister"]>>;
function world(cloud: Cloud) {
  const logs: string[] = [], order: string[] = [];
  mkdirSync(join(root, "home"), { recursive: true });
  mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, "orcie.db"), "x");
  const keyPath = join(root, "cfg", "server.key"); mkdirSync(join(root, "cfg"), { recursive: true }); writeFileSync(keyPath, "k");
  const runtime = new FakeRuntime();
  runtime.removeWorkspace = async () => { order.push("containers"); return { containers: 1, networks: 1, volumes: 1 }; };
  const d = {
    root, dataDir, workspaceId: "default", runtime, interactive: true, home: join(root, "home"), nodeVersion: "v24.22.3",
    log: (l: string) => logs.push(l), ask: async () => "reset", confirm: async () => true,
    run: async (_c: string, args: readonly string[]) => { if (args[1] === "rm") order.push("image"); return { code: 0, stdout: args[1] === "ls" ? "orcie-agent:1\n" : "", stderr: "" }; },
    portFree: async () => true, get: async () => undefined, post: async () => undefined, spawnServer: () => 0,
    alive: () => false, signal: () => undefined, sleep: async () => undefined,
  } as unknown as Deps;
  const r: ResetDeps = {
    deregister: async () => { order.push(`release (data there: ${existsSync(dataDir)}, key there: ${existsSync(keyPath)})`); return cloud; },
    autostartOff: async () => { order.push("login item off"); },
    deleteVm: async () => "none",
    keyPath,
  };
  return { d, r, logs, order, keyPath };
}

describe("#386 audit: orcie reset releases the cloud name", () => {
  it("(1) the release is asked for while the data and the key are still there, before any container, image or file goes", async () => {
    const w = world("deleted");
    expect(await reset(w.d, w.r)).toBe(0);
    expect(w.order).toEqual(["login item off", "release (data there: true, key there: true)", "containers", "image"]);
    expect(existsSync(dataDir)).toBe(false); expect(existsSync(w.keyPath)).toBe(false);
    expect(w.logs.join("\n")).toContain("cloud name released");
  });

  it("(2) a release the cloud doesn't confirm stops the reset with nothing removed, so it can simply be run again", async () => {
    for (const retry of ["cloud_unreachable", "request_expired", "cloud_refused", "cloud_not_updated"]) {
      const w = world({ retry });
      expect(await reset(w.d, w.r)).toBe(1);
      expect(w.order).toEqual(["login item off", "release (data there: true, key there: true)"]);
      expect(existsSync(join(dataDir, "orcie.db"))).toBe(true); expect(existsSync(w.keyPath)).toBe(true);
      expect(w.logs.join("\n")).toContain(retry);
      rmSync(root, { recursive: true, force: true });
    }
    const t = world("deleted"); t.r.deregister = async () => { throw new Error("boom"); }; // a throw is a retry too
    expect(await reset(t.d, t.r)).toBe(1);
    expect(existsSync(t.keyPath)).toBe(true);
  });

  it("(3) it asks the cloud to free the name (not hold it for a key it is about to delete), signed with the instance's own key", async () => {
    // The wiring: orcie reset's deregister passes freeName; the client turns it into free_name in the signed body.
    const orcie = readFileSync(new URL("../../src/cli/orcie.ts", import.meta.url), "utf8");
    const arm = orcie.slice(orcie.indexOf('case "reset": {'), orcie.indexOf("autostartOff:", orcie.indexOf('case "reset": {')));
    expect(arm).toMatch(/\.deregister\(id, \{ freeName: true \}\)/);
    const inst = generateKeyPairSync("ed25519"); const sent: Array<{ body: string; sig: string }> = [];
    const fetchFake = (async (_u: string, init: RequestInit) => {
      sent.push({ body: String(init.body), sig: (init.headers as Record<string, string>)["orcie-instance-signature"] ?? "" });
      return Response.json({ deleted: true });
    }) as unknown as typeof fetch;
    const dir = join(root, "c"); mkdirSync(dir, { recursive: true });
    const c = createCloudSignIn({ store: openSqliteCloud(dir), root: generateKeyPairSync("ed25519").publicKey, instanceKey: inst.privateKey,
      instancePublic: inst.publicKey.export({ type: "spki", format: "der" }).subarray(12), nowS: () => 1_800_000_000, nowMs: () => 1_800_000_000_000,
      base: "https://cloud.test", fetch: fetchFake });
    expect(await c.deregister("inst_abc", { freeName: true })).toEqual({ result: "deleted" });
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ instance_id: "inst_abc", free_name: true });
    expect(verify(null, Buffer.from(SIGN_DELETE + sent[0]!.body), inst.publicKey, Buffer.from(sent[0]!.sig, "base64url"))).toBe(true);
  });

  it("(4) a cloud with no record of it goes on, and says so", async () => {
    const w = world("unknown");
    expect(await reset(w.d, w.r)).toBe(0);
    expect(w.logs.join("\n")).toContain("the cloud had no record of it");
    expect(w.logs.join("\n")).not.toContain("cloud name released");
  });

  // Q95 [automapal-orcie-be-4]: gap fixed; the text no longer promises a 30-day hold and points to unlinking on the account page.
  it("(5) --offline says the name was NOT released and stays the old instance's until the owner unlinks it on the account page (no 30-day promise)", async () => {
    const w = world({ retry: "cloud_unreachable" });
    expect(await reset(w.d, w.r, { offline: true })).toBe(0);
    const out = w.logs.join("\n");
    expect(out).toContain("NOT released");
    expect(out).not.toMatch(/30 days|can be claimed again/);
    expect(out).toMatch(/account page/i);
    expect(out).toMatch(/release|unlink/i);
  });
});
