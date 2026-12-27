import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, normalizePeer } from "../../src/api";
import { encodePairingCode, type PairingCodeBody } from "@orcie/contract";
import { CodePanel, FingerprintPanel, PairingSection, PastePanel, SPOILED_TEXT, pairingErrorText, pasteProblem } from "../../src/Pairing";
import type { PeerView } from "../../src/contract";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const FP = "a1b2 c3d4 e5f6 0718 293a 4b5c";
const peer = (o: Partial<PeerView> = {}): PeerView => ({
  id: "peer_1", instanceId: "0".repeat(32), name: "Studio Mac", fingerprint: FP, state: "pending_confirm", confirmedByMe: false,
  confirmedByPeer: false, connected: false, via: "direct", address: "100.64.0.7:7792", createdAt: "2026-12-04T10:00:00Z", ...o,
});
const B32 = "A".repeat(43);
const body = (o: Partial<PairingCodeBody> = {}): PairingCodeBody => ({ v: 1, c: "code_12345", i: "f".repeat(32), n: "Studio", k: B32, a: "100.64.0.7:7792", s: B32, e: new Date(Date.now() + 600_000).toISOString(), ...o });

async function apiWith(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: [string, RequestInit | undefined][] = [];
  const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => { calls.push([String(u), i]); return String(u) === "/api/session" ? json({ csrfToken: "t" }) : handler(String(u), i); });
  const api = new Api({ fetch: f as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}

describe("pairing api (C2)", () => {
  it("normalises peers strictly and drops cut, malformed and unknown fields", async () => {
    const { api } = await apiWith(() => json({
      peers: [
        { ...peer({ state: "active", connected: true }), extra: "x", name: "Ev\u202eil\u0007 name" },
        peer({ id: "peer_2", state: "cut" }),
        { ...peer({ id: "peer_3" }), fingerprint: "<b>" },
        { ...peer({ id: "../x" }) },
      ],
      codes: [{ id: "c_1", label: "kitchen", expiresAt: "2026-12-04T10:10:00Z", code: "orcie-pair:1:secret" }, { id: "c_2" }],
    }));
    const v = await api.peers();
    expect(v.peers.map((p) => p.id)).toEqual(["peer_1"]);
    expect(v.peers[0]!.name).toBe("Evil name");
    expect(v.peers[0]).not.toHaveProperty("extra");
    expect(v.codes).toEqual([{ id: "c_1", label: "kitchen", expiresAt: "2026-12-04T10:10:00Z" }]);
    expect(normalizePeer({ ...peer(), state: "gone" })).toBeUndefined();
    expect(normalizePeer({ ...peer(), via: "carrier-pigeon" })!.via).toBe("direct");
  });
  it("creates, reads, cancels codes and sends confirm, reject and cut on the right routes", async () => {
    const { api, calls } = await apiWith((u, i) => {
      if (u === "/api/peers/codes" && i?.method === "POST") return json({ id: "c_1", code: "orcie-pair:1:x", expiresAt: "2026-12-04T10:10:00Z" }, 201);
      if (u === "/api/peers/codes/c_1" && i?.method === "GET") return json({ state: "accepted", expiresAt: "2026-12-04T10:10:00Z", peerId: "peer_1" });
      if (i?.method === "DELETE") return new Response(null, { status: 204 });
      return json({ peer: peer() });
    });
    expect((await api.createPairingCode(" kitchen ")).id).toBe("c_1");
    expect(JSON.parse(String(calls.at(-1)![1]!.body))).toEqual({ label: "kitchen" });
    expect(await api.pairingCodeState("c_1")).toEqual({ state: "accepted", expiresAt: "2026-12-04T10:10:00Z", peerId: "peer_1" });
    await api.cancelPairingCode("c_1");
    expect(calls.at(-1)![0]).toBe("/api/peers/codes/c_1");
    await api.confirmPeer("peer_1", FP);
    expect(calls.at(-1)![0]).toBe("/api/peers/peer_1/confirm");
    expect(JSON.parse(String(calls.at(-1)![1]!.body))).toEqual({ fingerprint: FP });
    await api.rejectPeer("peer_1");
    expect(calls.at(-1)![0]).toBe("/api/peers/peer_1/reject");
    await api.cutPeer("peer_1");
    expect(calls.at(-1)![1]!.method).toBe("DELETE");
    await expect(api.cutPeer("../x")).rejects.toThrow("invalid id");
    await expect(api.confirmPeer("peer_1", "nope")).rejects.toThrow();
  });
  it("refuses a code state it doesn't know", async () => {
    const { api } = await apiWith(() => json({ state: "exploded", expiresAt: "2026-12-04T10:10:00Z" }));
    await expect(api.pairingCodeState("c_1")).rejects.toThrow("bad response");
  });
});

describe("pairing texts", () => {
  it("writes its own text for every refusal", () => {
    for (const code of ["bad_code", "code_expired", "code_spoiled", "already_paired", "peer_refused", "peer_closed", "peer_unreachable", "too_many", "fingerprint_mismatch", "no_listener"]) {
      const t = pairingErrorText(new ApiError(400, code));
      expect(t).not.toBe("That didn't work. Try again.");
      expect(t).not.toContain(code);
    }
    expect(pairingErrorText(new ApiError(403, "2fa_required"))).not.toContain("two-step sign-in"); // D94
  });
  it("checks a pasted code before anything is sent", () => {
    expect(pasteProblem("")).toContain("Paste");
    expect(pasteProblem("hello")).toContain("isn't a pairing code");
    expect(pasteProblem(encodePairingCode(body({ a: "8.8.8.8:7792" })))).toContain("isn't a pairing code");
    expect(pasteProblem(encodePairingCode(body({ e: new Date(Date.now() - 1000).toISOString() })))).toContain("expired");
    expect(pasteProblem(encodePairingCode(body()))).toBeUndefined();
  });
});

describe("code panel", () => {
  const made = { id: "c_1", code: "orcie-pair:1:SECRET", expiresAt: new Date(Date.now() + 600_000).toISOString() };
  const panel = (state: string, extra: Record<string, unknown> = {}) => {
    const api = { pairingCodeState: vi.fn(async () => ({ state, expiresAt: made.expiresAt, ...extra })), cancelPairingCode: vi.fn(async () => undefined) } as unknown as Api;
    const cb = { onAccepted: vi.fn(), onClose: vi.fn(), onFail: vi.fn() };
    render(<CodePanel api={api} made={made} pollMs={10} {...cb} />);
    return { api, ...cb };
  };
  it("shows the code with a QR and a countdown while waiting", () => {
    panel("waiting");
    expect(screen.getByTestId("pair-code")).toHaveTextContent("orcie-pair:1:SECRET");
    expect(screen.getByTestId("qr-code")).toBeInTheDocument();
    expect(screen.getByTestId("pair-countdown")).toHaveTextContent(/Expires in (10:00|9:5\d)/);
  });
  it("moves on to the fingerprint check when the code is accepted", async () => {
    const { onAccepted } = panel("accepted", { peerId: "peer_1" });
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith("peer_1"));
  });
  it("says a spoiled code was used up by a failed attempt, and hides the code", async () => {
    panel("spoiled");
    expect(await screen.findByTestId("pair-code-state")).toHaveTextContent(SPOILED_TEXT);
    expect(screen.queryByTestId("pair-code")).toBeNull();
  });
  it("says an expired code has expired", async () => {
    panel("expired");
    expect(await screen.findByTestId("pair-code-state")).toHaveTextContent("Expired. Make a new code.");
  });
  it("closes when the code was cancelled elsewhere, and Cancel deletes it", async () => {
    const a = panel("cancelled");
    await waitFor(() => expect(a.onClose).toHaveBeenCalled());
  });
  it("Cancel deletes the code and closes", async () => {
    const a = panel("waiting");
    fireEvent.click(screen.getByTestId("pair-code-cancel"));
    await waitFor(() => expect(a.api.cancelPairingCode).toHaveBeenCalledWith("c_1"));
    await waitFor(() => expect(a.onClose).toHaveBeenCalled());
  });
  it("#399 [automapal-orcie-fe-4]: Escape on an ended code closes the panel, as Close does", async () => {
    const a = panel("expired");
    fireEvent.keyDown(await screen.findByTestId("pair-code-close"), { key: "Escape" });
    expect(a.onClose).toHaveBeenCalledTimes(1);
    expect(a.api.cancelPairingCode).not.toHaveBeenCalled();
  });
});

