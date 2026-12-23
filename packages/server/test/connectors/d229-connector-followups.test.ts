// #229 slice 2 follow-ups on #647: a turn refused for lack of consent is audited and sends nothing. Author: automapal-orcie-be-3.
import { describe, expect, it } from "vitest";
import { createConnectedProvider } from "../../src/adapters/connected-provider.js";
import type { AgentConnector } from "../../src/adapters/https-connector.js";
import type { ConnectorStore } from "../../src/adapters/sqlite-connectors.js";
import type { AuditEvent } from "../../src/ports.js";

function setup(consented: string[]) {
  const audits: AuditEvent[] = []; let sent = 0;
  const store = {
    get: () => ({ agentId: "a1", service: "Example", url: "https://agent.example.com", host: "agent.example.com", credentialRef: "x", status: "connected", createdBy: "o", createdAt: "" }),
    hasConsent: (_a: string, c: string) => consented.includes(c),
    session: () => undefined, putSession: () => undefined, setStatus: () => undefined,
  } as unknown as ConnectorStore;
  const conn: AgentConnector = { service: "Example", probe: async () => "ok", end: async () => undefined,
    turn: async () => { sent++; return { reply: "hi", sessionRef: "s1" }; } };
  const p = createConnectedProvider({ store, connector: () => conn, audit: (e) => audits.push(e) });
  const run = async (cid?: string) => { const out: unknown[] = []; for await (const ev of p.runTurn({ agentId: "a1", ...(cid !== undefined ? { conversationId: cid } : {}), sessionRef: undefined, prompt: "secret text", model: "connected" })) out.push(ev); return out; };
  return { audits, run, sent: () => sent };
}

describe("#229 slice 2 follow-ups [automapal-orcie-be-3]", () => {
  it("no consent: the turn is refused before any call, and the refusal is audited without the message text", async () => {
    const t = setup(["dm-a1"]);
    await expect(t.run("room-1")).rejects.toThrow("no consent");
    await expect(t.run()).rejects.toThrow("no consent");
    expect(t.sent()).toBe(0);
    expect(t.audits.map((e) => [e.kind, e.conversationId, e.detail])).toEqual([["connector.refused", "room-1", "Example: no consent"], ["connector.refused", undefined, "Example: no consent"]]);
    expect(JSON.stringify(t.audits)).not.toContain("secret text");
  });

  it("with consent the turn goes through and nothing is refused", async () => {
    const t = setup(["dm-a1"]);
    expect((await t.run("dm-a1"))[0]).toEqual({ type: "text", text: "hi" });
    expect(t.sent()).toBe(1);
    expect(t.audits.map((e) => e.kind)).toEqual(["connector.call"]);
  });
});
