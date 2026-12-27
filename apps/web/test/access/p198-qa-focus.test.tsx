// #198 web QA [automapal-orcie-fe-4]: after each action on the C3 share and C4 room screens, keyboard focus lands on a control, not
// the page. A button that is disabled while busy (or hides once used) dropped focus to <body>; these pin where it goes instead.
// fireEvent.click doesn't move focus, so focus starts on <body>, as it is in a browser once the pressed button is disabled.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type PendingRoomRequest } from "../../src/api";
import { PeerBudgetField, PeerSharesPanel } from "../../src/PeerShares";
import { PeerAgentsPanel, RemoteDmView } from "../../src/RemoteAgents";
import { PendingRoomRequests, RoomApplyForm, consentText } from "../../src/RoomApply";
import { RoomSharing, type RemoteMember, type SharedOrg } from "../../src/RoomSharing";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); });

const focused = () => document.activeElement as HTMLElement | null;
const row = (testid: string, attr: string, v: string) => screen.getAllByTestId(testid).find((e) => e.getAttribute(attr) === v)!;
const refuse = () => { throw new ApiError(500, "internal"); };

describe("C3 share screen", () => {
  const ADA = { agentId: "agent_ada", name: "Ada", role: "", shared: false, budgetPct: 25 };
  const BEN = { agentId: "agent_ben", name: "Ben", role: "", shared: true, budgetPct: 40 };
  const panel = (shareAgent: () => Promise<unknown>) => {
    const api = { ownSharedAgents: async () => ({ agents: [ADA, BEN] }), shareAgent: vi.fn(shareAgent), unshareAgent: vi.fn(async () => undefined) } as unknown as Api;
    render(<PeerSharesPanel api={api} peer={{ id: "peer_1", name: "Studio" }} onClose={vi.fn()} onSignedOut={vi.fn()} />);
  };

  it("share toggle: focus goes back to that row's checkbox after a share and after a refusal", async () => {
    panel(async () => ({ ...ADA, shared: true }));
    await screen.findAllByTestId("share-row");
    fireEvent.click(within(row("share-row", "data-id", "agent_ada")).getByTestId("share-toggle"));
    await waitFor(() => expect(focused()).toBe(within(row("share-row", "data-id", "agent_ada")).getByTestId("share-toggle")));
    cleanup();
    panel(async () => refuse());
    await screen.findAllByTestId("share-row");
    fireEvent.click(within(row("share-row", "data-id", "agent_ada")).getByTestId("share-toggle"));
    await screen.findByTestId("share-error");
    await waitFor(() => expect(focused()).toBe(within(row("share-row", "data-id", "agent_ada")).getByTestId("share-toggle")));
  });

  it("budget Save hides once saved: focus goes to that row's budget box", async () => {
    panel(async () => ({ ...BEN, budgetPct: 50 }));
    await screen.findAllByTestId("share-row");
    const ben = row("share-row", "data-id", "agent_ben");
    fireEvent.change(within(ben).getByTestId("share-budget"), { target: { value: "50" } });
    fireEvent.click(within(ben).getByTestId("share-budget-save"));
    await waitFor(() => expect(within(row("share-row", "data-id", "agent_ben")).queryByTestId("share-budget-save")).toBeNull());
    await waitFor(() => expect(focused()).toBe(within(row("share-row", "data-id", "agent_ben")).getByTestId("share-budget")));
  });

  it("the agent's total peer budget: focus goes back to its box after Save", async () => {
    const api = { peerBudget: async () => ({ totalPct: 20 }), setPeerBudget: vi.fn(async () => ({ totalPct: 30 })) } as unknown as Api;
    render(<PeerBudgetField api={api} agentId="agent_ada" />);
    fireEvent.change(await screen.findByTestId("peer-budget-input"), { target: { value: "30" } });
    fireEvent.click(screen.getByTestId("peer-budget-save"));
    await screen.findByTestId("peer-budget-saved");
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("peer-budget-input")));
  });
});

