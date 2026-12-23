import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TypingIndicator, liveTyping } from "../../src/TypingIndicator";

describe("liveTyping (a stale indicator never sticks)", () => {
  it("keeps agents seen within the window and drops the rest", () => {
    const seen = { a1: 1000, a2: 20000 };
    expect(liveTyping(["a1", "a2"], seen, 25000, 10000)).toEqual(["a2"]);
  });
  it("drops an agent with no timestamp", () => {
    expect(liveTyping(["a1"], {}, 5000, 10000)).toEqual([]);
  });
});

describe("TypingIndicator", () => {
  const names = { a1: "Ann", a2: "Bob" };
  it("renders nothing when nobody is typing", () => {
    render(<TypingIndicator agentIds={[]} names={names} />);
    expect(screen.queryByTestId("typing")).toBeNull();
  });
  it("names one agent", () => {
    render(<TypingIndicator agentIds={["a1"]} names={names} />);
    expect(screen.getByTestId("typing")).toHaveTextContent("Ann is typing");
  });
  it("names two agents", () => {
    render(<TypingIndicator agentIds={["a1", "a2"]} names={names} />);
    expect(screen.getByTestId("typing")).toHaveTextContent("Ann and Bob are typing");
  });
  it("summarises more than two", () => {
    render(<TypingIndicator agentIds={["a1", "a2", "a3"]} names={names} />);
    expect(screen.getByTestId("typing")).toHaveTextContent("3 agents are typing");
  });
  it("falls back to the id and renders names as plain text", () => {
    render(<TypingIndicator agentIds={["zed"]} names={{ zed: "<b>Z</b>" }} />);
    expect(screen.getByTestId("typing").querySelector("b")).toBeNull();
    render(<TypingIndicator agentIds={["unknown-1"]} names={{}} />);
    expect(screen.getAllByTestId("typing")[1]).toHaveTextContent("unknown-1 is typing");
  });
});
