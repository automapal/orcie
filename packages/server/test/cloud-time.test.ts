// D98/D101: the instance signs its cloud requests with real time against the local test cloud, however far the app clock was moved
// (owner() moves it 30 s per call). The real cloud's Invites checks the signature's iat within 30 s of real time.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Invites } from "../../cloud/src/invites.js";
import { Names, SIGN_CLAIM } from "../../cloud/src/names.js";
import { Registry } from "../../cloud/src/registry.js";
import { rawX } from "../../cloud/test/helpers.js";
import { cloudClockMs } from "../src/adapters/cloud-time.js";
import { createInviteClient } from "../src/adapters/invite-client.js";

const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0).reverse()) f(); });

function setup(clockFor: (app: () => number) => () => number) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-cloud-time-"));
  const db = join(dir, "cloud.db");
  const registry = new Registry({ dbPath: db });
  const names = new Names({ dbPath: db, registry });
  const invites = new Invites({ dbPath: db, registry, names }); // the cloud reads real time
  closers.push(() => { invites.close(); names.close(); registry.close(); rmSync(dir, { recursive: true, force: true }); });
  const party = (name: string) => {
    const k = generateKeyPairSync("ed25519");
    const s = registry.start(rawX(k.publicKey), "t"); if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, `google:${name}`); if (!a.ok) throw new Error("approve");
    const raw = Buffer.from(JSON.stringify({ instance_id: a.instanceId, name, nonce: randomBytes(16).toString("base64url"), iat: Math.floor(Date.now() / 1000) }));
    expect(names.claim(raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), k.privateKey).toString("base64url")).status).toBe(200);
    return { id: a.instanceId, key: k.privateKey };
  };
  const a = party("alpha"); party("beta");
  const last: string[] = [];
  let appMs = Date.now();
  const cloudMs = clockFor(() => appMs);
  const fetchInto: typeof fetch = async (url, init) => {
    const u = new URL(String(url));
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const r = invites.handle({ method: String(init?.method), path: u.pathname + u.search, raw: init?.body ? Buffer.from(init.body as Buffer) : Buffer.alloc(0), headers });
    last.push(`${r.status} ${JSON.stringify(r.body)}`);
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  const client = createInviteClient({ base: "http://cloud.test", fetch: fetchInto, instanceId: () => a.id, sign: (m) => sign(null, m, a.key), nowS: () => Math.floor(cloudMs() / 1000), nonce: () => randomBytes(16).toString("base64url") });
  return { client, last, moveApp: (ms: number) => { appMs += ms; } };
}

describe("cloud time for the local test cloud", () => {
  it("signs an invite with real time after the app clock moved 120 s", async () => {
    const w = setup((app) => cloudClockMs(true, app));
    w.moveApp(120_000);
    await expect(w.client.send("beta", "invite", "AAAAAAAAAAAAAAAAAAAAAAAA", { commit: "c" })).resolves.toBeUndefined();
    expect(w.last).toEqual([expect.stringMatching(/^202 /)]);
  });
  it("outside the local cloud it follows the app clock (production: the same thing)", () => {
    let t = 1000;
    expect(cloudClockMs(false, () => t)()).toBe(1000);
    t = 5000;
    expect(cloudClockMs(false, () => t)()).toBe(5000);
  });
  it("(mutation check) with the app clock the real cloud refuses the same request", async () => {
    const w = setup((app) => cloudClockMs(false, app));
    w.moveApp(120_000);
    await expect(w.client.send("beta", "invite", "BBBBBBBBBBBBBBBBBBBBBBBB", { commit: "c" })).rejects.toBeDefined();
    expect(w.last).toEqual(['400 {"error":"request_expired"}']);
  });
});
