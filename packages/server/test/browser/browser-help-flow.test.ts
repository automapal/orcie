// GAPS row 41: request_browser_help end to end on the server. An agent's real turn calls the tool; the owner is told in the
// agent's chat, the live stream carries the browser states (help pending with the reason, the owner holding, handed back),
// the owner takes control and hands it back with a note over the routes, and the waiting tool call returns that note.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let srv: RunningServer | undefined; let stopStream: (() => void) | undefined;
afterEach(async () => { stopStream?.(); stopStream = undefined; await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

/** A sidecar that behaves like the real one for help: request marks it pending, wait returns when the owner hands it back. */
function sidecar() {
  const s = { holder: "agent" as "agent" | "human", pending: false, reason: null as string | null, note: null as string | null, cmds: [] as string[] };
  let back: (() => void) | undefined;
  const view = () => ({ holder: s.holder, since: 1_700_000_000_000, pending: s.pending, reason: s.reason, note: s.note });
  const answer = async (c: Record<string, unknown>): Promise<Record<string, unknown> | undefined> => {
    s.cmds.push(String(c["cmd"]));
    switch (c["cmd"]) {
      case "state": return { running: true, host: "bank.example", title: "Sign in", control: view(), active: s.holder === "human" || s.pending, session: 1 };
      case "request": s.pending = true; s.reason = typeof c["reason"] === "string" ? c["reason"] : null; s.note = null; return view();
      case "take": s.holder = "human"; s.pending = false; return view(); // as packages/browser/src/main.mjs: taking answers the request
      case "cancel": s.pending = false; s.reason = null; back?.(); return view(); // #955, as main.mjs
      case "release": s.holder = "agent"; s.pending = false; s.reason = null; s.note = typeof c["note"] === "string" ? c["note"] : null; back?.(); return view();
      case "wait":
        if (s.holder === "agent" && !s.pending) return view();
        await new Promise<void>((r) => { back = r; });
        return view();
    }
    return { error: "unknown command" };
  };
  const containers = { useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    startBrowser: async () => undefined, removeBrowser: async () => undefined, freeMemoryMb: async () => 8192,
    egressHold: async () => true, browserControl: async (_id: string, c: Record<string, unknown>) => answer(c) } as unknown as AgentContainers;
  return { s, containers };
}

/** The owner's live stream: every event, in order. */
async function stream(url: string, cookie: string) {
  const events: Array<Record<string, unknown>> = [];
  const ac = new AbortController();
  const r = await fetch(`${url}/api/events`, { headers: { cookie }, signal: ac.signal });
  const reader = r.body!.getReader();
  let buf = "";
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += Buffer.from(value).toString("utf8");
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = frame.split("\n").find((l) => l.startsWith("data: "));
          if (data) events.push(JSON.parse(data.slice(6)) as Record<string, unknown>);
        }
      }
    } catch { /* closed */ }
  })();
  stopStream = () => ac.abort();
  return events;
}
const until = async (what: string, ok: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; !ok(); ) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 20)); }
};

