// #305 [automapal-orcie-fe-2]: Settings → Pairing, invites by name and invite links by keyboard, in English and 简体中文: Escape
// on every confirm and panel, busy buttons that keep focus (aria-disabled, not disabled) and don't act twice, a refused code or
// name puts focus back in its field, and the loading line is a status.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodePairingCode } from "@orcie/contract";
import { ApiError, type Api, type InviteLinkRow, type InviteView } from "../../src/api";
import type { PeerView } from "../../src/contract";
import { FingerprintPanel, PairingSection, PastePanel } from "../../src/Pairing";
import { InviteSection } from "../../src/PeerInvites";
import { InviteLinks } from "../../src/InviteLinks";
import { setLocale } from "../../src/i18n";
import { onEscape } from "../../src/busy";
import { onEscape as providersOnEscape } from "../../src/Providers";

afterEach(() => { cleanup(); act(() => setLocale("en")); localStorage.clear(); });

const noop = () => undefined;
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const esc = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
function gate() { let open: () => void = noop; const p = new Promise<void>((r) => { open = r; }); return { p, open }; }

const peer = (o: Partial<PeerView> = {}): PeerView => ({
  id: "peer_1", instanceId: "0".repeat(32), name: "Studio Mac", fingerprint: "a1b2 c3d4 e5f6 0718 293a 4b5c", state: "active", confirmedByMe: true,
  confirmedByPeer: true, connected: true, via: "direct", address: "100.64.0.7:7792", createdAt: "2026-12-04T10:00:00Z", ...o,
});
const B32 = "A".repeat(43);
const GOOD_CODE = () => encodePairingCode({ v: 1, c: "code_12345", i: "f".repeat(32), n: "Studio", k: B32, a: "100.64.0.7:7792", s: B32, e: new Date(Date.now() + 600_000).toISOString() });
const future = new Date(Date.now() + 6 * 86_400_000).toISOString();
const ROW: InviteLinkRow = { id: "l1", uses: 1, used: 0, expiresAt: future, letInWithoutAsking: false, role: "member", rooms: [], state: "active" };

