// Lead #388 [automapal-orcie-fe-3]: a11y pass on PeerShares (Settings → Peers → Share, and the profile's paired-Orcies budget) and
// RoomSharing (a room's Share dialog), in en and zh-CN. Every control and list has a name (a row's controls name its agent); busy
// buttons are aria-disabled, not disabled, keep focus and act once; Escape does nothing while a change runs; a refusal describes
// the control pressed; what a change did is read from a live region that stays in the page. Test ids: fe3-388-* (spec 08).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { PeerBudgetField, PeerSharesPanel } from "../../src/PeerShares";
import { RoomSharing } from "../../src/RoomSharing";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); });
const focused = () => document.activeElement as HTMLElement | null;
const LOCALES = ["en", "zh-CN"] as const;
/** A promise the test settles by hand, to hold a request while the busy state is checked. */
function held<T>() {
  let ok!: (v: T) => void, bad!: (e: unknown) => void;
  const p = new Promise<T>((a, b) => { ok = a; bad = b; });
  return { p, ok, bad };
}
/** Busy: aria-disabled, still focusable and not `disabled`. */
const expectBusy = (el: HTMLElement) => { expect(el).toHaveAttribute("aria-disabled", "true"); expect((el as HTMLButtonElement).disabled).toBe(false); };
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);

const ada = { agentId: "agent_ada", name: "Ada", role: "Designer", shared: true, budgetPct: 25 };
const bo = { agentId: "agent_bo", name: "Bo", shared: false, budgetPct: 25 };
const row = (id: string) => document.querySelector(`[data-testid="share-row"][data-id="${id}"]`) as HTMLElement;

function sharesApi(over: Partial<Record<"shareAgent" | "unshareAgent", (...a: unknown[]) => Promise<unknown>>> = {}) {
  return {
    ownSharedAgents: vi.fn(async () => ({ agents: [ada, bo] })),
    shareAgent: vi.fn(async (_p: string, _a: string, pct: number) => ({ ...ada, budgetPct: pct })),
    unshareAgent: vi.fn(async () => undefined),
    ...over,
  } as unknown as Api & { shareAgent: ReturnType<typeof vi.fn>; unshareAgent: ReturnType<typeof vi.fn> };
}

