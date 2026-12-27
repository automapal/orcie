import { describe, expect, it } from "vitest";
import { defaultEcho } from "../../src/adapters/fake-provider.js";

// #401: "echo: ..." at the start of a post asks the agent named echo, so echoing an echo started an endless loop in a room.
describe("fake provider default echo", () => {
  it("echoes a person's text and stays silent on an echo", () => {
    expect(defaultEcho("hello")).toBe("echo: hello");
    expect(defaultEcho("@KeeperAbc hello")).toBe("echo: @KeeperAbc hello");
    expect(defaultEcho("echo: hello")).toBe("NO_REPLY");
  });
});
