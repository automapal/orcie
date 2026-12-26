// #287 [automapal-orcie-fe-3]: Settings → Peers + Share. Focus stays on a real control when a panel opens or closes or a row is
// cut, and each error message is linked to the field it is about.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import { PairingSection } from "../../src/Pairing";
import { SharedNameSection } from "../../src/SharedNameSection";
import { PeerBudgetField, PeerSharesPanel } from "../../src/PeerShares";
import { InviteSection } from "../../src/PeerInvites";
import type { InviteView } from "../../src/api";
import type { PeerView } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { encodePairingCode } from "@orcie/contract";

afterEach(() => { cleanup(); act(() => setLocale("en")); });

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const peer = (o: Partial<PeerView> = {}): PeerView => ({
  id: "peer_1", instanceId: "0".repeat(32), name: "Studio Mac", fingerprint: "a1b2 c3d4 e5f6 0718 293a 4b5c", state: "active", confirmedByMe: true,
  confirmedByPeer: true, connected: true, via: "direct", address: "100.64.0.7:7792", createdAt: "2026-12-04T10:00:00Z", ...o,
});
const B32 = "A".repeat(43);
const GOOD_CODE = () => encodePairingCode({ v: 1, c: "code_12345", i: "f".repeat(32), n: "Studio", k: B32, a: "100.64.0.7:7792", s: B32, e: new Date(Date.now() + 600_000).toISOString() });
const focused = () => document.activeElement as HTMLElement | null;
const inRow = (id: string, testid: string) => document.querySelector(`[data-testid="pair-row"][data-id="${id}"] [data-testid="${testid}"]`);

function pairingApi(list: PeerView[]) {
  const state = { peers: [...list] };
  const api = {
    peersAvailable: vi.fn(async () => true),
    peers: vi.fn(async () => ({ peers: state.peers, codes: [] })),
    createPairingCode: vi.fn(async () => ({ id: "code_1", code: "orcie-pair:1:x", expiresAt: new Date(Date.now() + 600_000).toISOString() })),
    pairingCodeState: vi.fn(async () => ({ state: "waiting", expiresAt: new Date(Date.now() + 600_000).toISOString() })),
    cancelPairingCode: vi.fn(async () => undefined),
    cutPeer: vi.fn(async (id: string) => { state.peers = state.peers.filter((p) => p.id !== id); }),
  };
  return api as unknown as Api;
}

async function apiWith(handler: (url: string, init?: RequestInit) => Response) {
  const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => String(u) === "/api/session" ? json({ csrfToken: "t", features: { sharedAgents: true } }) : handler(String(u), i));
  const api = new Api({ fetch: f as unknown as typeof fetch });
  await api.session();
  return api;
}

describe("#287 pairing: focus follows the panels and the cut", () => {
  it("Make a code → Copy; Cancel → Make a code; Enter a code → the paste box; its Cancel → Enter a code", async () => {
    render(<PairingSection api={pairingApi([])} onSignedOut={vi.fn()} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("pair-create"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("pair-code-copy")));
    fireEvent.click(screen.getByTestId("pair-code-cancel"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("pair-create")));
    fireEvent.click(screen.getByTestId("pair-enter"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("pair-paste")));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("pair-enter")));
  });
  it("#399 [automapal-orcie-fe-4]: Escape on the code cancels it, closes the panel and puts focus back on Make a code, in English and Chinese", async () => {
    for (const loc of ["en", "zh-CN"] as const) {
      act(() => setLocale(loc));
      const api = pairingApi([]);
      render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={0} />);
      fireEvent.click(await screen.findByTestId("pair-create"));
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("pair-code-copy")));
      fireEvent.keyDown(focused()!, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("pair-code-panel")).toBeNull());
      expect(api.cancelPairingCode).toHaveBeenCalledWith("code_1");
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("pair-create")));
      cleanup();
    }
  });
  it("#174: a pasted code that is accepted moves focus to the fingerprint to compare, in English and Chinese [automapal-orcie-frontend]", async () => {
    for (const loc of ["en", "zh-CN"] as const) {
      act(() => setLocale(loc));
      const api = pairingApi([]) as unknown as Record<string, unknown>;
      const fresh = peer({ state: "pending_confirm", confirmedByMe: false, confirmedByPeer: false, connected: false });
      api.acceptPairingCode = vi.fn(async () => fresh);
      api.peers = vi.fn(async () => ({ peers: [fresh], codes: [] }));
      const { unmount } = render(<PairingSection api={api as unknown as Api} onSignedOut={vi.fn()} pollMs={0} />);
      fireEvent.click(await screen.findByTestId("pair-enter"));
      fireEvent.change(screen.getByTestId("pair-paste"), { target: { value: GOOD_CODE() } });
      fireEvent.click(screen.getByTestId("pair-accept"));
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("pair-fingerprint")));
      unmount();
    }
  });
  it("Cut → its confirm; Keep → Cut again; confirming moves to the next row's Cut, then the one before, then Make a code", async () => {
    render(<PairingSection api={pairingApi([peer({ id: "peer_a" }), peer({ id: "peer_b", name: "Laptop" })])} onSignedOut={vi.fn()} pollMs={0} />);
    await screen.findAllByTestId("pair-row");
    fireEvent.click(inRow("peer_a", "pair-cut")!);
    await waitFor(() => expect(focused()).toBe(inRow("peer_a", "pair-cut-confirm")));
    fireEvent.click(inRow("peer_a", "pair-cut-keep")!);
    await waitFor(() => expect(focused()).toBe(inRow("peer_a", "pair-cut")));
    fireEvent.click(inRow("peer_a", "pair-cut")!);
    fireEvent.click(await waitFor(() => inRow("peer_a", "pair-cut-confirm")!));
    await waitFor(() => expect(focused()).toBe(inRow("peer_b", "pair-cut")));
    fireEvent.click(inRow("peer_b", "pair-cut")!);
    fireEvent.click(await waitFor(() => inRow("peer_b", "pair-cut-confirm")!));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("pair-create")));
  });
});

