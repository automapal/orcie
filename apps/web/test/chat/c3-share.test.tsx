// C3 (D82) web slice 1: the flag, the peer's Their agents button and the agent's total peer budget, against a mocked API. Q200
// (D3667) removed the owner's per-peer share screen and its tests [automapal-orcie-fe-3].
// Author: automapal-orcie-fe-2.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import { PairingSection } from "../../src/Pairing";
import { PeerBudgetField } from "../../src/PeerShares";
import { EditProfileForm } from "../../src/EditProfileForm";
import type { PeerView } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); localStorage.clear(); });

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const peer = (o: Partial<PeerView> = {}): PeerView => ({
  id: "peer_1", instanceId: "0".repeat(32), name: "Studio Mac", fingerprint: "a1b2 c3d4 e5f6 0718 293a 4b5c", state: "active", confirmedByMe: true,
  confirmedByPeer: true, connected: true, via: "direct", address: "100.64.0.7:7792", createdAt: "2026-12-04T10:00:00Z", ...o,
});
const ADA = { agentId: "agent_ada", name: "Ada", role: "Designer", shared: false, budgetPct: 25 };
const BEN = { agentId: "agent_ben", name: "Ben", role: "Writer", shared: true, budgetPct: 40 };
const C3 = /\/api\/peers\/[^/]+\/shared-agents|\/peer-budget|\/api\/peers\/[^/]+\/agents/;

async function apiWith(handler: (url: string, init?: RequestInit) => Response | Promise<Response>, session: Record<string, unknown> = {}) {
  const calls: [string, string][] = [];
  const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
    const url = String(u);
    calls.push([i?.method ?? "GET", url]);
    if (url === "/api/session") return json({ csrfToken: "t", ...session });
    return handler(url, i);
  });
  const api = new Api({ fetch: f as unknown as typeof fetch });
  const body = await api.session();
  return { api, calls, flag: Api.features(body).sharedAgents, c3: () => calls.filter(([, u]) => C3.test(u)) };
}
/** The peers list, plus the C3 routes with a small in-memory share store. */
function server(o: { put?: (body: Record<string, unknown>) => Response } = {}) {
  const rows = new Map([[ADA.agentId, { ...ADA }], [BEN.agentId, { ...BEN }]]);
  return (u: string, i?: RequestInit): Response => {
    if (u === "/api/peers") return json({ peers: [peer(), peer({ id: "peer_2", name: "Pending one", state: "pending_confirm", confirmedByMe: false, connected: false })], codes: [] });
    if (u === "/api/peers/peer_1/shared-agents") return json({ agents: [...rows.values(), { agentId: "../x", name: "bad", role: "", shared: true, budgetPct: 1 }] });
    const m = /^\/api\/peers\/peer_1\/shared-agents\/([a-z_]+)$/.exec(u);
    if (m && i?.method === "PUT") {
      const b = JSON.parse(String(i.body ?? "{}")) as Record<string, unknown>;
      if (o.put) return o.put(b);
      const row = { ...rows.get(m[1]!)!, shared: true, ...(typeof b["budgetPct"] === "number" ? { budgetPct: b["budgetPct"] } : {}) };
      rows.set(row.agentId, row); return json(row);
    }
    if (m && i?.method === "DELETE") { rows.set(m[1]!, { ...rows.get(m[1]!)!, shared: false }); return new Response(null, { status: 204 }); }
    return json({ error: "not_found", code: "not_found" }, 404);
  };
}

describe("C3 share screen: shown only with features.sharedAgents", () => {
  it("flag off: no Shared agents button, and no C3 route is called (mutation: always pass the flag)", async () => {
    const { api, calls, c3, flag } = await apiWith(server());
    expect(flag).toBe(false);
    render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={0} sharedAgents={flag} />);
    await screen.findAllByTestId("pair-row");
    expect(screen.queryByTestId("pair-row-share")).toBeNull();
    expect(calls.some(([, u]) => u === "/api/peers")).toBe(true);
    expect(c3()).toEqual([]);
  });

  it("Api.features reads sharedAgents only when it is exactly true", () => {
    expect(Api.features({ features: { sharedAgents: true } } as never).sharedAgents).toBe(true);
    for (const v of [undefined, "true", 1, {}]) expect(Api.features({ features: { sharedAgents: v } } as never).sharedAgents).toBe(false);
  });

  it("flag on: no per-peer Share button (Q200), only the active pairing's Their agents; nothing C3 is read until it is opened", async () => {
    const { api, c3, flag } = await apiWith(server(), { features: { sharedAgents: true } });
    expect(flag).toBe(true);
    render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={0} sharedAgents={flag} />);
    await screen.findAllByTestId("pair-row");
    expect(screen.queryByTestId("pair-row-share")).toBeNull();
    expect(screen.getAllByTestId("pair-row-theirs")).toHaveLength(1); // the pending pairing has none
    expect(c3()).toEqual([]);
    expect(screen.queryByTestId("share-panel")).toBeNull();
  });
});

