// D98: the wired pairing store in a running server against a local test cloud address: what an instance does on the network while it is
// not linked (nothing to the mailbox), and that everything it does send goes to the cloud's base. Link mid-run: the id is read per call.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";
import { createInviteClient } from "../../src/adapters/invite-client.js";

const BASE = "http://127.0.0.1:1", RELAY = "http://127.0.0.1:2", CERTS = "http://127.0.0.1:3/certs";
let srv: RunningServer | undefined, dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

describe("pairing wired into startServer", () => {
  it("a registered instance polls the local cloud's mailbox, and never the real cloud", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-wired-"));
    const st = openSqliteCloud(dir); st.setRegistration({ instanceId: "inst-wired", registeredAt: new Date().toISOString() }); st.close();
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((async (u: unknown) => { urls.push(String(u)); throw new Error("down"); }) as typeof fetch);
    const root = generateKeyPairSync("ed25519").publicKey;
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, pairingPollMs: 50, localCloud: { base: BASE, root, relay: RELAY, googleCerts: CERTS } });
    await new Promise((r) => setTimeout(r, 600));
    expect(urls.filter((u) => u.startsWith(`${BASE}/api/v1/mailbox`)).length).toBeGreaterThanOrEqual(2);
    expect(urls.filter((u) => u.includes("automapal.com"))).toEqual([]);
  });

  it("an unlinked instance polls nothing, and anything it sends goes to the local cloud's own addresses", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-wired-"));
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((async (u: unknown) => { urls.push(String(u)); throw new Error("down"); }) as typeof fetch);
    const root = generateKeyPairSync("ed25519").publicKey;
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, pairingPollMs: 50, localCloud: { base: BASE, root, relay: RELAY, googleCerts: CERTS } });
    await new Promise((r) => setTimeout(r, 600)); // a dozen polls
    expect(urls.filter((u) => u.includes("/api/v1/mailbox") || u.includes("/api/v1/invites"))).toEqual([]);
    for (const u of urls) expect([BASE, RELAY, CERTS.replace("/certs", "")].some((o) => u.startsWith(o)), u).toBe(true);
  });

  it("a client linked mid-run starts sending on its next call (the id is read per call)", async () => {
    let id: string | undefined;
    const seen: string[] = [];
    const k = generateKeyPairSync("ed25519").privateKey;
    const c = createInviteClient({ base: BASE, fetch: (async (u: string) => { seen.push(u); return new Response(JSON.stringify({ frames: [], ended: [] }), { status: 200 }); }) as unknown as typeof fetch, instanceId: () => id, sign: (m) => sign(null, m, k), nowS: () => 1_800_000_000, nonce: () => randomBytes(16).toString("base64url") });
    await expect(c.poll()).rejects.toMatchObject({ code: "no_name" });
    expect(seen).toEqual([]);
    id = "inst-a";
    await expect(c.poll()).resolves.toEqual({ frames: [], ended: [] });
    expect(seen).toEqual([`${BASE}/api/v1/mailbox`]);
  });
});
