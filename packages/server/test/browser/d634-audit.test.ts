// #634 audit: the issue's acceptance criteria, one test each, through the router with the real fake provider (which asks the
// server's decision as the PreToolUse hook does), real stores, a real sealed vault, the real egress rules and the real
// createBrowserHelp (only the sidecar's control channel is a stand-in). A met criterion is a plain `it`; a gap would be
// `it.fails` with the reason above it. The issue: request_browser_help is always allowed after vault_get (it only hands the
// browser to the owner and sends no secrets), or the refusal says what to do next; done when vault_get, browser steps and then
// request_browser_help all work in one turn, with a test for it. The agent side (claudeArgs, mcp.js) is in
// packages/agent/test/d634-audit.test.ts.
// Author: [automapal-orcie-be-2]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers, GATED } from "../../src/domain/agent-tools.js";
import { createBrowserHelp } from "../../src/domain/browser-state.js";
import { createVaultEgress } from "../../src/domain/vault-egress.js";
import { createVaultTools } from "../../src/domain/vault-tools.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteVault, type VaultStore } from "../../src/adapters/sqlite-vault.js";
import { openServerKey } from "../../src/adapters/server-key.js";
import type { AuditLog, Store } from "../../src/ports.js";

const CANARY = "Canary-634-long-enough";
let dir: string; let keyDir: string; let store: Store; let router: Router; let audit: AuditLog & { close(): void };
let vault: VaultStore; let fake: FakeProvider; let handles: Array<{ close(): void }>;
let n = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 20, 12, 0, n++)) };
/** What the sidecar's control channel was sent, what the owner was told, and the taint each help call saw. */
let sent: Array<Record<string, unknown>>; let told: string[]; let helpTaint: boolean[];