describe("#388 PeerSharesPanel", () => {
  for (const loc of LOCALES) {
    it(`fe3-388-share-names: the list and each row's controls name the agent (${loc})`, async () => {
      act(() => setLocale(loc));
      render(<PeerSharesPanel api={sharesApi()} peer={{ id: "peer_1", name: "Studio" }} onClose={vi.fn()} onSignedOut={vi.fn()} />);
      const list = await screen.findByTestId("share-list");
      expect(list).toHaveAccessibleName(t("peerShare.list"));
      for (const a of [ada, bo]) {
        const r = row(a.agentId);
        expect(within(r).getByTestId("share-toggle")).toHaveAccessibleName(expect.stringContaining(a.name));
        expect(within(r).getByTestId("share-toggle")).toHaveAccessibleName(expect.stringContaining(t("peerShare.share", { peer: "Studio" })));
        expect(within(r).getByTestId("share-budget")).toHaveAccessibleName(expect.stringContaining(a.name));
      }
      fireEvent.change(within(row("agent_ada")).getByTestId("share-budget"), { target: { value: "30" } });
      const save = within(row("agent_ada")).getByTestId("share-budget-save");
      expect(save).toHaveAccessibleName(expect.stringContaining("Ada"));
      expect(save).toHaveAccessibleName(expect.stringContaining(t("peerShare.save")));
    });

    it(`fe3-388-share-busy: a held budget Save is aria-disabled, keeps focus, acts once; Escape waits; refused, the box is described (${loc})`, async () => {
      act(() => setLocale(loc));
      const h = held<unknown>();
      const api = sharesApi({ shareAgent: vi.fn(() => h.p) });
      const onClose = vi.fn();
      render(<PeerSharesPanel api={api} peer={{ id: "peer_1", name: "Studio" }} onClose={onClose} onSignedOut={vi.fn()} />);
      await screen.findByTestId("share-list");
      const box = within(row("agent_ada")).getByTestId("share-budget") as HTMLInputElement;
      fireEvent.change(box, { target: { value: "30" } });
      const save = within(row("agent_ada")).getByTestId("share-budget-save");
      act(() => save.focus());
      fireEvent.click(save);
      await waitFor(() => expectBusy(save));
      expect(box.disabled).toBe(false);
      expect(box.readOnly).toBe(true);
      expect(save).toHaveFocus();
      fireEvent.click(save);
      expect(api.shareAgent).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(save, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => { h.bad(new ApiError(500, "boom")); await h.p.catch(() => undefined); });
      const err = await screen.findByTestId("share-error");
      // Refused, Save is still shown (the draft is unsaved), so focus stays on it; both it and the box are described by why.
      expect(save).toHaveFocus();
      expect(describedBy(box)).toContain(err.id);
      expect(box).toHaveAccessibleDescription(expect.stringContaining(err.textContent!));
      expect(save).toHaveAccessibleDescription(err.textContent!);
      expect(save).toHaveAttribute("aria-disabled", "false");
    });

    it(`fe3-388-share-status: share and unshare are read from a live region in the page; Escape closes when idle (${loc})`, async () => {
      act(() => setLocale(loc));
      const api = sharesApi({ shareAgent: vi.fn(async () => ({ ...bo, shared: true })) });
      const onClose = vi.fn();
      render(<PeerSharesPanel api={api} peer={{ id: "peer_1", name: "Studio" }} onClose={onClose} onSignedOut={vi.fn()} />);
      await screen.findByTestId("share-list");
      const status = within(screen.getByTestId("share-panel")).getByRole("status");
      expect(status).toBeEmptyDOMElement();
      fireEvent.click(within(row("agent_bo")).getByTestId("share-toggle"));
      await waitFor(() => expect(status).toHaveTextContent(t("peerShare.shared", { name: "Bo", peer: "Studio" })));
      await waitFor(() => expect(focused()).toBe(within(row("agent_bo")).getByTestId("share-toggle")));
      fireEvent.click(within(row("agent_ada")).getByTestId("share-toggle"));
      await waitFor(() => expect(status).toHaveTextContent(t("peerShare.unshared", { name: "Ada", peer: "Studio" })));
      fireEvent.keyDown(within(row("agent_ada")).getByTestId("share-toggle"), { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  }
});

describe("#388 PeerBudgetField", () => {
  for (const loc of LOCALES) {
    it(`fe3-388-budget-busy: Save is aria-disabled while saving and acts once; a refusal describes the box; "Saved." region stays (${loc})`, async () => {
      act(() => setLocale(loc));
      let h = held<unknown>();
      const api = { peerBudget: vi.fn(async () => ({ totalPct: 50 })), setPeerBudget: vi.fn(() => h.p) } as unknown as Api & { setPeerBudget: ReturnType<typeof vi.fn> };
      render(<PeerBudgetField api={api} agentId="agent_ada" />);
      const box = await screen.findByTestId("peer-budget-input") as HTMLInputElement;
      const status = within(screen.getByTestId("peer-budget")).getByRole("status");
      expect(status).toBeEmptyDOMElement();
      fireEvent.change(box, { target: { value: "40" } });
      const save = screen.getByTestId("peer-budget-save");
      act(() => save.focus());
      fireEvent.click(save);
      await waitFor(() => expectBusy(save));
      expect(box.disabled).toBe(false);
      expect(save).toHaveFocus();
      fireEvent.click(save);
      fireEvent.keyDown(box, { key: "Enter" });
      expect(api.setPeerBudget).toHaveBeenCalledTimes(1);
      await act(async () => { h.bad(new ApiError(500, "boom")); await h.p.catch(() => undefined); });
      const err = await screen.findByTestId("peer-budget-error");
      expect(box).toHaveAccessibleDescription(expect.stringContaining(err.textContent!));
      h = held<unknown>();
      fireEvent.click(save);
      await act(async () => { h.ok({ totalPct: 40 }); await h.p; });
      await waitFor(() => expect(status).toHaveTextContent(t("peerBudget.saved")));
    });
  }
});

const paired = [{ id: "p2", name: "Beta", connected: true }];
const sharing = (over: Partial<Parameters<typeof RoomSharing>[0]> = {}) => render(
  <RoomSharing loadPaired={async () => paired} sharedWith={[{ peerId: "p1", org: "Acme" }]}
    remoteMembers={[{ peerId: "p1", agentId: "a1", name: "Rex", org: "Acme" }]} invitesPending={[{ identifier: "gamma.orcie", name: "Gamma", since: "2026-12-20T10:00:00Z" }]}
    onShare={vi.fn(async () => undefined)} onUnshare={vi.fn(async () => undefined)} onRemoveAgent={vi.fn(async () => undefined)} {...over} />);
const open = async () => { fireEvent.click(screen.getByTestId("room-share")); await screen.findByTestId("share-with"); };

describe("#388 RoomSharing", () => {
  for (const loc of LOCALES) {
    it(`fe3-388-room-names: the agent and pairing lists and each org's Remove are named (${loc})`, async () => {
      act(() => setLocale(loc));
      sharing();
      await open();
      const menu = screen.getByTestId("room-share-menu");
      expect(within(menu).getByRole("list", { name: t("room.share.agentsList", { org: "Acme" }) })).toBeInTheDocument();
      expect(within(menu).getByRole("list", { name: t("room.share.pendingList") })).toBeInTheDocument();
      const stop = screen.getByTestId("share-remove-org");
      expect(stop).toHaveAccessibleName(expect.stringContaining("Acme"));
      expect(stop).toHaveAccessibleName(expect.stringContaining(t("room.share.stop")));
    });

    it(`fe3-388-room-busy: a held share is aria-disabled, keeps focus, acts once, Escape keeps the dialog; refused, it is described (${loc})`, async () => {
      act(() => setLocale(loc));
      const h = held<void>();
      const onShare = vi.fn(() => h.p);
      sharing({ onShare });
      await open();
      const w = screen.getByTestId("share-with");
      act(() => w.focus());
      fireEvent.click(w);
      await waitFor(() => expectBusy(w));
      expectBusy(screen.getByTestId("share-remove-org"));
      expectBusy(screen.getByTestId("share-remove-agent"));
      expect(w).toHaveFocus();
      fireEvent.click(w);
      fireEvent.click(screen.getByTestId("share-remove-org"));
      expect(onShare).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("share-remove-ask")).toBeNull();
      fireEvent.keyDown(w, { key: "Escape" });
      expect(screen.getByTestId("room-share-menu")).toBeInTheDocument();
      await act(async () => { h.bad(new ApiError(409, "peer_unreachable")); await h.p.catch(() => undefined); });
      const err = await screen.findByTestId("room-share-error");
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-with")));
      expect(screen.getByTestId("share-with")).toHaveAccessibleDescription(err.textContent!);
    });

    it(`fe3-388-room-remove: a held Remove keeps the question, Escape waits; done, the removal is read and focus is on Share (${loc})`, async () => {
      act(() => setLocale(loc));
      const h = held<void>();
      const onUnshare = vi.fn(() => h.p);
      sharing({ onUnshare });
      await open();
      const status = screen.getByTestId("share-status");
      expect(status).toHaveAttribute("role", "status");
      expect(status).toBeEmptyDOMElement();
      fireEvent.click(screen.getByTestId("share-remove-org"));
      const confirm = screen.getByTestId("share-remove-confirm");
      act(() => confirm.focus());
      fireEvent.click(confirm);
      await waitFor(() => expectBusy(confirm));
      expectBusy(screen.getByTestId("share-remove-cancel"));
      fireEvent.click(screen.getByTestId("share-remove-cancel"));
      fireEvent.keyDown(confirm, { key: "Escape" });
      expect(screen.getByTestId("share-remove-ask")).toBeInTheDocument();
      expect(confirm).toHaveFocus();
      await act(async () => { h.ok(); await h.p; });
      await waitFor(() => expect(status).toHaveTextContent(t("room.share.removedOrg", { org: "Acme" })));
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("room-share")));
    });

    it(`fe3-388-room-agent: removing an agent is read, and a refused removal describes its Remove (${loc})`, async () => {
      act(() => setLocale(loc));
      let fail = true;
      sharing({ onRemoveAgent: vi.fn(async () => { if (fail) throw new ApiError(500, "boom"); }) });
      await open();
      fireEvent.click(screen.getByTestId("share-remove-agent"));
      const err = await screen.findByTestId("room-share-error");
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-remove-agent")));
      expect(screen.getByTestId("share-remove-agent")).toHaveAccessibleDescription(err.textContent!);
      fail = false;
      fireEvent.click(screen.getByTestId("share-remove-agent"));
      await waitFor(() => expect(screen.getByTestId("share-status")).toHaveTextContent(t("room.share.removedAgent", { name: "Rex", org: "Acme" })));
    });
  }
});
