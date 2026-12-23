import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { RoomSharing, sharingOf, withRemoteActivity } from "../../src/RoomSharing";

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
    // Asked first, with Cancel focused; Cancel sends nothing.
    expect(document.activeElement).toBe(screen.getByTestId("share-remove-cancel"));
    fireEvent.click(screen.getByTestId("share-remove-cancel"));
    expect(onUnshare).not.toHaveBeenCalled();
    expect(screen.queryByTestId("share-remove-ask")).toBeNull();
    fireEvent.click(screen.getByTestId("share-remove-org"));
    expect(screen.getByTestId("share-remove-ask").textContent).toContain("Remove Acme from this room?");
    fireEvent.click(screen.getByTestId("share-remove-confirm"));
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
      .toEqual({ sharedWith: [{ peerId: "p", org: "Acme" }], remoteMembers: [{ peerId: "p", agentId: "r", name: "S", org: "Acme" }], invitesPending: [] });
    expect(sharingOf({})).toEqual({ sharedWith: [], remoteMembers: [], invitesPending: [] });
  });

  // C3 #359: a remote agent's live state and the tool label only (never arguments); absent reads as idle.
  it("reads a remote member's state and tool label, dropping anything malformed", () => {
    const { remoteMembers } = sharingOf({ remoteMembers: [
      { peerId: "p", agentId: "a", name: "Scout", org: "Acme", state: "working", tool: "bash" },
      { peerId: "p", agentId: "b", name: "Reader", org: "Acme", state: "browsing" },
      { peerId: "p", agentId: "c", name: "Idle", org: "Acme", state: "idle", tool: "bash" },
      { peerId: "p", agentId: "d", name: "Odd", org: "Acme", state: "dancing", tool: "bash" },
      { peerId: "p", agentId: "e", name: "BadLabel", org: "Acme", state: "working", tool: "bash --help; rm -rf /" },
      { peerId: "p", agentId: "f", name: "TooLong", org: "Acme", state: "working", tool: "x".repeat(41) },
    ] });
    expect(remoteMembers).toEqual([
      { peerId: "p", agentId: "a", name: "Scout", org: "Acme", state: "working", tool: "bash" },
      { peerId: "p", agentId: "b", name: "Reader", org: "Acme", state: "browsing" },
      { peerId: "p", agentId: "c", name: "Idle", org: "Acme", state: "idle" },
      { peerId: "p", agentId: "d", name: "Odd", org: "Acme" },
      { peerId: "p", agentId: "e", name: "BadLabel", org: "Acme", state: "working" },
      { peerId: "p", agentId: "f", name: "TooLong", org: "Acme", state: "working" },
    ]);
  });

  it("shows each remote agent's live dot and tool label in the share panel", async () => {
    render(<RoomSharing loadPaired={async () => paired} sharedWith={[{ peerId: "p-acme", org: "Acme" }]}
      remoteMembers={[
        { peerId: "p-acme", agentId: "r1", name: "Scout", org: "Acme", state: "working", tool: "bash" },
        { peerId: "p-acme", agentId: "r2", name: "Reader", org: "Acme", state: "browsing" },
        { peerId: "p-acme", agentId: "r3", name: "Resting", org: "Acme" },
      ]}
      onShare={vi.fn()} onUnshare={vi.fn()} onRemoveAgent={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-share"));
    const rows = await screen.findAllByTestId("share-agent");
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["working", "browsing", "idle"]);
    expect(rows.map((r) => within(r).getByTestId("status-dot").getAttribute("data-status"))).toEqual(["working", "browsing", "idle"]);
    expect(within(rows[0]!).getByTestId("share-agent-activity").textContent).toBe("Bash");
    expect(within(rows[1]!).getByTestId("share-agent-activity").textContent).toBe("Browsing…");
    expect(within(rows[2]!).queryByTestId("share-agent-activity")).toBeNull();
  });

  // C3 #359: the owner's `room.activity` stream event overrides the state fetched with the room view; idle drops the tool label.
  it("overlays live room.activity state on the fetched remote members", () => {
    const fetched = [
      { peerId: "p", agentId: "a", name: "Scout", org: "Acme", state: "working" as const, tool: "bash" },
      { peerId: "p", agentId: "b", name: "Reader", org: "Acme", state: "working" as const, tool: "bash" },
      { peerId: "p", agentId: "c", name: "Resting", org: "Acme", state: "idle" as const },
    ];
    const live = withRemoteActivity(fetched, {
      a: { state: "idle", tool: "bash" },
      b: { state: "browsing" },
      c: { state: "working", tool: "web_search" },
      gone: { state: "working", tool: "bash" },
    });
    expect(live).toEqual([
      { peerId: "p", agentId: "a", name: "Scout", org: "Acme", state: "idle" },
      { peerId: "p", agentId: "b", name: "Reader", org: "Acme", state: "browsing" },
      { peerId: "p", agentId: "c", name: "Resting", org: "Acme", state: "working", tool: "web_search" },
    ]);
    expect(withRemoteActivity(fetched, undefined)).toEqual(fetched);
  });
});