function build() {
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"); const sessions = openSqliteSessions(dir, "w");
  const delivery = openSqliteDelivery(dir, "w");
  audit = openSqliteAudit(dir, "w");
  vault = openSqliteVault({ dataDir: dir, workspaceId: "w", serverKey: openServerKey({ dataDir: dir, path: join(keyDir, "server.key") }) });
  handles = [memory, sessions, delivery, audit, vault];
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const egress = createVaultEgress();
  const vaultTools = createVaultTools({ enabled: true, vault: () => vault, audit, clock, serverDecides: () => true, onGet: (ctx, h) => { if (ctx.turnKey) egress.hold(ctx.agentId, ctx.turnKey, h); } });
  // The real browser help, wired as server.ts wires it; the sidecar answers: the agent holds its browser on the login's host,
  // takes the request, and the wait ends with the owner handing it back.
  const help = createBrowserHelp({
    hasBrowser: (id) => store.agent(id)?.browser === true,
    agentName: (id) => store.agent(id)?.name ?? id,
    agentTainted: (id) => router.agentTainted(id),
    today: () => clock.now().toISOString().slice(0, 10),
    control: (_id, cmd) => {
      sent.push(cmd);
      if (cmd["cmd"] === "state") return Promise.resolve({ running: true, host: "login.example", control: { holder: "agent", pending: false } });
      if (cmd["cmd"] === "request") return Promise.resolve({ ok: true });
      return Promise.resolve({ holder: "agent", pending: false });
    },
    tellOwner: (agentId, conversationId, text) => { told.push(text); router.post(agentId, conversationId, text, false); },
    audit: (agentId, tainted) => audit.record({ kind: "browser.help", agentId, detail: tainted ? "tainted" : "" }, clock.now()),
    noteState: () => undefined,
  });
  const browserHelp = (ctx: Parameters<typeof help>[0], reason: string) => { helpTaint.push(ctx.tainted === true); return help(ctx, reason); };
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint), undefined, undefined, browserHelp, undefined, vaultTools);
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, egress, redactionFor: (id) => vault.redactionSecrets(id), onError: () => {}, browserAvailable: true });
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "d634-")); keyDir = mkdtempSync(join(tmpdir(), "d634-key-")); n = 0; sent = []; told = []; helpTaint = []; build(); });
afterEach(() => { for (const h of handles) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

/** An agent with the web and its browser on, and a granted entry for login.example with a canary password. */
function setup() {
  const a = store.createAgent({ name: "Hal", providerId: "fake", model: "m", web: true, browser: true });
  const e = vault.create({ service: "svc-hal", account: "qa@example.com", secret: CANARY, url: "https://login.example/signin" });
  vault.setGrants(e.id, [a.id]);
  return { a, e };
}
const turn = async (conversationId: string, tools: Array<{ name: string; args: Record<string, unknown> }>) => {
  fake.script([{ text: "ok", tools }]);
  store.append({ conversationId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "go" });
  router.onMessage(conversationId, { senderId: "owner", senderRole: "owner", text: "go" });
  await router.idle();
  return fake.turns.at(-1)!;
};
const kinds = (k: string) => audit.recent(200).filter((x) => x.kind === k);
const ok = (t: { toolResults: Array<{ name: string; ok: boolean }> }) => t.toolResults.map((x) => [x.name, x.ok]);
const signIn = (service: string) => [
  { name: "vault_get", args: { service } },
  { name: "mcp__browser__browser_navigate", args: { url: "https://login.example/signin" } },
  { name: "mcp__browser__browser_type", args: { element: "Password", ref: "e7", text: CANARY } },
  { name: "mcp__browser__browser_click", args: { element: "Sign in", ref: "e9" } },
];

describe("#634 audit: request_browser_help after vault_get", () => {
  it("0: vault_get, then browser steps, then request_browser_help all work in one turn, and the owner is asked", async () => {
    const { a, e } = setup();
    // The MCP server forwards the bare name to the platform (packages/agent/src/mcp.ts), as the fake calls it here.
    const t = await turn(a.dmId, [...signIn(e.service), { name: "request_browser_help", args: { reason: "the site shows a CAPTCHA" } }]);
    expect(ok(t)).toEqual([["vault_get", true], ["mcp__browser__browser_navigate", true], ["mcp__browser__browser_type", true], ["mcp__browser__browser_click", true], ["request_browser_help", true]]);
    expect(t.toolResults[4]!.out).toBe("The owner handed your browser back. Carry on.");
    expect(sent.map((c) => c["cmd"])).toEqual(["state", "request", "state", "wait"]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("Hal needs help in its browser on login.example.");
    expect(audit.recent(200).filter((x) => x.kind === "browser.help")).toHaveLength(1);
    // The browser step tainted the turn (web pages are untrusted), so the help call ran in a tainted turn holding a vault get:
    // not refused by the taint gate (request_browser_help is not GATED, D45) nor by the egress rules.
    expect(helpTaint).toEqual([true]);
    expect(GATED.has("request_browser_help")).toBe(false);
    expect(GATED.has("remember")).toBe(true); // control: the gate list is the one the tool gate reads
  });

  it("1: it sends no secrets: the password never reaches the sidecar, the owner's message or the audit, tainted or not", async () => {
    const { a, e } = setup();
    // Tainted (after browser steps): the agent's words are dropped entirely, only the fixed line goes out.
    const t1 = await turn(a.dmId, [...signIn(e.service), { name: "request_browser_help", args: { reason: `stuck, password ${CANARY}` } }]);
    expect(ok(t1).at(-1)).toEqual(["request_browser_help", true]);
    expect(sent.find((c) => c["cmd"] === "request")).toEqual({ cmd: "request" });
    // Clean (vault_get, no browsing yet): the reason reaches the owner, with the password redacted out of it.
    const t2 = await turn(a.dmId, [{ name: "vault_get", args: { service: e.service } }, { name: "request_browser_help", args: { reason: `stuck, password ${CANARY}` } }]);
    expect(ok(t2)).toEqual([["vault_get", true], ["request_browser_help", true]]);
    expect(helpTaint).toEqual([true, false]);
    const req2 = sent.filter((c) => c["cmd"] === "request")[1]!;
    expect(String(req2["reason"])).toContain("stuck, password"); // control: the clean reason is sent
    expect(told[1]).toContain("Its reason: stuck, password");
    const everything = JSON.stringify([sent, told, audit.recent(500), store.messages(a.dmId, {})]);
    expect(everything).not.toContain(CANARY);
  });

  it("2: the refusal says what to do next: Bash after vault_get is refused naming the MCP tool; other refusals keep their own text", async () => {
    const { a, e } = setup();
    const before = await turn(a.dmId, [{ name: "Bash", args: { command: "request_browser_help 'x'" } }]);
    // Control: before a get the server lets Bash through (it then reaches the fake's tool handlers, which have no Bash).
    expect(before.toolResults[0]!.out).not.toContain("vault_get");
    expect(kinds("vault.egress_refused")).toEqual([]);
    const t = await turn(a.dmId, [
      { name: "vault_get", args: { service: e.service } },
      { name: "Bash", args: { command: "request_browser_help 'a CAPTCHA'" } },
      { name: "remember", args: { text: "x" } },
      { name: "request_browser_help", args: { reason: "a CAPTCHA" } },
    ]);
    expect(ok(t)).toEqual([["vault_get", true], ["Bash", false], ["remember", false], ["request_browser_help", true]]);
    expect(t.toolResults[1]!.out).toContain("call the MCP tool mcp__orcie__request_browser_help");
    expect(t.toolResults[2]!.out).toContain("remember is not allowed after vault_get");
    expect(t.toolResults[2]!.out).not.toContain("request_browser_help");
    expect(kinds("vault.egress_refused").map((x) => x.detail).sort()).toEqual(["Bash", "remember"]);
  });

  it("3: the hook's own question (the MCP name) is allowed while a get holds, for every spelling the runners use", () => {
    const g = createVaultEgress();
    g.hold("a", "t", { service: "s", secret: CANARY, host: "login.example" });
    expect(g.decide("a", "mcp__orcie__request_browser_help", { reason: "r" })).toEqual({ allow: true });
    expect(g.decide("a", "request_browser_help", { reason: "r" })).toEqual({ allow: true });
    // Controls: the same prefix does not make everything pass.
    expect(g.decide("a", "mcp__orcie__remember", { text: "x" }).allow).toBe(false);
    expect(g.decide("a", "mcp__orcie__share_file", {}).allow).toBe(false);
  });
});