describe("C3 DM with a peer's agent", () => {
  it("opening focuses the DM title; a send returns focus to the box; closing returns it to that agent's Message", async () => {
    const REX = { ref: "r_rex", name: "Rex", role: "" }, SAM = { ref: "r_sam", name: "Sam", role: "" };
    const api = { peerAgents: async () => ({ agents: [REX, SAM], stale: false }), remoteDm: async () => ({ messages: [] }), sendRemoteDm: vi.fn(async () => undefined) } as unknown as Api;
    render(<PeerAgentsPanel api={api} peer={{ id: "peer_1", name: "Studio" }} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    await screen.findAllByTestId("peer-agent");
    fireEvent.click(within(row("peer-agent", "data-ref", "r_sam")).getByTestId("peer-agent-message"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("remote-dm-title")));
    fireEvent.change(screen.getByTestId("remote-dm-text"), { target: { value: "hi" } });
    act(() => focused()?.blur());
    fireEvent.click(screen.getByTestId("remote-dm-send"));
    await waitFor(() => expect(screen.getByTestId("remote-dm-text")).toHaveValue(""));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("remote-dm-text")));
    act(() => focused()?.blur());
    fireEvent.click(screen.getByTestId("remote-dm-close"));
    await waitFor(() => expect(focused()).toBe(within(row("peer-agent", "data-ref", "r_sam")).getByTestId("peer-agent-message")));
  });

  it("a send pressed on Send (which the browser blurs once it is disabled) still lands focus on the box", async () => {
    let settle: () => void = () => undefined;
    const api = { remoteDm: async () => ({ messages: [] }), sendRemoteDm: vi.fn(() => new Promise<void>((r) => { settle = r; })) } as unknown as Api;
    render(<RemoteDmView api={api} peerId="peer_1" agent={{ ref: "r_sam", name: "Sam", role: "" }} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    fireEvent.change(screen.getByTestId("remote-dm-text"), { target: { value: "hi" } });
    act(() => screen.getByTestId("remote-dm-send").focus());
    fireEvent.click(screen.getByTestId("remote-dm-send"));
    // #329 [automapal-orcie-fe-2]: Send is aria-disabled while sending (it keeps focus); a blur anyway still lands on the box.
    await waitFor(() => expect(screen.getByTestId("remote-dm-send")).toHaveAttribute("aria-disabled", "true"));
    act(() => focused()?.blur());
    await act(async () => settle());
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("remote-dm-text")));
  });
});

describe("C4 asking to join a room, and Needs you", () => {
  it("apply: after a send focus starts the cleared form again; after a refusal it stays on Send", async () => {
    let fail = false;
    const api = { applyToRoom: vi.fn(async () => { if (fail) throw new ApiError(429, "rate_limited"); }) } as unknown as Api;
    render(<RoomApplyForm api={api} onSignedOut={vi.fn()} />);
    const fill = () => {
      fireEvent.change(screen.getByTestId("room-apply-identifier"), { target: { value: "bob.user.orcie.automapal.com" } });
      fireEvent.change(screen.getByTestId("room-apply-room"), { target: { value: "r1" } });
    };
    fill();
    fireEvent.click(screen.getByTestId("room-apply-send"));
    await screen.findByTestId("room-apply-sent");
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("room-apply-identifier")));
    fail = true; fill();
    act(() => focused()?.blur());
    fireEvent.click(screen.getByTestId("room-apply-send"));
    await screen.findByTestId("room-apply-error");
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("room-apply-send")));
  });

  const req = (id: number): PendingRoomRequest => ({ id, kind: "apply", identifier: `org${id}`, org: null, fingerprint: null, roomId: "r1", title: "Plans", createdAt: 1, expiresAt: 2 });
  it("an answered row hands focus to the next row's Accept (the previous one's for the last row)", async () => {
    let rows = [req(1), req(2), req(3)];
    const api = { pendingRoomRequests: async () => rows, answerRoomRequest: vi.fn(async (id: number) => { rows = rows.filter((r) => r.id !== id); }) } as unknown as Api;
    render(<PendingRoomRequests api={api} onSignedOut={vi.fn()} />);
    await screen.findAllByTestId("room-pending-row");
    fireEvent.click(within(row("room-pending-row", "data-id", "2")).getByTestId("room-pending-accept"));
    await waitFor(() => expect(screen.getAllByTestId("room-pending-row")).toHaveLength(2));
    await waitFor(() => expect(focused()).toBe(within(row("room-pending-row", "data-id", "3")).getByTestId("room-pending-accept")));
    act(() => focused()?.blur());
    fireEvent.click(within(row("room-pending-row", "data-id", "3")).getByTestId("room-pending-decline"));
    await waitFor(() => expect(screen.getAllByTestId("room-pending-row")).toHaveLength(1));
    await waitFor(() => expect(focused()).toBe(within(row("room-pending-row", "data-id", "1")).getByTestId("room-pending-accept")));
  });

  it("#190 [automapal-orcie-frontend]: answering the last row removes the section; focus goes to the selected Needs tab", async () => {
    let rows = [req(1)];
    const api = { pendingRoomRequests: async () => rows, answerRoomRequest: vi.fn(async () => { rows = []; }) } as unknown as Api;
    render(<><button type="button" data-testid="needs-tab" data-tab="open">Open</button><PendingRoomRequests api={api} onSignedOut={vi.fn()} /></>);
    fireEvent.click(await screen.findByTestId("room-pending-accept"));
    await waitFor(() => expect(screen.queryByTestId("room-pending-row")).toBeNull());
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("needs-tab")));
  });

  it("a refused answer keeps focus on the button pressed", async () => {
    const api = { pendingRoomRequests: async () => [req(1)], answerRoomRequest: vi.fn(async () => refuse()) } as unknown as Api;
    render(<PendingRoomRequests api={api} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("room-pending-decline"));
    await screen.findByTestId("room-pending-error");
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("room-pending-decline")));
  });

  it("the host's org list joins the language's way: \"A, B\" in English, \"A、B\" in Chinese", () => {
    const invite: PendingRoomRequest = { ...req(1), kind: "invite", orgs: ["Acme", "Beta"] };
    expect(consentText(invite)).toContain("People at Acme, Beta and their Orcies");
    act(() => setLocale("zh-CN"));
    expect(consentText(invite)).toContain("Acme、Beta 的成员");
  });
});