describe("paste panel", () => {
  it("refuses a bad code locally and never calls the server", async () => {
    const api = { acceptPairingCode: vi.fn() } as unknown as Api;
    render(<PastePanel api={api} onAccepted={vi.fn()} onClose={vi.fn()} onFail={vi.fn()} />);
    fireEvent.change(screen.getByTestId("pair-paste"), { target: { value: "not a code" } });
    fireEvent.click(screen.getByTestId("pair-accept"));
    expect(await screen.findByTestId("pair-error")).toHaveTextContent("isn't a pairing code");
    expect(api.acceptPairingCode).not.toHaveBeenCalled();
    expect(screen.queryByTestId("pair-scan")).toBeNull();
  });
  it("sends a good code and shows our text for a refusal", async () => {
    const api = { acceptPairingCode: vi.fn(async () => { throw new ApiError(502, "peer_unreachable"); }) } as unknown as Api;
    render(<PastePanel api={api} onAccepted={vi.fn()} onClose={vi.fn()} onFail={vi.fn()} />);
    const code = encodePairingCode(body());
    fireEvent.change(screen.getByTestId("pair-paste"), { target: { value: code } });
    fireEvent.click(screen.getByTestId("pair-accept"));
    expect(await screen.findByTestId("pair-error")).toHaveTextContent("Couldn't reach the other Orcie");
    expect(api.acceptPairingCode).toHaveBeenCalledWith(code);
  });
});