describe.each(["en", "zh-CN"] as const)("#305 Pairing + invites by keyboard (%s)", (locale) => {
  const go = () => act(() => setLocale(locale));

  it("Make a code: a busy Make keeps focus and asks once; a busy Cancel keeps focus and cancels once", async () => {
    go();
    const g = gate(); const c = gate();
    const api = {
      peersAvailable: vi.fn(async () => true),
      peers: vi.fn(async () => ({ peers: [], codes: [] })),
      createPairingCode: vi.fn(async () => { await g.p; return { id: "code_1", code: "orcie-pair:1:x", expiresAt: new Date(Date.now() + 600_000).toISOString() }; }),
      pairingCodeState: vi.fn(async () => ({ state: "waiting", expiresAt: new Date(Date.now() + 600_000).toISOString() })),
      cancelPairingCode: vi.fn(async () => { await c.p; }),
    };
    render(<PairingSection api={api as unknown as Api} onSignedOut={noop} pollMs={0} />);
    const make = await screen.findByTestId("pair-create");
    press(make);
    expect(make).toHaveAttribute("aria-disabled", "true");
    expect(make).not.toHaveAttribute("disabled");
    expect(focused()).toBe("pair-create");
    fireEvent.click(make);
    await act(async () => { g.open(); await g.p; });
    await waitFor(() => expect(focused()).toBe("pair-code-copy"));
    expect(api.createPairingCode).toHaveBeenCalledTimes(1);
    const cancel = screen.getByTestId("pair-code-cancel");
    press(cancel);
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    expect(focused()).toBe("pair-code-cancel");
    fireEvent.click(cancel);
    await act(async () => { c.open(); await c.p; });
    await waitFor(() => expect(focused()).toBe("pair-create"));
    expect(api.cancelPairingCode).toHaveBeenCalledTimes(1);
  });

  it("Enter a code: a bad code or a refused one puts focus back in the box; busy Accept sends once and Escape waits; Escape closes", async () => {
    go();
    const g = gate();
    const acceptPairingCode = vi.fn(async () => { await g.p; throw new ApiError(409, "code_used"); });
    const onClose = vi.fn();
    render(<PastePanel api={{ acceptPairingCode } as unknown as Api} onAccepted={noop} onClose={onClose} onFail={noop} />);
    const box = screen.getByTestId("pair-paste");
    fireEvent.change(box, { target: { value: "not a code" } });
    press(screen.getByTestId("pair-accept"));
    expect(screen.getByTestId("pair-error")).toBeInTheDocument();
    expect(focused()).toBe("pair-paste");
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(box.getAttribute("aria-describedby")).toBe("pair-paste-error");
    fireEvent.change(box, { target: { value: GOOD_CODE() } });
    const accept = screen.getByTestId("pair-accept");
    press(accept);
    expect(accept).toHaveAttribute("aria-disabled", "true");
    expect(accept).not.toHaveAttribute("disabled");
    expect(focused()).toBe("pair-accept");
    fireEvent.click(accept);
    esc();
    fireEvent.click(screen.getByTestId("pair-paste-cancel"));
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { g.open(); await g.p.catch(noop); });
    await screen.findByTestId("pair-error");
    await waitFor(() => expect(focused()).toBe("pair-paste"));
    expect(acceptPairingCode).toHaveBeenCalledTimes(1);
    esc();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the fingerprint's buttons stay focusable while busy and send once", async () => {
    go();
    const g = gate();
    const confirmPeer = vi.fn(async () => { await g.p; return peer(); });
    const onDone = vi.fn();
    render(<FingerprintPanel api={{ confirmPeer, rejectPeer: vi.fn() } as unknown as Api} peer={peer({ confirmedByMe: false })} onDone={onDone} onFail={noop} />);
    const match = screen.getByTestId("pair-match");
    press(match);
    expect(match).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("pair-mismatch")).toHaveAttribute("aria-disabled", "true");
    expect(focused()).toBe("pair-match");
    fireEvent.click(match);
    fireEvent.click(screen.getByTestId("pair-mismatch"));
    await act(async () => { g.open(); await g.p; });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(confirmPeer).toHaveBeenCalledTimes(1);
  });

  it("Cut: an alertdialog that reads its question; Escape is Keep and goes back to Cut; a busy Cut keeps focus and cuts once", async () => {
    go();
    const g = gate();
    const state = { peers: [peer(), peer({ id: "peer_2", name: "Laptop" })] };
    const cutPeer = vi.fn(async (id: string) => { await g.p; state.peers = state.peers.filter((p) => p.id !== id); });
    const api = { peersAvailable: vi.fn(async () => true), peers: vi.fn(async () => ({ peers: state.peers, codes: [] })), cutPeer };
    render(<PairingSection api={api as unknown as Api} onSignedOut={noop} pollMs={0} />);
    const cut = (await screen.findAllByTestId("pair-cut"))[0]!;
    press(cut);
    const ask = screen.getByTestId("pair-cut-ask");
    expect(ask).toHaveAttribute("role", "alertdialog");
    expect(ask.getAttribute("aria-describedby")).toBe("pair-cut-text-peer_1");
    expect(document.getElementById(ask.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Studio Mac"); // axe: aria-dialog-name
    expect(document.getElementById("pair-cut-text-peer_1")?.textContent).toContain("Studio Mac");
    act(() => screen.getByTestId("pair-cut-keep").focus());
    esc();
    expect(screen.queryByTestId("pair-cut-ask")).toBeNull();
    await waitFor(() => expect(focused()).toBe("pair-cut"));
    expect(document.activeElement?.closest('[data-testid="pair-row"]')?.getAttribute("data-id")).toBe("peer_1");
    press(screen.getAllByTestId("pair-cut")[0]!);
    const confirm = screen.getByTestId("pair-cut-confirm");
    press(confirm);
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(confirm).not.toHaveAttribute("disabled");
    expect(focused()).toBe("pair-cut-confirm");
    fireEvent.click(confirm);
    esc(); // busy: the ask stays
    expect(screen.getByTestId("pair-cut-ask")).toBeInTheDocument();
    await act(async () => { g.open(); await g.p; });
    await waitFor(() => expect(screen.queryByText("Studio Mac")).toBeNull());
    expect(cutPeer).toHaveBeenCalledTimes(1);
  });

  it("Invite by name: a bad name or a refused one puts focus back in the field; busy Invite keeps focus and sends once", async () => {
    go();
    const g = gate();
    const rows: InviteView[] = [];
    const sendInvite = vi.fn(async () => { await g.p; throw new ApiError(404, "name_unknown"); });
    const api = { publicAddress: false, peerInvites: vi.fn(async () => rows), sendInvite, cancelInvite: vi.fn() };
    render(<InviteSection api={api as unknown as Api} publicAddress={false} onSignedOut={noop} pollMs={0} />);
    const field = await screen.findByTestId("invite-name");
    fireEvent.change(field, { target: { value: "-bad-" } });
    press(screen.getByTestId("invite-send"));
    expect(screen.getByTestId("invite-form-error")).toBeInTheDocument();
    expect(focused()).toBe("invite-name");
    fireEvent.change(field, { target: { value: "ann" } });
    const send = screen.getByTestId("invite-send");
    press(send);
    expect(send).toHaveAttribute("aria-disabled", "true");
    expect(send).not.toHaveAttribute("disabled");
    expect(focused()).toBe("invite-send");
    fireEvent.click(send);
    await act(async () => { g.open(); await g.p; });
    await screen.findByTestId("invite-form-error");
    await waitFor(() => expect(focused()).toBe("invite-name"));
    expect(sendInvite).toHaveBeenCalledTimes(1);
  });

  it("an incoming invite: the code is read digit by digit; busy Accept keeps focus and sends once; a sent invite's Cancel too", async () => {
    go();
    const g = gate();
    const rows: InviteView[] = [{ id: "inv_1", direction: "in", name: "ann", state: "code", code: "123 456" }, { id: "inv_2", direction: "out", name: "bob", state: "waiting" }];
    const acceptInvite = vi.fn(async () => { await g.p; });
    const cancelInvite = vi.fn(async () => { await g.p; });
    const api = { publicAddress: false, peerInvites: vi.fn(async () => rows), acceptInvite, declineInvite: vi.fn(), cancelInvite };
    render(<InviteSection api={api as unknown as Api} publicAddress={false} onSignedOut={noop} pollMs={0} />);
    const code = await screen.findByTestId("invite-in-code");
    expect(code).toHaveAttribute("role", "img");
    expect(code.getAttribute("aria-label")).toContain("1 2 3");
    const accept = screen.getByTestId("invite-accept");
    press(accept);
    expect(accept).toHaveAttribute("aria-disabled", "true");
    expect(focused()).toBe("invite-accept");
    fireEvent.click(accept);
    fireEvent.click(screen.getByTestId("invite-decline"));
    const cancel = screen.getByTestId("invite-cancel");
    press(cancel);
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    expect(focused()).toBe("invite-cancel");
    fireEvent.click(cancel);
    await act(async () => { g.open(); await g.p; });
    expect(acceptInvite).toHaveBeenCalledTimes(1);
    expect(api.declineInvite).not.toHaveBeenCalled();
    expect(cancelInvite).toHaveBeenCalledTimes(1);
  });

  it("invite links: loading is a status; busy Create keeps focus and makes one; Revoke's confirm: Escape back, busy once", async () => {
    go();
    const g = gate(); const list = gate();
    let rows: InviteLinkRow[] = [ROW];
    const api = {
      inviteLinks: vi.fn(async () => { await list.p; return rows; }),
      createInviteLink: vi.fn(async () => { await g.p; return { ...ROW, id: "l2", url: "https://orcie.example/join/AbCdEfGhIjKlMnOpQrStUv" }; }),
      revokeInviteLink: vi.fn(async () => { rows = []; }),
    };
    render(<InviteLinks api={api as unknown as Api} rooms={[]} onSignedOut={noop} />);
    expect(screen.getByTestId("link-loading")).toHaveAttribute("role", "status");
    await act(async () => { list.open(); await list.p; });
    await screen.findByTestId("link-row");
    press(screen.getByTestId("link-new"));
    const create = await screen.findByTestId("link-create");
    press(create);
    expect(create).toHaveAttribute("aria-disabled", "true");
    expect(create).not.toHaveAttribute("disabled");
    expect(focused()).toBe("link-create");
    fireEvent.click(create);
    fireEvent.click(screen.getByTestId("link-cancel")); // busy: the form stays
    expect(screen.getByTestId("link-form")).toBeInTheDocument();
    await act(async () => { g.open(); await g.p; });
    await waitFor(() => expect(focused()).toBe("link-url"));
    expect(api.createInviteLink).toHaveBeenCalledTimes(1);
    press(screen.getByTestId("link-done"));
    const revoke = screen.getAllByTestId("link-revoke")[0]!;
    press(revoke);
    await waitFor(() => expect(focused()).toBe("link-revoke-cancel"));
    esc();
    await waitFor(() => expect(focused()).toBe("link-revoke"));
    press(screen.getAllByTestId("link-revoke")[0]!);
    press(screen.getByTestId("link-revoke-confirm"));
    await waitFor(() => expect(focused()).toBe("link-new"));
    expect(api.revokeInviteLink).toHaveBeenCalledTimes(1);
  });
});

