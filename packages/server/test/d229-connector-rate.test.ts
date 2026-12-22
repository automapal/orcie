// #229 slice 6 (d229 Trust): a per-agent request rate. A turn over the rate sends nothing to the service, fails as
// `rate_limited`, and is audited as connector.refused without the message text. Author: automapal-orcie-be.
import { describe, expect, it } from "vitest";
import { CONNECTOR_RATE, createConnectedProvider, createRateWindow } from "../src/adapters/connected-provider.js";
import { ConnectorError, type AgentConnector } from "../src/adapters/https-connector.js";
import type { ConnectorStore } from "../src/adapters/sqlite-connectors.js";
import type { AuditEvent } from "../src/ports.js";

function setup(rate?: { calls: number; perMs: number }) {
  const audits: AuditEvent[] = []; let t = 1000; let calls = 0;
  const store = {
    get: (id: string) => ({ agentId: id, service: "Example", url: "https://agent.example.com", host: "agent.example.com", credentialRef: "x", status: "connected", createdBy: "o", createdAt: "" }),
    hasConsent: () => true, session: () => undefined, putSession: () => undefined, setStatus: () => undefined,
  } as unknown as ConnectorStore;
  const conn: AgentConnector = { service: "Example", probe: async () => "ok", end: async () => undefined, turn: async () => { calls++; return { reply: "r", sessionRef: "s" }; } };
  const p = createConnectedProvider({ store, connector: () => conn, audit: (e) => audits.push(e), now: () => t, ...(rate ? { rate } : {}) });
  const run = async (agentId = "a1", conversationId = "dm-a1") => { const out: unknown[] = []; for await (const ev of p.runTurn({ agentId, conversationId, sessionRef: undefined, prompt: "secret text", model: "connected" })) out.push(ev); return out; };
  return { audits, run, calls: () => calls, advance: (ms: number) => { t += ms; } };
}

describe("#229 slice 6 rate limit [automapal-orcie-be]", () => {
  it("over the rate, a turn sends nothing, fails as rate_limited and is audited without text; it resumes once the window passes", async () => {
    const s = setup({ calls: 2, perMs: 60_000 });
    await s.run("a1", "dm-a1");
    await s.run("a1", "room-1"); // the rate is per agent, across conversations
    await expect(s.run("a1", "dm-a1")).rejects.toMatchObject({ code: "rate_limited", rate: { calls: 2, perMs: 60_000 } }); // the notice says this rate
    expect(s.calls()).toBe(2);
    const refused = s.audits.filter((e) => e.kind === "connector.refused");
    expect(refused.map((e) => [e.agentId, e.conversationId, e.detail])).toEqual([["a1", "dm-a1", "Example: rate limited"]]);
    expect(JSON.stringify(s.audits)).not.toContain("secret text");
    // another agent has its own rate
    await s.run("a2", "dm-a2");
    expect(s.calls()).toBe(3);
    s.advance(60_000);
    await s.run("a1", "dm-a1");
    expect(s.calls()).toBe(4);
  });

  it("a refused turn does not use up the rate", () => {
    const w = createRateWindow({ calls: 1, perMs: 1000 });
    expect(w.take("a", 0)).toBe(true);
    expect(w.take("a", 500)).toBe(false);
    expect(w.take("a", 999)).toBe(false);
    expect(w.take("a", 1000)).toBe(true);
  });

  it("defaults to CONNECTOR_RATE", async () => {
    const s = setup();
    for (let i = 0; i < CONNECTOR_RATE.calls; i++) await s.run();
    await expect(s.run()).rejects.toBeInstanceOf(ConnectorError);
    expect(s.calls()).toBe(CONNECTOR_RATE.calls);
  });
});
