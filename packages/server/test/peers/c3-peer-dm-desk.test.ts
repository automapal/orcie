// C3 part 3, the owner-side DM desk with fakes: one turn at a time per pairing and agent, at most three waiting, a turn that ends
// without a post is `unavailable`, only the first post answers, a stuck turn is given up, and drop (unshare, cut) sends nothing more.
// Author: automapal-orcie-be.
import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { REPLY_CUT_MARKER, SHARED_AGENT_LIMITS } from "@orcie/contract";
import { createPeerDmDesk } from "../../src/domain/shared-agent-dm.js";
import type { PeerFrameHandler } from "../../src/adapters/peer-link.js";

function rig() {
  let handler: PeerFrameHandler | undefined, now = 1_000_000, seq = 1;
  const sent: Array<{ t: string; dmId: string; text?: string; reason?: string }> = [], delivered: string[] = [];
  const desk = createPeerDmDesk({
    register: (t, h) => { if (t === "agent.dm") handler = h; },
    send: (_p, t, body) => { sent.push({ t, ...(body as { dmId: string }) }); return true; },
    peerState: () => "active", agentOf: (_p, ref) => (ref === "AbCdEfGhIjKlMnOp" ? "ada" : undefined), available: () => true,
    deliver: (_p, _a, text) => { delivered.push(text); return "pdm-1"; }, audit: () => undefined, now: () => now, turnGiveUpMs: 60_000,
  });
  const dm = async (text: string) => { const dmId = randomUUID(); await handler!({ peerId: "p1", frame: { t: "agent.dm", seq: seq++, ts: now, ref: "AbCdEfGhIjKlMnOp", dmId, text } }); return dmId; };
  return { desk, sent, delivered, dm, tick: (ms: number) => { now += ms; } };
}

describe("C3 peer DM desk", () => {
  it("one turn at a time, three waiting, the next one starts when the turn ends", async () => {
    const r = rig();
    const ids = [await r.dm("a"), await r.dm("b"), await r.dm("c"), await r.dm("d"), await r.dm("e")];
    expect(r.delivered).toEqual(["a"]);
    expect(r.sent).toEqual([{ t: "agent.refused", dmId: ids[4], reason: "slow_down" }]);
    r.desk.agentPosted("pdm-1", "ada", "answer a");
    r.desk.agentPosted("pdm-1", "ada", "a second post"); // only the first answers
    r.desk.turnEnded("pdm-1", "ada");
    expect(r.delivered).toEqual(["a", "b"]);
    r.desk.turnEnded("pdm-1", "ada"); // no post: unavailable, and c starts
    expect(r.sent.slice(1)).toEqual([{ t: "agent.reply", dmId: ids[0], text: "answer a" }, { t: "agent.refused", dmId: ids[1], reason: "unavailable" }]);
    expect(r.delivered).toEqual(["a", "b", "c"]);
  });
  it("a long reply is cut to replyMaxBytes with the marker", async () => {
    const r = rig();
    await r.dm("hi");
    r.desk.agentPosted("pdm-1", "ada", "x".repeat(40 * 1024));
    const t = r.sent[0]!.text!;
    expect(new TextEncoder().encode(t).length).toBeLessThanOrEqual(SHARED_AGENT_LIMITS.replyMaxBytes);
    expect(t.endsWith(REPLY_CUT_MARKER)).toBe(true);
  });
  it("a stuck turn is given up when the next DM comes after the limit; drop sends nothing more", async () => {
    const r = rig();
    const first = await r.dm("a");
    r.tick(60_000);
    await r.dm("b");
    expect(r.sent).toEqual([{ t: "agent.refused", dmId: first, reason: "unavailable" }]);
    expect(r.delivered).toEqual(["a", "b"]);
    expect(r.desk.drop("p1", "ada")).toEqual(["pdm-1"]);
    r.desk.agentPosted("pdm-1", "ada", "late"); r.desk.turnEnded("pdm-1", "ada");
    expect(r.sent).toHaveLength(1);
    expect(r.desk.busy("pdm-1")).toBe(false);
  });
});
