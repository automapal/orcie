import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/adapters/fake-provider.js";

// A scripted reply with an agent is taken only by that agent's turn, so a stray turn of another agent that starts first can't
// eat it (release flake 786be1a on requests.spec). Unscripted-for replies keep their order for everyone.
const text = async (p: FakeProvider, agentId: string) => {
  const t = p.runTurn({ agentId, sessionRef: undefined, prompt: "hi", model: "m" } as never);
  let out = ""; for await (const e of t) if (e.type === "text") out += e.text;
  return out;
};
describe("FakeProvider.script(replies, forAgent)", () => {
  it("a reply for agent A is not taken by agent B's turn that starts first", async () => {
    const p = new FakeProvider();
    p.script(["for A"], "a");
    expect(await text(p, "b")).toBe("echo: hi");
    expect(await text(p, "a")).toBe("for A");
  });
  it("replies without an agent keep their order for any turn, and an agent's reply is skipped over, not lost", async () => {
    const p = new FakeProvider();
    p.script(["only A"], "a"); p.script(["first for anyone", "second for anyone"]);
    expect(await text(p, "b")).toBe("first for anyone");
    expect(await text(p, "c")).toBe("second for anyone");
    expect(await text(p, "a")).toBe("only A");
  });
});
