// D62: every agent has a browser, so "browsing" (an AgentStatus the server sends while a browser call runs) gets its own dot and
// words, and counts as working wherever the page asks whether an agent is busy (Stop, the sidebar's live mark, the footer).
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatHeader } from "../../src/ChatHeader";
import { footerStatus, isBusy, uiStatus, workingPlaces } from "../../src/status";

const conv = { id: "dm1", kind: "owner-dm", title: "Ada", unread: 0, lastSeq: 0, lastMessageAt: null } as never;
const agent = (extra: object) => ({ name: "Ada", status: "idle", model: "sonnet", ...extra }) as never;

describe("browsing status (D62)", () => {
  it("is its own status and counts as busy", () => {
    expect(uiStatus("browsing")).toBe("browsing");
    expect([isBusy("browsing"), isBusy("working"), isBusy("idle"), isBusy(undefined)]).toEqual([true, true, false, false]);
    expect(workingPlaces({ id: "a", status: "browsing", dmId: "dm1" })).toEqual(["dm1"]);
    expect(workingPlaces({ id: "a", status: "browsing", workingIn: ["room1"] })).toEqual(["room1"]);
  });
  it("is counted apart in the footer", () => {
    expect(footerStatus([{ status: "working" }, { status: "browsing" }, { status: "idle" }], true)).toBe("3 agents · 1 working, 1 browsing");
    expect(footerStatus([{ status: "browsing" }], true)).toBe("1 agent · 1 browsing");
    expect(footerStatus([{ status: "idle" }], true)).toBe("1 agent · all idle");
  });
  it("shows Browsing… with the browsing dot in a DM header, without the model, and keeps Stop", () => {
    render(<ChatHeader conversation={conv} agent={agent({ status: "browsing" })} working onStop={() => undefined} />);
    expect(screen.getByText("Browsing…")).toBeInTheDocument();
    expect(screen.getAllByTestId("status-dot").some((d) => d.getAttribute("data-status") === "browsing")).toBe(true);
    expect(screen.queryByText(/sonnet/)).toBeNull();
    expect(screen.getByTestId("stop")).toBeInTheDocument();
  });
});