describe("C3 peer budget on the agent's profile", () => {
  const budget = (o: { put?: (b: Record<string, unknown>) => Response } = {}) => (u: string, i?: RequestInit) => {
    if (u !== "/api/agents/agent_ada/peer-budget") return json({}, 404);
    if (i?.method === "PUT") { const b = JSON.parse(String(i.body)) as Record<string, unknown>; return o.put ? o.put(b) : json({ totalPct: b["totalPct"] }); }
    return json({ totalPct: 50 });
  };
  it("loads the total, refuses 0 and 100 before sending, and saves 1..99 as totalPct", async () => {
    const { api, calls } = await apiWith(budget(), { features: { sharedAgents: true } });
    render(<PeerBudgetField api={api} agentId="agent_ada" />);
    const box = await screen.findByTestId("peer-budget-input") as HTMLInputElement;
    expect(box.value).toBe("50");
    for (const bad of ["0", "100", "abc"]) {
      fireEvent.change(box, { target: { value: bad } });
      expect(screen.getByTestId("peer-budget-bad")).toHaveTextContent("Enter a whole number from 1 to 99.");
      expect((screen.getByTestId("peer-budget-save") as HTMLButtonElement).disabled).toBe(true);
    }
    fireEvent.change(box, { target: { value: "99" } });
    fireEvent.click(screen.getByTestId("peer-budget-save"));
    expect(await screen.findByTestId("peer-budget-saved")).toHaveTextContent("Saved.");
    expect(calls.filter(([m]) => m === "PUT")).toEqual([["PUT", "/api/agents/agent_ada/peer-budget"]]);
    await expect(api.setPeerBudget("agent_ada", 100)).rejects.toThrow();
  });
  it("the field is labelled, and the percent and its Save sit in one row (the 390 px layout fix)", async () => {
    const { api } = await apiWith(budget(), { features: { sharedAgents: true } });
    render(<PeerBudgetField api={api} agentId="agent_ada" />);
    const box = await screen.findByLabelText("Budget for paired Orcies");
    expect(box).toBe(screen.getByTestId("peer-budget-input"));
    expect(box.parentElement).toBe(screen.getByTestId("peer-budget-save").parentElement);
    expect(box.parentElement).toHaveClass("peer-budget-row");
    expect(box.closest("label")).toBeNull(); // not inside the label: a create-form label stacks its children
  });
  it("a 400 from the server says the range", async () => {
    const { api } = await apiWith(budget({ put: () => json({ error: "x", code: "bad_request" }, 400) }), { features: { sharedAgents: true } });
    render(<PeerBudgetField api={api} agentId="agent_ada" />);
    fireEvent.change(await screen.findByTestId("peer-budget-input"), { target: { value: "60" } });
    fireEvent.click(screen.getByTestId("peer-budget-save"));
    expect(await screen.findByTestId("peer-budget-error")).toHaveTextContent("Enter a whole number from 1 to 99.");
  });
  it("on the profile it shows only when given, under its own heading, and doesn't make the profile's Save dirty", async () => {
    const { api } = await apiWith(budget(), { features: { sharedAgents: true } });
    const props = { name: "Ada", profile: { role: "Designer", description: "", instructions: "" }, onSave: vi.fn(async () => undefined), onCancel: vi.fn() };
    const { unmount } = render(<EditProfileForm {...props} />);
    expect(screen.queryByTestId("peer-budget")).toBeNull();
    unmount();
    render(<EditProfileForm {...props} peerBudget={<PeerBudgetField api={api} agentId="agent_ada" />} />);
    expect(await screen.findByTestId("peer-budget")).toBeInTheDocument();
    expect(screen.getByText("Paired Orcies")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("peer-budget-input"), { target: { value: "70" } });
    expect((screen.getByTestId("profile-save") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("#190 C3 walk: Close on a peer's panel hands focus back to the row button that opened it [automapal-orcie-frontend]", () => {
  it("Their agents → Close focuses Their agents", async () => {
    const { api, flag } = await apiWith(server(), { features: { sharedAgents: true } });
    render(<PairingSection api={api} onSignedOut={vi.fn()} pollMs={0} sharedAgents={flag} />);
    await screen.findAllByTestId("pair-row");
    fireEvent.click(screen.getByTestId("pair-row-theirs"));
    fireEvent.click(await screen.findByTestId("peer-agents-close"));
    await waitFor(() => expect(screen.queryByTestId("peer-agents")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("pair-row-theirs")));
  });
});
