// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { UnreviewedMarker, unreviewedLine } from "../src/UnreviewedMarker";

describe("D91 unreviewed peer marker", () => {
  it("names the orgs and says how to let an agent act", () => {
    render(<UnreviewedMarker unreviewed={{ kind: "peer", orgs: ["Acme", "Beta"] }} mirror={false} />);
    expect(screen.getByTestId("unreviewed-peer")).toHaveTextContent("Messages from Acme, Beta not yet reviewed. @mention an agent to let it act on them.");
  });
  it("shows nothing for null, for the members kind, or for odd input", () => {
    for (const u of [null, undefined, { kind: "members" }, { kind: "peer", orgs: [] }, { kind: "peer", orgs: [" "] }, { kind: "peer" }, "peer", 3]) {
      expect(unreviewedLine(u, false), JSON.stringify(u)).toBeNull();
    }
  });
  it("never shows on a mirror, even if the server sends it (mutation: ignore the mirror flag)", () => {
    const { container } = render(<UnreviewedMarker unreviewed={{ kind: "peer", orgs: ["Acme"] }} mirror />);
    expect(container).toBeEmptyDOMElement();
  });
});