describe("#287 shared name", () => {
  it("Clear keeps focus on the name box instead of the page, and the too-long message describes the box", async () => {
    const api = { sharedName: vi.fn(async () => "Studio"), setSharedName: vi.fn(async (n: string) => n) } as unknown as Api;
    render(<SharedNameSection api={api} onSignedOut={vi.fn()} />);
    const box = await screen.findByTestId("shared-name-input");
    await waitFor(() => expect((box as HTMLInputElement).value).toBe("Studio"));
    fireEvent.click(screen.getByTestId("shared-name-clear"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("shared-name-input")));
    fireEvent.change(screen.getByTestId("shared-name-input"), { target: { value: "x".repeat(61) } });
    expect(screen.getByTestId("shared-name-input")).toHaveAccessibleDescription(expect.stringContaining(screen.getByTestId("shared-name-long").textContent!));
  });
});

describe("#287 error text is linked to its field", () => {
  it("a share's bad budget and the paired-Orcies budget are each field's description", async () => {
    const ada = { agentId: "agent_ada", name: "Ada", role: "Designer", shared: false, budgetPct: 25 };
    const api = await apiWith((u) => u === "/api/peers/peer_1/shared-agents" ? json({ agents: [ada] }) : u === "/api/agents/agent_ada/peer-budget" ? json({ totalPct: 50 }) : json({}, 404));
    render(<PeerSharesPanel api={api} peer={{ id: "peer_1", name: "Studio" }} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    const share = (await screen.findAllByTestId("share-budget"))[0]!;
    expect(share).not.toHaveAttribute("aria-describedby");
    fireEvent.change(share, { target: { value: "0" } });
    expect(share).toHaveAccessibleDescription("Enter a whole number from 1 to 100.");
    cleanup();
    render(<PeerBudgetField api={api} agentId="agent_ada" />);
    const total = await screen.findByTestId("peer-budget-input");
    fireEvent.change(total, { target: { value: "100" } });
    expect(total).toHaveAccessibleDescription(expect.stringContaining("Enter a whole number from 1 to 99."));
  });
  it("an invite that fails marks the name invalid and names the error as its description", async () => {
    const api = {
      publicAddress: false,
      peerInvites: vi.fn(async (): Promise<InviteView[]> => []),
      peers: vi.fn(async () => ({ peers: [], codes: [] })),
      sendInvite: vi.fn(async () => { throw new Error("boom"); }),
      cancelInvite: vi.fn(async () => undefined),
    } as unknown as Api;
    render(<InviteSection api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    const name = await screen.findByTestId("invite-name");
    expect(name).toHaveAttribute("aria-invalid", "false");
    fireEvent.change(name, { target: { value: "ann" } });
    fireEvent.click(screen.getByTestId("invite-send"));
    await waitFor(() => expect(name).toHaveAttribute("aria-invalid", "true"));
    expect(name).toHaveAccessibleDescription(document.getElementById("invite-form-error")!.textContent!);
  });
});