describe("fingerprint check", () => {
  it("confirms with the server's fingerprint, or rejects", async () => {
    const confirmPeer = vi.fn(async () => peer({ confirmedByMe: true }));
    const rejectPeer = vi.fn(async () => peer({ state: "cut" }));
    const onDone = vi.fn();
    const api = { confirmPeer, rejectPeer } as unknown as Api;
    const { unmount } = render(<FingerprintPanel api={api} peer={peer()} onDone={onDone} onFail={vi.fn()} />);
    expect(screen.getByTestId("pair-fingerprint")).toHaveTextContent(FP);
    fireEvent.click(screen.getByTestId("pair-match"));
    await waitFor(() => expect(confirmPeer).toHaveBeenCalledWith("peer_1", FP));
    unmount();
    render(<FingerprintPanel api={api} peer={peer()} onDone={onDone} onFail={vi.fn()} />);
    fireEvent.click(screen.getByTestId("pair-mismatch"));
    await waitFor(() => expect(rejectPeer).toHaveBeenCalledWith("peer_1"));
  });
  it("shows waiting once this side confirmed", () => {
    render(<FingerprintPanel api={{} as Api} peer={peer({ confirmedByMe: true })} onDone={vi.fn()} onFail={vi.fn()} />);
    expect(screen.getByTestId("pair-waiting")).toBeInTheDocument();
    expect(screen.queryByTestId("pair-match")).toBeNull();
  });
});