describe("C4 room header: Share", () => {
  const ACME: SharedOrg = { peerId: "peer_a", org: "Acme" };
  const m = (agentId: string, name: string): RemoteMember => ({ peerId: "peer_a", agentId, name, org: "Acme" });
  const open = async (o: Partial<Parameters<typeof RoomSharing>[0]> = {}) => {
    const props = {
      loadPaired: async () => [{ id: "peer_a", name: "Acme", connected: true }, { id: "peer_b", name: "Beta", connected: true }],
      sharedWith: [ACME], remoteMembers: [m("a1", "Ann"), m("a2", "Abe")],
      onShare: vi.fn(async () => undefined), onUnshare: vi.fn(async () => undefined), onRemoveAgent: vi.fn(async () => undefined),
      onInvite: vi.fn(async () => undefined), ...o,
    } as Parameters<typeof RoomSharing>[0];
    const r = render(<RoomSharing {...props} />);
    fireEvent.click(screen.getByTestId("room-share"));
    await screen.findByTestId("share-with");
    act(() => focused()?.blur());
    return { ...r, props };
  };

  it("Cancel on the stop-sharing question returns focus to that org's Stop sharing", async () => {
    await open();
    fireEvent.click(screen.getByTestId("share-remove-org"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-remove-cancel")));
    act(() => focused()?.blur());
    fireEvent.click(screen.getByTestId("share-remove-cancel"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-remove-org")));
  });

  it("stop sharing: on success focus goes to the Share button; on a refusal it stays on the confirm button", async () => {
    const { rerender, props } = await open({ onUnshare: vi.fn(async () => undefined) });
    fireEvent.click(screen.getByTestId("share-remove-org"));
    act(() => focused()?.blur());
    fireEvent.click(screen.getByTestId("share-remove-confirm"));
    await waitFor(() => expect(screen.queryByTestId("share-remove-ask")).toBeNull());
    rerender(<RoomSharing {...props} sharedWith={[]} remoteMembers={[]} />);
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("room-share")));
    cleanup();
    await open({ onUnshare: vi.fn(async () => refuse()) });
    fireEvent.click(screen.getByTestId("share-remove-org"));
    act(() => focused()?.blur());
    fireEvent.click(screen.getByTestId("share-remove-confirm"));
    await screen.findByTestId("room-share-error");
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-remove-confirm")));
  });

  it("removing an agent hands focus to the next agent's Remove, then the org's Stop sharing; a refusal keeps it", async () => {
    const { rerender, props } = await open();
    const removeOf = (id: string) => within(row("share-agent", "data-key", `peer_a ${id}`)).getByTestId("share-remove-agent");
    fireEvent.click(removeOf("a1"));
    rerender(<RoomSharing {...props} remoteMembers={[m("a2", "Abe")]} />);
    await waitFor(() => expect(focused()).toBe(removeOf("a2")));
    act(() => focused()?.blur());
    fireEvent.click(removeOf("a2"));
    rerender(<RoomSharing {...props} remoteMembers={[]} />);
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-remove-org")));
    cleanup();
    await open({ onRemoveAgent: vi.fn(async () => refuse()) });
    fireEvent.click(removeOf("a2"));
    await screen.findByTestId("room-share-error");
    await waitFor(() => expect(focused()).toBe(removeOf("a2")));
  });

  it("share with an org: focus goes to its new Stop sharing; on a refusal it stays on that org's button", async () => {
    const { rerender, props } = await open();
    fireEvent.click(screen.getByTestId("share-with"));
    rerender(<RoomSharing {...props} sharedWith={[ACME, { peerId: "peer_b", org: "Beta" }]} />);
    await waitFor(() => expect(focused()).toBe(within(row("share-org", "data-id", "peer_b")).getByTestId("share-remove-org")));
    cleanup();
    await open({ onShare: vi.fn(async () => refuse()) });
    fireEvent.click(screen.getByTestId("share-with"));
    await screen.findByTestId("room-share-error");
    await waitFor(() => expect(focused()).toBe(row("share-with", "data-id", "peer_b")));
  });

  it("invite: focus returns to the identifier box after a send, and to Send after a refusal", async () => {
    let fail = false;
    await open({ onInvite: vi.fn(async () => { if (fail) refuse(); return undefined; }) });
    const send = () => {
      fireEvent.change(screen.getByTestId("share-invite-identifier"), { target: { value: "bob.user.orcie.automapal.com" } });
      act(() => focused()?.blur());
      fireEvent.submit(screen.getByTestId("share-invite"));
    };
    send();
    await screen.findByTestId("share-invite-sent");
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-invite-identifier")));
    fail = true; send();
    await screen.findByTestId("room-share-error");
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-invite-send")));
  });
});