describe("request_browser_help through a real turn (GAPS row 41)", () => {
  it("tells the owner in the chat, streams the browser states, and returns the owner's note to the waiting call", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-help-flow-"));
    const sc = sidecar();
    const providers = createProviderRegistry();
    const fake = new FakeProvider("fake");
    providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", containers: sc.containers, browserAvailable: true, serverKeyPath: keyPath() });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const cy = (await (await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true })).json()) as { id: string; dmId: string };
    const events = await stream(srv.url, cookie);
    const browserStates = () => events.filter((e) => e["type"] === "browser" && e["agentId"] === cy.id).map((e) => e["state"] as Record<string, unknown>);

    const reason = "The bank asks for a code sent to your phone.";
    fake.script([{ tools: [{ name: "request_browser_help", args: { reason } }] }]);
    expect((await call("POST", `/api/conversations/${cy.dmId}/messages`, { text: "pay the invoice", clientMessageId: "m1" })).status).toBe(201);

    // The owner is told once, in the agent's chat, with the reason and the host; the stream shows the request pending.
    await until("the help request on the stream", () => browserStates().some((b) => b["helpPending"] === true));
    expect(browserStates().find((b) => b["helpPending"] === true)).toMatchObject({ helpPending: true, helpReason: reason, host: "bank.example", holder: "agent", active: true });
    const msgs = ((await (await call("GET", `/api/conversations/${cy.dmId}/messages`)).json()) as { messages: Array<{ text: string; senderId: string }> }).messages;
    const notice = msgs.filter((m) => m.text.startsWith("Cy needs help in its browser"));
    expect(notice).toHaveLength(1);
    expect(notice[0]!.text).toContain("on bank.example");
    expect(notice[0]!.text).toContain(`Its reason: ${reason}`);

    // The owner takes control (the stream shows them holding), then hands it back with a note.
    expect((await call("POST", `/api/agents/${cy.id}/browser/take`, {})).status).toBe(200);
    await until("the owner holding", () => browserStates().some((b) => b["holder"] === "owner"));
    expect((await call("POST", `/api/agents/${cy.id}/browser/release`, { note: "Entered the code, you're signed in." })).status).toBe(200);
    await srv.idle();

    // The waiting tool call got the note, and the agent's turn went on.
    expect(fake.turns.at(-1)!.toolResults).toEqual([{ name: "request_browser_help", ok: true, out: "The owner handed your browser back. Their note:\nEntered the code, you're signed in." }]);
    await until("handed back on the stream", () => { const l = browserStates().at(-1); return l?.["holder"] === "agent" && l["helpPending"] === false; });
    // The states the stream carried, in order: pending, the owner holding, handed back.
    const seq = browserStates().map((b) => `${b["holder"]}${b["helpPending"] ? "+help" : ""}`).filter((x, i, a) => x !== a[i - 1]);
    expect(seq.slice(seq.indexOf("agent+help"))).toEqual(["agent+help", "owner", "agent"]);
    expect(sc.s.cmds).toEqual(expect.arrayContaining(["request", "wait", "take", "release"]));
    // Audited without the reason or the note.
    const log = JSON.stringify(await (await call("GET", "/api/audit")).json());
    expect(log).toContain("browser.help");
    expect(log).not.toContain("Entered the code");
  });

  // #955 [automapal-orcie-fe-4]: the owner dismisses the request instead of taking control.
  it("Dismiss: the waiting call is told the owner declined, never that it was handed back; audited", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-help-decline-"));
    const sc = sidecar();
    const providers = createProviderRegistry();
    const fake = new FakeProvider("fake");
    providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", containers: sc.containers, browserAvailable: true, serverKeyPath: keyPath() });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const cy = (await (await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true })).json()) as { id: string; dmId: string };
    fake.script([{ tools: [{ name: "request_browser_help", args: { reason: "a code" } }] }]);
    expect((await call("POST", `/api/conversations/${cy.dmId}/messages`, { text: "pay it", clientMessageId: "m1" })).status).toBe(201);
    await until("the wait", () => sc.s.cmds.includes("wait") && sc.s.pending);

    expect((await call("POST", `/api/agents/${cy.id}/browser/decline`, { x: 1 })).status).toBe(400);
    const r = await call("POST", `/api/agents/${cy.id}/browser/decline`, {});
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ agentId: cy.id, holder: "agent", helpPending: false });
    await srv.idle();

    const res = fake.turns.at(-1)!.toolResults as Array<{ out: string }>;
    expect(res[0]!.out).toMatch(/^The owner declined your request for help/);
    expect(res[0]!.out).not.toMatch(/handed/);
    expect(sc.s.cmds).toContain("cancel");
    expect(sc.s.cmds).not.toContain("release");
    // Nothing pending now: a second Dismiss is a no-op answer, and nobody is woken again.
    const turns = fake.turns.length;
    expect((await call("POST", `/api/agents/${cy.id}/browser/decline`, {})).status).toBe(200);
    await srv.idle();
    expect(fake.turns.length).toBe(turns);
    expect(JSON.stringify(await (await call("GET", "/api/audit")).json())).toContain("browser.decline");
  });
});
