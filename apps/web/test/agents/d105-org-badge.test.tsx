// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MessageItem } from "../../src/MessageItem";
import type { MessageView } from "../../src/contract";

const base = { conversationId: "c1", seq: 1, senderId: "p1", senderName: "Owner", senderRole: "member", text: "hi", createdAt: "2026-12-09T10:00:00Z", attachments: [] } as unknown as MessageView;

describe("D105: a person from another Orcie on the host", () => {
  it("shows the org label and no role badge (they hold no role in this org)", () => {
    render(<MessageItem message={{ ...base, senderOrg: "Bravo" } as MessageView} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-org").textContent).toBe(" · Bravo");
    expect(screen.queryByTestId("post-role")).toBeNull();
    expect(screen.queryByText("Contributor")).toBeNull();
  });
  it("a member of this org still shows Contributor", () => {
    render(<MessageItem message={base} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-role").textContent).toBe("Contributor");
  });
});
