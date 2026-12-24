// [automapal-orcie-be-3] #153 soak: the e2e server's FakeProvider kept every turn (and its closures), so its heap grew ~41 MB
// an hour under the stub load. It now keeps the last MAX_TURNS, numbered by `seq` so a reader can still find the new ones.
import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/adapters/fake-provider.js";

const turn = async (p: FakeProvider, prompt: string) => {
  for await (const _ of p.runTurn({ agentId: "a", sessionRef: undefined, prompt, model: "m" } as never)) void _;
};
describe("FakeProvider.turns cap", () => {
  it("keeps the last 200 turns, numbered by seq, and counts the dropped ones", async () => {
    const p = new FakeProvider();
    expect(FakeProvider.MAX_TURNS).toBe(200);
    for (let i = 1; i <= 250; i++) await turn(p, `t${i}`);
    expect(p.turns).toHaveLength(200);
    expect(p.turnCount).toBe(250);
    expect(p.turns[0]).toMatchObject({ seq: 51, prompt: "t51" });
    expect(p.turns.at(-1)).toMatchObject({ seq: 250, prompt: "t250" });
    // A reader's cursor by seq still finds the next turn once the list is full; one by list length would not.
    const before = p.turns.at(-1)!.seq;
    await turn(p, "next");
    expect(p.turns).toHaveLength(200);
    expect(p.turns.filter((t) => t.seq > before).map((t) => t.prompt)).toEqual(["next"]);
  });
  it("reset() starts the count again", async () => {
    const p = new FakeProvider();
    await turn(p, "x"); await turn(p, "y");
    p.reset();
    expect(p.turns).toHaveLength(0);
    expect(p.turnCount).toBe(0);
    await turn(p, "z");
    expect(p.turns).toEqual([expect.objectContaining({ seq: 1, prompt: "z" })]);
  });
});