describe("pairing section", () => {
  it("says pairing isn't available when the server lacks or refuses the routes, instead of hiding (D85)", async () => {
    const api = { peersAvailable: vi.fn(async () => false), peers: vi.fn() } as unknown as Api;
    render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={0} />);
    expect(await screen.findByTestId("pair-unavailable")).toHaveTextContent("isn't available here");
    expect(screen.queryByTestId("pair-create")).toBeNull();
    expect(api.peers).not.toHaveBeenCalled();
  });
  it("a paired invite reads as linked only while its relay peer is there and not cut (QA on 0b58d6ec)", async () => {
    for (const [state, shown] of [["active", true], ["cut", false]] as const) {
      const { api } = await apiWith((u) => u === "/api/peers/invites"
        ? json({ invites: [{ id: "inv_1", direction: "in", name: "d101-alpha", state: "paired" }] })
        : json({ peers: [peer({ id: "peer_r", name: "Alpha", state, address: "relay:d101-alpha", via: "tunnel" })], codes: [] }));
      const { unmount } = render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={0} invites />);
      expect(await screen.findByTestId("invite-name")).toBeInTheDocument();
      await waitFor(() => expect(screen.queryAllByTestId(state === "cut" ? "pair-empty" : "pair-list")).toHaveLength(1));
      if (shown) expect(await screen.findByTestId("invite-linked")).toHaveTextContent("d101-alpha: linked with this Orcie.");
      else expect(screen.queryByTestId("invite-linked")).toBeNull();
      unmount();
    }
  });
  it("counts 404 (refused on this address) and 501 as unavailable, and 200 as available", async () => {
    for (const [status, ok] of [[404, false], [501, false], [200, true]] as const) {
      const api = new Api({ fetch: vi.fn(async () => new Response("{}", { status })) as unknown as typeof fetch });
      expect(await api.peersAvailable(), String(status)).toBe(ok);
    }
  });
  it("lists pairings with their state, and cuts only after a second click", async () => {
    const list = [
      peer({ id: "peer_a", name: "<img src=x>", state: "active", connected: true }),
      peer({ id: "peer_b", name: "Laptop", state: "active", lastSeenAt: new Date(Date.now() - 5 * 60_000).toISOString() }),
      peer({ id: "peer_c", name: "New", state: "pending_confirm" }),
    ];
    const cutPeer = vi.fn(async () => undefined);
    const api = { peersAvailable: vi.fn(async () => true), peers: vi.fn(async () => ({ peers: list, codes: [] })), cutPeer } as unknown as Api;
    render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={0} />);
    const rows = await screen.findAllByTestId("pair-row");
    expect(rows).toHaveLength(3);
    expect(screen.getAllByTestId("pair-row-name")[0]!.textContent).toBe("<img src=x>");
    expect(document.querySelector("img")).toBeNull();
    const status = screen.getAllByTestId("pair-row-status").map((s) => s.textContent);
    expect(status).toEqual(["Connected", "Last seen 5 min ago", "Fingerprint not checked yet"]);
    expect(screen.getAllByTestId("pair-row-check")).toHaveLength(1);
    fireEvent.click(screen.getAllByTestId("pair-cut")[1]!);
    expect(cutPeer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("pair-cut-confirm"));
    await waitFor(() => expect(cutPeer).toHaveBeenCalledWith("peer_b"));
    expect(await screen.findByTestId("pair-note")).toHaveTextContent("cut");
  });
  it("tells the side that confirmed first when the other owner confirms, and colours a pending row as a to-do", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let list = [peer({ id: "peer_w", name: "Studio", state: "pending_confirm", confirmedByMe: true, connected: true })];
      const api = { peersAvailable: vi.fn(async () => true), peers: vi.fn(async () => ({ peers: list, codes: [] })) } as unknown as Api;
      render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={2000} />);
      const status = await screen.findByTestId("pair-row-status");
      expect(status).toHaveTextContent("Waiting for the other owner");
      expect(status.className).toContain("todo");
      expect(status.className).not.toContain(" on");
      expect(screen.queryByTestId("pair-note")).toBeNull();
      list = [peer({ id: "peer_w", name: "Studio", state: "active", confirmedByMe: true, confirmedByPeer: true, connected: true })];
      await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
      expect(await screen.findByTestId("pair-note")).toHaveTextContent("Paired with Studio.");
    } finally { vi.useRealTimers(); }
  });
  it("makes a code and shows it in the code panel", async () => {
    const api = {
      peersAvailable: vi.fn(async () => true), peers: vi.fn(async () => ({ peers: [], codes: [] })),
      createPairingCode: vi.fn(async () => ({ id: "c_1", code: "orcie-pair:1:SECRET", expiresAt: new Date(Date.now() + 600_000).toISOString() })),
    } as unknown as Api;
    render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={0} />);
    fireEvent.change(await screen.findByTestId("pair-label"), { target: { value: "kitchen" } });
    fireEvent.click(screen.getByTestId("pair-create"));
    expect(await screen.findByTestId("pair-code")).toHaveTextContent("SECRET");
    expect(api.createPairingCode).toHaveBeenCalledWith("kitchen");
  });
  it("shows cloud pairings with their cloud address, and says when one is offline (D80)", async () => {
    const list = [
      peer({ id: "peer_a", name: "Home", state: "active", via: "tunnel", address: "relay:home-mac", connected: true }),
      peer({ id: "peer_b", name: "Office", state: "active", via: "tunnel", address: "relay:office-pc", lastSeenAt: new Date(Date.now() - 5 * 60_000).toISOString() }),
      peer({ id: "peer_c", name: "Never", state: "active", via: "tunnel", address: "" }),
      peer({ id: "peer_d", name: "Lan", state: "active", via: "direct", address: "192.168.1.5:7803" }),
    ];
    const api = { peersAvailable: vi.fn(async () => true), peers: vi.fn(async () => ({ peers: list, codes: [] })) } as unknown as Api;
    render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={0} />);
    await screen.findAllByTestId("pair-row");
    expect(screen.getByTestId("pair-section")).toHaveTextContent("through the Automapal cloud once this Orcie has a name");
    expect(screen.getAllByTestId("pair-row-status").map((s) => s.textContent)).toEqual(["Connected", "This Orcie is offline \u00b7 last seen 5 min ago", "This Orcie is offline", "Not connected yet"]);
    expect(screen.getAllByTestId("pair-row-route").map((s) => s.textContent)).toEqual([
      "Through the Automapal cloud (home-mac.user.orcie.automapal.com)", "Through the Automapal cloud (office-pc.user.orcie.automapal.com)", "Through the Automapal cloud", "Direct",
    ]);
  });
  it("keeps relay addresses and drops anything else that is not an address", () => {
    expect(normalizePeer({ ...peer(), via: "tunnel", address: "relay:home-mac" })!.address).toBe("relay:home-mac");
    expect(normalizePeer({ ...peer(), via: "tunnel", address: "relay:<b>x</b>" })!.address).toBe("");
    expect(normalizePeer({ ...peer(), via: "tunnel", address: "relay:Home" })!.address).toBe("");
    expect(normalizePeer({ ...peer(), address: "https://evil.example" })!.address).toBe("");
  });
  it("words the cloud cases of refusals", () => {
    expect(pairingErrorText(new ApiError(409, "no_listener"))).toContain("Automapal cloud");
    expect(pairingErrorText(new ApiError(400, "bad_code"))).toContain("Automapal cloud");
    expect(SPOILED_TEXT).not.toContain("your network");
  });
});
