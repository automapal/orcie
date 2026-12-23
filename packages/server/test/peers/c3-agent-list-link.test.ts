// C3 part 2, the list frames with a fake peer link: the owner side answers only for an active pairing and only with what is shared;
// a bad or extra-keyed frame is refused and audited, never kept; the asker keeps an answer listCacheMs, `agents.changed` makes it
// stale, an unanswered ask returns the last answer as stale. Author: automapal-orcie-be.
import { describe, expect, it } from "vitest";
import { SHARED_AGENT_LIMITS, type SharedAgentRef } from "@orcie/contract";
import { createSharedAgentLink } from "../../src/domain/shared-agent-link.js";
import type { PeerFrameHandler } from "../../src/adapters/peer-link.js";

function rig(o: { state?: string; shared?: SharedAgentRef[]; answer?: (frame: Record<string, unknown>) => Record<string, unknown> | undefined } = {}) {
  const handlers = new Map<string, PeerFrameHandler>(), sent: Array<[string, string, Record<string, unknown>]> = [], audits: string[] = [];
  let now = 1_000_000, state = o.state ?? "active", seq = 1;
  const frame = (t: string, body: Record<string, unknown> = {}) => ({ t, seq: seq++, ts: now, ...body });
  const deliver = async (t: string, body: Record<string, unknown> = {}) => { await handlers.get(t)!({ peerId: "p1", frame: frame(t, body) }); };
  const link = createSharedAgentLink({
    peers: {
      register: (t, h) => { handlers.set(t, h); },
      sendFrame: (peerId, t, body) => {
        if (state !== "active") return false;
        sent.push([peerId, t, body]);
        const back = t === "agents.list" ? o.answer?.(body) : undefined;
        if (back) queueMicrotask(() => { void deliver("agents.listed", back); });
        return true;
      },
    },
    peerState: () => state, sharedWith: () => o.shared ?? [], audit: (k, d) => audits.push(`${k} ${d}`), now: () => now, answerWaitMs: 20,
  });
  return { link, handlers, sent, audits, deliver, tick: (ms: number) => { now += ms; }, setState: (s: string) => { state = s; } };
}
const ADA = { ref: "AbCdEfGhIjKlMnOp", name: "Ada", role: "Researcher" };

describe("C3 shared-agent list link", () => {
  it("registers exactly the three list frames (the DM frames are part 3)", () => {
    expect([...rig().handlers.keys()].sort()).toEqual(["agents.changed", "agents.list", "agents.listed"]);
  });
  it("owner side: agents.list is answered with only {ref, name, role}; a bad frame or an inactive pairing gets no answer and is audited", async () => {
    const r = rig({ shared: [{ ...ADA, agentId: "a1" } as SharedAgentRef] });
    await r.deliver("agents.list");
    expect(r.sent).toEqual([["p1", "agents.listed", { agents: [ADA] }]]);
    await r.deliver("agents.list", { sender: "Evil" });
    r.setState("pending_confirm"); await r.deliver("agents.list");
    expect(r.sent).toHaveLength(1);
    expect(r.audits).toEqual(["peer.refused pairing p1: agents.list refused: bad_frame", "peer.refused pairing p1: agents.list refused: pairing_not_active"]);
  });
  it("asker side: asks, keeps the answer listCacheMs, asks again after; agents.changed makes it stale", async () => {
    let calls = 0;
    const r = rig({ answer: () => { calls++; return { agents: [ADA] }; } });
    expect(await r.link.list("p1")).toEqual({ agents: [ADA], stale: false });
    expect(await r.link.list("p1")).toEqual({ agents: [ADA], stale: false });
    expect(calls).toBe(1);
    r.tick(SHARED_AGENT_LIMITS.listCacheMs);
    await r.link.list("p1"); expect(calls).toBe(2);
    await r.deliver("agents.changed");
    await r.link.list("p1"); expect(calls).toBe(3);
  });
  it("asker side: a malformed agents.listed (extra key, bad ref) is refused and never kept; no answer means the last one, stale", async () => {
    const r = rig({ answer: () => ({ agents: [{ ...ADA, agentId: "x" }] }) });
    expect(await r.link.list("p1")).toEqual({ agents: [], stale: true });
    expect(r.audits).toEqual(["peer.refused pairing p1: agents.listed refused: bad_frame"]);
    const q = rig({ answer: () => undefined });
    await q.deliver("agents.listed", { agents: [ADA] }); // an earlier answer
    q.tick(SHARED_AGENT_LIMITS.listCacheMs);
    expect(await q.link.list("p1")).toEqual({ agents: [ADA], stale: true });
    q.setState("pending_confirm");
    expect(await q.link.list("p1")).toEqual({ agents: [ADA], stale: true });
    q.link.peerCut("p1");
    expect(await q.link.list("p1")).toEqual({ agents: [], stale: true });
  });
});
