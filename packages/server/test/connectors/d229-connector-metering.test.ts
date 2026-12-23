// #229 slice 5 (d229 Billing): every connector turn is metered (the service's count, else estimateTokens) and `connector.call`
// records token counts and duration, never message text. Author: automapal-orcie-be.
import { describe, expect, it } from "vitest";
import { connectorTurnTokens, createConnectedProvider } from "../../src/adapters/connected-provider.js";
import { ConnectorError, type AgentConnector, type ConnectorTurnResult } from "../../src/adapters/https-connector.js";
import type { ConnectorStore } from "../../src/adapters/sqlite-connectors.js";
import type { AuditEvent } from "../../src/ports.js";

function setup(answer: () => Promise<ConnectorTurnResult>) {
  const audits: AuditEvent[] = []; let t = 1000;
  const store = {
    get: () => ({ agentId: "a1", service: "Example", url: "https://agent.example.com", host: "agent.example.com", credentialRef: "x", status: "connected", createdBy: "o", createdAt: "" }),
    hasConsent: () => true, session: () => undefined, putSession: () => undefined, setStatus: () => undefined,
  } as unknown as ConnectorStore;
  const conn: AgentConnector = { service: "Example", probe: async () => "ok", end: async () => undefined, turn: async () => { t += 250; return answer(); } };
  const p = createConnectedProvider({ store, connector: () => conn, audit: (e) => audits.push(e), memory: () => "m".repeat(40), now: () => t });
  const run = async () => { const out: any[] = []; for await (const ev of p.runTurn({ agentId: "a1", conversationId: "dm-a1", sessionRef: undefined, prompt: "secret text", model: "connected" })) out.push(ev); return out; };
  return { audits, run };
}

describe("#229 slice 5 metering [automapal-orcie-be]", () => {
  it("uses the service's own counts when it sends them, and audits counts and duration without the text", async () => {
    const t = setup(async () => ({ reply: "the reply", sessionRef: "s1", usage: { inTokens: 120, outTokens: 30 } }));
    const out = await t.run();
    expect(out[1]).toEqual({ type: "usage", inputTokens: 120, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 30 });
    expect(t.audits.map((e) => [e.kind, e.conversationId, e.detail])).toEqual([["connector.call", "dm-a1", "Example: ok, 120 in, 30 out, 250 ms"]]);
    const al = JSON.stringify(t.audits);
    expect(al).not.toContain("secret text");
    expect(al).not.toContain("the reply");
  });

  it("estimates when the service sends no counts, so the turn is never charged as zero", async () => {
    const t = setup(async () => ({ reply: "r".repeat(17), sessionRef: "s1" }));
    const out = await t.run();
    // in: prompt (11 chars) + memory block (40) = 51 chars -> 13; out: 17 chars -> 5
    expect(out[1]).toEqual({ type: "usage", inputTokens: 13, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 5, estimated: true });
    expect(t.audits[0]!.detail).toBe("Example: ok, 13 in, 5 out (estimated), 250 ms");
  });

  it("a failed call is audited with its duration and no text", async () => {
    const t = setup(async () => { throw new ConnectorError("service_error", 429); });
    await expect(t.run()).rejects.toBeInstanceOf(ConnectorError);
    expect(t.audits.map((e) => e.detail)).toEqual(["Example: failed (service_error), 250 ms"]);
    expect(JSON.stringify(t.audits)).not.toContain("secret text");
  });

  it("connectorTurnTokens: service counts win; else 4 characters per token", () => {
    expect(connectorTurnTokens({ prompt: "abcd", memory: "" }, { reply: "x", sessionRef: "s", usage: { inTokens: 0, outTokens: 0 } })).toEqual({ inTokens: 0, outTokens: 0, estimated: false });
    expect(connectorTurnTokens({ prompt: "abcd", memory: "efgh" }, { reply: "", sessionRef: "s" })).toEqual({ inTokens: 2, outTokens: 0, estimated: true });
  });
});
