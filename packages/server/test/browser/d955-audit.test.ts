// #955 acceptance audit (board #232 Q35) [automapal-orcie-fe-3]: the server boxes for criteria 3 and 4. Dismiss ends the
// request like Hand back (help clears, the agent keeps its browser), and the agent is told the owner declined, never that the
// work was done. The page side is apps/web/test/chat/d955-audit.test.tsx.
import { describe, expect, it } from "vitest";
import { createBrowserHelp, createHelpResume } from "../../src/domain/browser-state.js";

const mk = () => { const calls: Array<[string, string, string, boolean]> = []; const t = createHelpResume({ resume: (a, c, x, tn) => calls.push([a, c, x, tn]) }); return { t, calls }; };
const DONE = /handed your browser back|carry on with:|\bdone\b/i;

describe("#955 acceptance audit (server)", () => {
  it("3. the decline ends the request like Hand back: one wake for an ended turn, then nothing left open", () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", why: "sign in", tainted: false });
    t.declining("a1"); t.ownerDeclined("a1", true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 2)).toEqual(["a1", "c1"]);
    t.ownerReleased("a1"); t.ownerDeclined("a1", true); // nothing open any more
    expect(calls).toHaveLength(1);
  });

  it("3b. the wait the Dismiss wakes comes back with the agent holding its browser, no help pending", async () => {
    const { t, calls } = mk();
    let held: (() => void) | undefined;
    const sent: string[] = [];
    const help = createBrowserHelp({
      hasBrowser: () => true, agentName: () => "Ada", agentTainted: () => false, today: () => "2026-12-16", tellOwner: () => undefined, audit: () => undefined, noteState: () => undefined, track: t,
      control: async (_a, c) => { sent.push(String(c["cmd"])); return c["cmd"] === "state" ? { running: true, control: { holder: "agent", since: 1, pending: false } } as never
        : c["cmd"] === "wait" ? await new Promise((r) => { held = () => r({ holder: "agent", pending: false }); }) : { ok: true } as never; },
    });
    const p = help({ agentId: "a1", conversationId: "c1" } as never, "sign in");
    await new Promise((r) => setTimeout(r, 20));
    t.declining("a1"); t.ownerDeclined("a1", true); held?.();
    const out = String(await p);
    // The wait only returns "declined" when it read holder "agent" and pending false; a held or still-pending browser reads otherwise.
    expect(out).toMatch(/^The owner declined/);
    expect(out).not.toMatch(/taken control|hasn't answered/);
    // The browser stays the agent's: nothing stopped or released it, and no help is left open.
    expect(sent).toEqual(["state", "request", "state", "wait"]);
    const before = calls.length;
    t.declining("a1"); t.ownerDeclined("a1", true);
    expect(calls).toHaveLength(before);
  });

  it("4. the agent is told the owner declined and did not do it, in the wait and in the ended-turn wake, never that it was done", async () => {
    const { t, calls } = mk();
    t.opened("a1", { conversationId: "c1", why: "2-step code", tainted: false });
    t.declining("a1"); t.ownerDeclined("a1", true);
    const line = calls[0]![2];
    expect(line).toMatch(/^The owner declined your request for help/);
    expect(line).toContain("They did not do it");
    expect(line).not.toMatch(DONE);

    const w = mk();
    let held: (() => void) | undefined;
    const help = createBrowserHelp({
      hasBrowser: () => true, agentName: () => "Ada", agentTainted: () => false, today: () => "2026-12-16", tellOwner: () => undefined, audit: () => undefined, noteState: () => undefined, track: w.t,
      control: async (_a, c) => c["cmd"] === "state" ? { running: true, control: { holder: "agent", since: 1, pending: false } } as never
        : c["cmd"] === "wait" ? await new Promise((r) => { held = () => r({ holder: "agent", pending: false }); }) : { ok: true } as never,
    });
    const p = help({ agentId: "a1", conversationId: "c1" } as never, "sign in");
    await new Promise((r) => setTimeout(r, 20));
    w.t.declining("a1"); w.t.ownerDeclined("a1", true); held?.();
    const out = String(await p);
    expect(out).toMatch(/^The owner declined/);
    expect(out).toContain("They did not do it");
    expect(out).not.toMatch(DONE);
    expect(w.calls).toEqual([]); // the wait got it, so no second wake
  });
});