// [automapal-orcie-be-2] Lead #321: busy.ts's onEscape (Pairing's) skips an Escape already handled inside, as Providers' did.
describe("onEscape", () => {
  const key = (k: string, prevented = false) => {
    const e = { key: k, defaultPrevented: prevented, preventDefault: vi.fn() };
    return e as unknown as Parameters<ReturnType<typeof onEscape>>[0] & { preventDefault: ReturnType<typeof vi.fn> };
  };
  it("Escape closes once and is marked handled; an Escape already default-prevented, or another key, does nothing", () => {
    const close = vi.fn();
    const e = key("Escape");
    onEscape(close)(e);
    expect(close).toHaveBeenCalledTimes(1);
    expect(e.preventDefault).toHaveBeenCalledTimes(1);
    const handled = key("Escape", true);
    onEscape(close)(handled);
    onEscape(close)(key("Enter"));
    expect(close).toHaveBeenCalledTimes(1);
    expect(handled.preventDefault).not.toHaveBeenCalled();
  });
  it("Providers' onEscape is the same helper", () => { expect(providersOnEscape).toBe(onEscape); });
  it("Pairing's Cut confirm stays open when an Escape inside it was already handled", async () => {
    const api = { peersAvailable: vi.fn(async () => true), peers: vi.fn(async () => ({ peers: [peer()], codes: [] })), cutPeer: vi.fn() };
    render(<PairingSection api={api as unknown as Api} onSignedOut={noop} pollMs={0} />);
    press((await screen.findAllByTestId("pair-cut"))[0]!);
    const ask = screen.getByTestId("pair-cut-ask");
    const inner = ask.querySelector("button")!;
    inner.addEventListener("keydown", (e) => e.preventDefault());
    fireEvent.keyDown(inner, { key: "Escape" });
    expect(screen.queryByTestId("pair-cut-ask")).not.toBeNull();
    fireEvent.keyDown(ask, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("pair-cut-ask")).toBeNull());
  });
});
