import { describe, expect, it } from "vitest";
import { FakeProvider } from "../src/adapters/fake-provider.js";

// #401: the default echo repeated "@Name", so two fake agents in a room woke each other forever and starved the event loop.
describe("fake provider default echo", () => {
  it("does not re-mention the agent it answers", async () => {
    const p = new FakeProvider();
    const out: string[] = [];
    for await (const ev of p.runTurn({ agentId: "k", sessionRef: undefined, prompt: "@KeeperAbc hello in the room", model: "m" } as never) as AsyncIterable<{ type: string; text?: string }>) if (ev.type === "text" && ev.text) out.push(ev.text);
    expect(out.join("")).toBe("echo: KeeperAbc hello in the room");
  });
});
