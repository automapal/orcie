// C3 #359: other Orcies' working agents show in the room header's subtitle, so a phone (avatar stack hidden) sees them.
// [automapal-orcie-frontend]
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatHeader } from "../../src/ChatHeader";
import type { ConversationView } from "../../src/contract";

const room = { id: "r", kind: "room", title: "Launch", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" } as unknown as ConversationView;
const mk = (state: string) => [{ name: "Scout", status: state, role: "from Acme", remote: true }];

describe("#359 header subtitle names remote working agents", () => {
  it("names a working or browsing remote agent, and says nothing once idle", () => {
    const { rerender } = render(<ChatHeader conversation={room} working={false} isOwner members={mk("working")} />);
    expect(screen.getByText("Scout working")).toBeTruthy();
    rerender(<ChatHeader conversation={room} working={false} isOwner members={mk("browsing")} />);
    expect(screen.getByText("Scout working")).toBeTruthy();
    rerender(<ChatHeader conversation={room} working={false} isOwner members={mk("idle")} />);
    expect(screen.queryByText("Scout working")).toBeNull();
  });
  it("joins local and remote names", () => {
    render(<ChatHeader conversation={room} working isOwner workingNames={["Anne"]} members={mk("working")} />);
    expect(screen.getByText("Anne, Scout working")).toBeTruthy();
  });
});
