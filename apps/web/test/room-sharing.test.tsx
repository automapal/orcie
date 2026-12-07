import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import { MessageItem } from "../src/MessageItem";
import { RoomSharing, sharingOf } from "../src/RoomSharing";
import type { MessageView } from "../src/contract";

const paired = [{ id: "p-acme", name: "Acme", connected: true }, { id: "p-beta", name: "Beta", connected: false }];

describe("C4: sharing a room with another Orcie (host owner)", () => {
  it("lists paired Orcies not yet shared, and sharing sends that one", async () => {
    const onShare = vi.fn(async () => undefined);
    render(<RoomSharing loadPaired={async () => paired} sharedWith={[{ peerId: "p-beta", org: "Beta" }]} remoteMembers={[]}
      onShare={onShare} onUnshare={vi.fn()} onRemoveAgent={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-share"));
    const offers = await screen.findAllByTestId("share-with");
    expect(offers.map((b) => b.textContent)).toEqual(["Share with Acme"]);
    expect(screen.getByTestId("share-no-agents").textContent).toBe("No agents from Beta yet. Its owner adds them.");
    fireEvent.click(offers[0]!);
    await waitFor(() => expect(onShare).toHaveBeenCalledWith("p-acme"));
  });

  it("removes one remote agent, or stops sharing with the whole Orcie", async () => {
    const onUnshare = vi.fn(async () => undefined);
    const onRemoveAgent = vi.fn(async () => undefined);
    render(<RoomSharing loadPaired={async () => paired} sharedWith={[{ peerId: "p-acme", org: "Acme" }]}
      remoteMembers={[{ peerId: "p-acme", agentId: "r1", name: "Scout", org: "Acme" }, { peerId: "p-other", agentId: "r2", name: "Elsewhere", org: "Other" }]}
      onShare={vi.fn()} onUnshare={onUnshare} onRemoveAgent={onRemoveAgent} />);
    fireEvent.click(screen.getByTestId("room-share"));
    const rows = await screen.findAllByTestId("share-agent");
    expect(rows).toHaveLength(1);
    expect(within(rows[0]!).getByText("Scout")).toBeTruthy();
    fireEvent.click(within(rows[0]!).getByTestId("share-remove-agent"));
    await waitFor(() => expect(onRemoveAgent).toHaveBeenCalledWith("p-acme", "r1"));
    fireEvent.click(screen.getByTestId("share-remove-org"));
    await waitFor(() => expect(onUnshare).toHaveBeenCalledWith("p-acme"));
  });

  it("says so when there is nobody to share with, and shows a refusal", async () => {
    const { unmount } = render(<RoomSharing loadPaired={async () => []} sharedWith={[]} remoteMembers={[]} onShare={vi.fn()} onUnshare={vi.fn()} onRemoveAgent={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-share"));
    expect((await screen.findByTestId("share-none")).textContent).toContain("Pair with another Orcie");
    unmount();
    render(<RoomSharing loadPaired={async () => paired.slice(0, 1)} sharedWith={[]} remoteMembers={[]}
      onShare={async () => { throw new ApiError(403, "forbidden"); }} onUnshare={vi.fn()} onRemoveAgent={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-share"));
    fireEvent.click(await screen.findByTestId("share-with"));
    expect((await screen.findByTestId("room-share-error")).textContent).toBe("You are not allowed to do that.");
  });

  it("says why the server refused, by its 409 code", async () => {
    render(<RoomSharing loadPaired={async () => paired.slice(0, 1)} sharedWith={[]} remoteMembers={[]}
      onShare={async () => { throw new ApiError(409, "peer_unreachable"); }} onUnshare={vi.fn()} onRemoveAgent={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-share"));
    fireEvent.click(await screen.findByTestId("share-with"));
    expect((await screen.findByTestId("room-share-error")).textContent).toBe("That Orcie can't be reached right now. Nothing was changed.");
  });

  it("reads only well-formed sharing fields from a room view", () => {
    expect(sharingOf({ sharedWith: [{ peerId: "p", org: "Acme" }, { peerId: 3 }], remoteMembers: [{ peerId: "p", agentId: "r", name: "S", org: "Acme" }, { name: "x" }] }))
      .toEqual({ sharedWith: [{ peerId: "p", org: "Acme" }], remoteMembers: [{ peerId: "p", agentId: "r", name: "S", org: "Acme" }] });
    expect(sharingOf({})).toEqual({ sharedWith: [], remoteMembers: [] });
  });
});

describe("C4: a remote agent's post carries its org", () => {
  const base: MessageView = { conversationId: "r", seq: 1, senderId: "remote:x", senderName: "Scout", senderRole: "agent", text: "hi", createdAt: "2026-12-07T18:00:00Z", attachments: [] } as unknown as MessageView;
  it("shows the org next to the name, and nothing for a local agent", () => {
    const { rerender } = render(<ul><MessageItem message={{ ...base, senderOrg: "Acme" } as MessageView} showHeader isOwner focused={false} /></ul>);
    expect(screen.getByTestId("post-org").textContent).toBe("Acme");
    rerender(<ul><MessageItem message={base} showHeader isOwner focused={false} /></ul>);
    expect(screen.queryByTestId("post-org")).toBeNull();
  });
});
