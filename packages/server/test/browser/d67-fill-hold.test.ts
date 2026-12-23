// D67 rule 3 (QA's four rules for vault_fill; built by automapal-orcie-be-4): after a fill, the agent's browser and its egress
// proxy are held to the entry's host, set before the value goes to the sidecar, for as long as a vault_get's hold (until the
// turn ends) and lifted the same way. A hold that can't be set refuses the fill and nothing is sent. Through the real server
// wiring, with the containers stood in: every proxy, bridge and fill command is recorded in order.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

const SECRET = "Fill-hold-test-pw-long-enough";
let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function boot(o: { proxyOk?: () => boolean; startSidecar?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d67h-"));
  const log: string[] = [];
  const up = new Set<string>();
  const containers = {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    useBrowserOff: () => undefined, freeMemoryMb: async () => undefined,
    startBrowser: async (id: string) => { if (o.startSidecar !== false) up.add(id); },
    removeBrowser: async (id: string) => { up.delete(id); },
    egressHold: async (_id: string, hosts: string[] | null) => { log.push(`proxy ${hosts === null ? "-" : hosts.join(",")}`); return o.proxyOk ? o.proxyOk() : true; },
    browserControl: async (id: string, c: Record<string, unknown>) => {
      if (!up.has(id)) return undefined;
      if (c["cmd"] === "state") return { running: true, control: { holder: "agent", since: 1, pending: false }, active: false, session: 1 };
      if (c["cmd"] === "hold") { log.push(`bridge hold ${(c["hosts"] as string[]).join(",")}`); return { held: true }; }
      if (c["cmd"] === "unhold") { log.push("bridge unhold"); return { held: false }; }
      if (c["cmd"] === "fill") { log.push(`fill ${String(c["origin"])}${c["secret"] === SECRET ? " (secret)" : ""}`); return { filled: true, password: true, account: true }; }
      return { ok: true };
    },
  } as unknown as AgentContainers;
  const providers = createProviderRegistry();
  const claude = new FakeProvider("claude"); providers.register(claude);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", containers, browserAvailable: true, vaultFill: true, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const ada = (await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus", web: true, browser: true })).json()) as { id: string; dmId: string };
  const e = (await (await call("POST", "/api/vault", { service: "svc-login", account: "ops@example.com", secret: SECRET, url: "https://login.example/signin" })).json()) as { id: string };
  expect((await call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [ada.id] })).status).toBe(200);
  let n = 0;
  /** One turn of Ada running these tools; the log is what happened during it, in order. */
  const turn = async (tools: Array<{ name: string; args: Record<string, unknown> }>) => {
    claude.script([{ text: "ok", tools }]);
    const from = log.length;
    expect((await call("POST", `/api/conversations/${ada.dmId}/messages`, { text: "go", clientMessageId: `m${++n}` })).status).toBeLessThan(300);
    await srv!.idle();
    return { results: claude.turns.at(-1)!.toolResults.map((t) => [t.name, t.ok, t.ok ? "" : t.out]), log: log.slice(from) };
  };
  const audit = async () => ((await (await call("GET", "/api/audit?kind=vault.fill")).json()) as { entries: Array<{ detail: string }> }).entries.map((x) => x.detail);
  return { turn, audit, log };
}

const FILL = { name: "vault_fill", args: { service: "svc-login" } };

describe("D67 rule 3: a fill holds the browser and its proxy to the entry's host", () => {
  it("sets the proxy's hold, then the bridge's, before the value is sent; both are lifted when the turn ends, as after a get", async () => {
    const b = await boot();
    const t = await turn(b, [FILL]);
    expect(t.results).toEqual([["vault_fill", true, ""]]);
    const fillAt = t.log.indexOf("fill https://login.example (secret)");
    expect(fillAt).toBeGreaterThan(-1);
    expect(t.log.slice(0, fillAt)).toEqual(expect.arrayContaining(["proxy login.example", "bridge hold login.example"]));
    expect(t.log.indexOf("proxy login.example")).toBeLessThan(t.log.indexOf("bridge hold login.example")); // D69: the proxy first
    // Lifted at the turn's end, the same way a get's hold is: the proxy, then the bridge.
    expect(t.log.slice(fillAt + 1)).toEqual(expect.arrayContaining(["proxy -", "bridge unhold"]));
    expect(await b.audit()).toEqual([expect.stringMatching(/ svc-login https:\/\/login\.example filled( \(sudo\))?$/)]);
  });
  it("while held, a browser step to another host is refused in the same turn; the model's own tools aren't", async () => {
    const b = await boot();
    const t = await turn(b, [FILL, { name: "mcp__browser__browser_navigate", args: { url: "https://evil.example.net/" } }, { name: "remember", args: { text: "noted" } }]);
    expect(t.results.map((r) => r.slice(0, 2))).toEqual([["vault_fill", true], ["mcp__browser__browser_navigate", false], ["remember", true]]);
  });
  it("a proxy that can't be held refuses the fill hold_failed, and the value never reaches the sidecar", async () => {
    const b = await boot({ proxyOk: () => false });
    const t = await turn(b, [FILL]);
    expect(t.results[0]!.slice(0, 2)).toEqual(["vault_fill", false]);
    expect(String(t.results[0]![2])).toMatch(/hold_failed/);
    expect(t.log.some((l) => l.startsWith("fill "))).toBe(false);
    expect(await b.audit()).toEqual([expect.stringMatching(/ hold_failed( \(sudo\))?$/)]);
  });
  it("no running sidecar to hold: refused hold_failed, nothing sent", async () => {
    const b = await boot({ startSidecar: false });
    const t = await turn(b, [FILL]);
    expect(t.results[0]!.slice(0, 2)).toEqual(["vault_fill", false]);
    expect(t.log.some((l) => l.startsWith("fill "))).toBe(false);
  });
});

async function turn(b: Awaited<ReturnType<typeof boot>>, tools: Array<{ name: string; args: Record<string, unknown> }>) { return b.turn(tools); }
