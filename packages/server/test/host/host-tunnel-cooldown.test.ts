// #1007 follow-up: the host tunnel uses the provider cooldown of #1011 (shared per account, refused locally, one audit event).
// Author: automapal-orcie-be-2
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { anthropicRules, createModelLimiter, createProviderCooldown, type ProviderCooldown } from "../../src/adapters/model-proxy.js";
import { createHostKeys, hostModelCall, type HostTunnelDeps } from "../../src/adapters/host-tunnel.js";
import { createHostWiring } from "../../src/adapters/host-wiring.js";

const enc = (o: unknown) => { const b = new TextEncoder().encode(JSON.stringify(o)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const good = () => enc({ model: "claude-sonnet-4-5", max_tokens: 100, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] });

/** A tunnel whose provider answers each call with the next of `answers` (status and headers). */
function world(answers: Array<{ status: number; headers?: Record<string, string> }>, cooldown: ProviderCooldown = createProviderCooldown()) {
  const keys = createHostKeys();
  let sent = 0;
  const audits: Array<{ id: string; line: string; repeatKey?: string }> = [];
  const limiter = createModelLimiter();
  const d: HostTunnelDeps = {
    keys,
    fetch: (async () => { const a = answers[Math.min(sent++, answers.length - 1)]!; return new Response(a.status === 429 ? '{"type":"error","error":{"type":"rate_limit_error","message":"limit"}}' : '{"ok":true}', { status: a.status, headers: { "content-type": "application/json", ...a.headers } }); }) as unknown as typeof fetch,
    agent: (id) => (id === "h1" || id === "h2" ? { hiredModel: "sonnet", rules: anthropicRules("https://api.example"), webAllowed: false } : undefined),
    enabled: () => true,
    credential: () => "sk-ant-api03-real",
    limiter, cooldown, cooldownKey: "",
    audit: (id, line, repeatKey) => audits.push({ id, line, ...(repeatKey !== undefined ? { repeatKey } : {}) }),
  };
  return { d, keys, audits, limiter, sent: () => sent };
}
const call = (d: HostTunnelDeps, key: string) =>
  hostModelCall(d, { method: "POST", path: "/v1/messages?beta=true", headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": key }, body: good() }, new AbortController().signal);

describe("#1007 follow-up: the host tunnel's provider cooldown", () => {
  it("after an upstream 429 the next calls of every host agent are refused locally with the reset time, not sent upstream", async () => {
    const reset = new Date(Date.now() + 2 * 3600_000).toISOString();
    const w = world([{ status: 429, headers: { "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": reset } }, { status: 200 }]);
    const k1 = w.keys.issue("h1"), k2 = w.keys.issue("h2");
    const first = await call(w.d, k1);
    expect(first.status).toBe(429);
    await first.text();
    expect(w.d.cooldown!.until("")).toBe(Date.parse(reset));
    for (const k of [k1, k2]) {
      const r = await call(w.d, k);
      expect(r.status).toBe(429);
      const j = await r.json() as { error: { type: string; message: string } };
      expect(j.error.type).toBe("rate_limit_error");
      expect(j.error.message).toMatch(/^the provider's usage limit was reached; it resumes at .+/);
    }
    expect(w.sent()).toBe(1);
  });

  it("the 429 and the refusals of one cooldown carry the same repeat key; a later cooldown has another", async () => {
    let t = Date.now();
    const cooldown = createProviderCooldown(() => t);
    const w = world([{ status: 429, headers: { "retry-after": "30" } }], cooldown);
    const k = w.keys.issue("h1");
    await (await call(w.d, k)).text();
    await (await call(w.d, k)).text();
    await (await call(w.d, k)).text();
    expect(w.audits.map((a) => a.line.replace(/\d+ms/, "Nms"))).toEqual([
      "POST /v1/messages 429 Nms",
      expect.stringMatching(/^refused 429 POST \/v1\/messages: the provider's usage limit was reached; it resumes at /),
      expect.stringMatching(/^refused 429 POST \/v1\/messages: /),
    ]);
    const key1 = w.audits[0]!.repeatKey;
    expect(key1).toMatch(/^429:\d+$/);
    expect(w.audits.map((a) => a.repeatKey)).toEqual([key1, key1, key1]);
    t += 31_000; // the cooldown is over: the next call goes upstream and its 429 starts a new cooldown
    await (await call(w.d, k)).text();
    expect(w.sent()).toBe(2);
    expect(w.audits.at(-1)!.repeatKey).toMatch(/^429:\d+$/);
    expect(w.audits.at(-1)!.repeatKey).not.toBe(key1);
  });

  it("a call refused for the cooldown holds no limiter slot, and other statuses carry no repeat key", async () => {
    const w = world([{ status: 200 }]);
    const k = w.keys.issue("h1");
    await (await call(w.d, k)).text();
    expect(w.audits[0]!.repeatKey).toBeUndefined();
    w.d.cooldown!.trip("", Date.now() + 60_000);
    for (let i = 0; i < 20; i++) await (await call(w.d, k)).text(); // more than the limiter would let through at once
    expect(w.limiter.take("h1")).toBe(true);
    expect(w.sent()).toBe(1);
  });

  it("a cooldown on another account does not stop the host tunnel (the owner's sign-in is the key \"\")", async () => {
    const w = world([{ status: 200 }]);
    w.d.cooldown!.trip("acct-2", Date.now() + 60_000);
    expect((await call(w.d, w.keys.issue("h1"))).status).toBe(200);
  });
});

describe("#1007 follow-up: createHostWiring shares the Claude cooldown and audits through the collapsing sink", () => {
  const wiring = (dir: string, extra: Partial<Parameters<typeof createHostWiring>[0]>) => createHostWiring({
    dataDir: dir, cfg: { claude: "/c", node: "/n", runner: { run: async () => ({ code: 0, stdout: "", stderr: "" }) } as never }, enabled: () => true,
    agent: () => ({ folder: "/f", model: "sonnet", webAllowed: false }), credential: () => "sk-ant-api03-real", baseUrl: () => "", hookUrl: () => "",
    audit: () => undefined, ...extra,
  });
  it("a cooldown the container agents tripped on the owner's account refuses the host call, audited with its repeat key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-wiring-"));
    try {
      const shared = createProviderCooldown();
      const { gen } = shared.trip("", Date.now() + 60_000); // as the Claude provider would after a container agent's 429
      const rows: Array<[string, string, string | undefined]> = [];
      const w = wiring(dir, { cooldown: shared, modelAudit: (id, detail, repeatKey) => rows.push([id, detail, repeatKey]) });
      let upstream = 0;
      const tunnel = { ...w.tunnel, fetch: (async () => { upstream++; return new Response("{}"); }) as unknown as typeof fetch };
      const r = await call(tunnel, tunnel.keys.issue("h1"));
      expect(r.status).toBe(429);
      expect(upstream).toBe(0);
      expect(rows).toEqual([["h1", expect.stringMatching(/^refused 429 POST \/v1\/messages: the provider's usage limit was reached; it resumes at /), `429:${gen}`]]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("without the new deps the tunnel has a cooldown of its own and audits model.call rows as before", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-wiring-"));
    try {
      const rows: string[] = [];
      const w = wiring(dir, { audit: (kind, _id, detail) => { rows.push(`${kind} ${detail ?? ""}`); } });
      const tunnel = { ...w.tunnel, fetch: (async () => new Response("{}", { status: 429, headers: { "retry-after": "60" } })) as unknown as typeof fetch };
      const k = tunnel.keys.issue("h1");
      await (await call(tunnel, k)).text();
      expect((await call(tunnel, k)).status).toBe(429);
      expect(w.tunnel.cooldown!.until("")).toBeGreaterThan(Date.now());
      expect(rows.map((r) => r.replace(/\d+ms/, "Nms"))).toEqual(["model.call POST /v1/messages 429 Nms", expect.stringMatching(/^model\.call refused 429 POST \/v1\/messages: the provider's usage limit was reached/)]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("[automapal-orcie-be-3] a refused call's audit line never carries the path's query string", async () => {
    const w = world([{ status: 200 }]);
    w.d.enabled = () => false;
    const key = w.keys.issue("h1");
    const r = await hostModelCall(w.d, { method: "POST", path: "/v1/messages?beta=true&token=leak-q-123", headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": key }, body: good() }, new AbortController().signal);
    expect(r.status).toBe(403);
    expect(w.audits).toEqual([{ id: "h1", line: "refused 403 POST /v1/messages: host agents are turned off in Settings" }]);
    expect(w.sent()).toBe(0);
  });
});
