import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, isExternalToken, safeEndpoint } from "../../src/api";
import { AddExternalDialog, LinkPanel, TokenPanel } from "../../src/ExternalAgent";
import { AgentMenu, LayoffDialog, type AgentMenuActions } from "../../src/AgentMenu";

const TOKEN = "xt_" + "A".repeat(43);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

describe("external agents api (X)", () => {
  it("creates with a closed body, keeps only a well-formed token and a plain http endpoint", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const agent = { id: "a_ext1", name: "laptop", kind: "external", dmId: "d_1", status: "idle", model: "external", providerId: "external", workingIn: [], role: "worker" };
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => { calls.push([String(u), i]); return String(u) === "/api/session" ? json({ csrfToken: "t" }) : json({ agent, token: TOKEN, endpoint: "http://127.0.0.1:7790/x/v1" }, 201); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    const r = await api.createExternalAgent(" laptop ", ["a_hr", "../x"]);
    expect(JSON.parse(String(calls.at(-1)![1]!.body))).toEqual({ name: "laptop", deny: ["a_hr"] });
    expect(r.token).toBe(TOKEN);
    expect(r.agent.kind).toBe("external");
    expect(r.endpoint).toBe("http://127.0.0.1:7790/x/v1");
  });
  it("refuses odd tokens and endpoints", () => {
    expect(isExternalToken("short")).toBe(false);
    expect(isExternalToken("a b".repeat(10))).toBe(false);
    expect(isExternalToken("<img src=x>".repeat(3))).toBe(false);
    expect(safeEndpoint("javascript:alert(1)")).toBeNull();
    expect(safeEndpoint("http://user:pw@10.0.0.2:7790/x/v1")).toBeNull();
    expect(safeEndpoint("http://10.0.0.2:7790/x/v1?t=1")).toBeNull();
    expect(safeEndpoint("http://[fd00::1]:7790/x/v1")).toBe("http://[fd00::1]:7790/x/v1");
  });
});

describe("add an external agent (X)", () => {
  it("sends the name and the denied agents, then shows the token once with a header-only hint", async () => {
    const onCreate = vi.fn(async () => ({ token: TOKEN, endpoint: "http://127.0.0.1:7790/x/v1", agentName: "laptop", dmId: "d_1" }));
    const onClose = vi.fn(); const onCreated = vi.fn();
    render(<AddExternalDialog agents={[{ id: "a_1", name: "ada" }, { id: "a_2", name: "bob" }]} onCreate={onCreate} onClose={onClose} onCreated={onCreated} />);
    expect(screen.getByTestId("external-submit")).toBeDisabled();
    fireEvent.change(screen.getByTestId("external-name"), { target: { value: "laptop" } });
    fireEvent.click(screen.getAllByTestId("external-deny-option")[1]!);
    await act(async () => { fireEvent.click(screen.getByTestId("external-submit")); });
    expect(onCreate).toHaveBeenCalledWith("laptop", ["a_2"]);
    expect(screen.getByTestId("external-token")).toHaveTextContent(TOKEN);
    const hint = screen.getByTestId("external-hint").textContent!;
    expect(hint).toContain('Authorization: Bearer $ORCIE_TOKEN');
    expect(hint).toContain("http://127.0.0.1:7790/x/v1/me");
    expect(hint).not.toContain(TOKEN);
    fireEvent.click(screen.getByTestId("external-token-done"));
    expect(onClose).toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith("d_1");
  });
  it("says why a name was refused, in its own words", async () => {
    render(<AddExternalDialog agents={[]} onCreate={async () => { throw new ApiError(409, "name_taken"); }} onClose={() => undefined} />);
    fireEvent.change(screen.getByTestId("external-name"), { target: { value: "ada" } });
    await act(async () => { fireEvent.click(screen.getByTestId("external-submit")); });
    expect(screen.getByTestId("external-error")).toHaveTextContent("already exists");
    expect(screen.queryByTestId("external-token")).toBeNull();
  });
  it("says so when the listener isn't running", () => {
    render(<TokenPanel name="laptop" token={TOKEN} endpoint={null} onClose={() => undefined} />);
    expect(screen.getByTestId("external-no-listener")).toBeInTheDocument();
    expect(screen.queryByTestId("external-hint")).toBeNull();
  });
});

describe("manage an external agent (X)", () => {
  const base: AgentMenuActions = { onRestart: vi.fn(), onLayoff: vi.fn(async () => ({})) };
  it("has New token and Revoke, and no Restart or Resources", async () => {
    const rotate = vi.fn(async () => TOKEN);
    const revoke = vi.fn(async () => undefined);
    const actions: AgentMenuActions = { ...base, onResources: vi.fn(), loadResources: vi.fn(), external: { rotate, revoke, endpoint: async () => null, loadDeny: vi.fn(), saveDeny: vi.fn(), others: () => [] } };
    render(<AgentMenu agent={{ id: "a_ext1", name: "laptop", kind: "external", size: { cpus: 1, memoryMb: 1024, model: "external" } }} actions={actions} onLaidOff={() => undefined} showRestart />);
    expect(screen.queryByTestId("header-restart")).toBeNull();
    fireEvent.click(screen.getByTestId("agent-menu"));
    expect(screen.queryByTestId("menu-restart")).toBeNull();
    expect(screen.queryByTestId("menu-resources")).toBeNull();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await act(async () => { fireEvent.click(screen.getByTestId("external-token-rotate")); });
    expect(rotate).toHaveBeenCalledWith("a_ext1");
    expect(screen.getByTestId("external-token")).toHaveTextContent(TOKEN);
    fireEvent.click(screen.getByTestId("external-token-done"));
    expect(screen.queryByTestId("external-token")).toBeNull();
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("external-token-revoke"));
    expect(revoke).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByTestId("external-token-revoke-confirm")); });
    expect(revoke).toHaveBeenCalledWith("a_ext1");
    await waitFor(() => expect(screen.getByTestId("agent-menu-note")).toHaveTextContent("revoked"));
  });
  it("a container agent keeps Restart and has no token items", () => {
    render(<AgentMenu agent={{ id: "a_1", name: "ada", kind: "container" }} actions={{ ...base, external: { rotate: vi.fn(), revoke: vi.fn(), endpoint: vi.fn(), loadDeny: vi.fn(), saveDeny: vi.fn(), others: () => [] } }} onLaidOff={() => undefined} showRestart />);
    expect(screen.getByTestId("header-restart")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("agent-menu"));
    expect(screen.queryByTestId("external-token-rotate")).toBeNull();
  });
  it("the lay-off dialog for an external agent talks about the token, not an archive", () => {
    render(<LayoffDialog agent={{ id: "a_ext1", name: "laptop", kind: "external" }} onLayoff={vi.fn()} onClose={() => undefined} onDone={() => undefined} />);
    expect(screen.getByTestId("layoff-dialog")).toHaveTextContent("revokes laptop's token");
    expect(screen.queryByTestId("layoff-archive")).toBeNull();
  });
});

describe("deny list editor (X, fe47439)", () => {
  it("starts from the stored list and saves the whole list", async () => {
    const loadDeny = vi.fn(async () => ["a_2"]);
    const saveDeny = vi.fn(async (_id: string, ids: readonly string[]) => ids);
    const actions: AgentMenuActions = { onRestart: vi.fn(), onLayoff: vi.fn(), external: { rotate: vi.fn(), revoke: vi.fn(), endpoint: vi.fn(), loadDeny, saveDeny, others: () => [{ id: "a_1", name: "ada" }, { id: "a_2", name: "bob" }] } };
    render(<AgentMenu agent={{ id: "a_ext1", name: "laptop", kind: "external" }} actions={actions} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("external-deny-edit"));
    const boxes = await screen.findAllByTestId("external-deny-option") as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([false, true]);
    fireEvent.click(boxes[0]!);
    await act(async () => { fireEvent.click(screen.getByTestId("deny-save")); });
    expect(saveDeny).toHaveBeenCalledWith("a_ext1", ["a_2", "a_1"]);
    expect(screen.getByTestId("deny-saved")).toBeInTheDocument();
  });
  it("can't save before the stored list has loaded", async () => {
    const actions: AgentMenuActions = { onRestart: vi.fn(), onLayoff: vi.fn(), external: { rotate: vi.fn(), revoke: vi.fn(), endpoint: vi.fn(), loadDeny: async () => { throw new ApiError(409, "not_external"); }, saveDeny: vi.fn(), others: () => [{ id: "a_1", name: "ada" }] } };
    render(<AgentMenu agent={{ id: "a_ext1", name: "laptop", kind: "external" }} actions={actions} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("external-deny-edit"));
    expect(await screen.findByTestId("deny-error")).toBeInTheDocument();
    expect(screen.getByTestId("deny-save")).toBeDisabled();
  });
});

describe("presence and listener wording (X review)", () => {
  it("never connected, connected, last seen", async () => {
    const { externalPresence } = await import("../../src/status");
    const now = Date.parse("2026-12-04T12:00:00Z");
    expect(externalPresence(undefined, now, () => "")).toEqual({ line: "Not connected yet", dot: "stopped" });
    expect(externalPresence("2026-12-04T11:59:30Z", now, () => "")).toEqual({ line: "Connected", dot: "idle" });
    expect(externalPresence("2026-12-04T11:50:00Z", now, () => "10 min ago")).toEqual({ line: "Last seen 10 min ago", dot: "stopped" });
  });
  it("on loopback the panel says only this computer can connect", () => {
    const { unmount } = render(<TokenPanel name="laptop" token={TOKEN} endpoint="http://127.0.0.1:7791/x/v1" onClose={() => undefined} />);
    expect(screen.getByTestId("external-loopback")).toHaveTextContent("Only this computer can connect");
    unmount();
    render(<TokenPanel name="laptop" token={TOKEN} endpoint="http://100.101.1.2:7790/x/v1" onClose={() => undefined} />);
    expect(screen.queryByTestId("external-loopback")).toBeNull();
  });
});

// BYO slice 2: a pairing code for an existing agent. One command, the code, a countdown, and waiting / linked / last seen.
describe("link code (BYO slice 2)", () => {
  const json2 = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  it("api: posts an empty body, reads the status, and drops a malformed code", async () => {
    const calls: [string, string | undefined][] = [];
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
      calls.push([`${i?.method ?? "GET"} ${String(u)}`, i?.body as string | undefined]);
      if (String(u) === "/api/session") return json2({ csrfToken: "t" });
      if (i?.method === "POST") return json2(calls.length > 3 ? { code: "<b>x</b>", expiresAt: "2030-01-01T00:00:00.000Z" } : { code: "K7QM-2XPD", expiresAt: "2030-01-01T00:00:00.000Z" });
      return json2({ pending: true, expiresAt: "2030-01-01T00:00:00.000Z", linked: true, lastSeenAt: "2029-12-31T23:59:00.000Z" });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.issueLinkCode("a_1")).toEqual({ code: "K7QM-2XPD", expiresAt: "2030-01-01T00:00:00.000Z" });
    expect(calls.at(-1)).toEqual(["POST /api/agents/a_1/link-code", "{}"]);
    expect(await api.linkStatus("a_1")).toEqual({ pending: true, expiresAt: "2030-01-01T00:00:00.000Z", linked: true, lastSeenAt: "2029-12-31T23:59:00.000Z" });
    await api.linkStatus("a_1");
    await expect(api.issueLinkCode("a_1")).rejects.toThrow();
  });
  const mk = (over: Partial<{ issue: () => Promise<{ code: string; expiresAt: string }>; status: () => Promise<{ pending: boolean; expiresAt?: string; linked: boolean; linkedAt?: string; lastSeenAt?: string }> }> = {}) => {
    const t0 = Date.now();
    return {
      issue: vi.fn(over.issue ?? (async () => ({ code: "K7QM-2XPD", expiresAt: new Date(t0 + 600_000).toISOString() }))),
      status: vi.fn(over.status ?? (async () => ({ pending: true, expiresAt: new Date(t0 + 600_000).toISOString(), linked: false }))),
    };
  };
  it("shows one command with the code, a countdown and 'waiting'; never a token", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    try {
      const m = mk();
      render(<LinkPanel name="laptop" endpoint="http://10.0.0.2:7790/x/v1" issue={m.issue} status={m.status} onClose={() => undefined} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(m.issue).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("link-command")).toHaveTextContent("orcie-external link --cli claude --code K7QM-2XPD --url http://10.0.0.2:7790/x/v1");
      expect(screen.getByTestId("link-countdown")).toHaveTextContent("10:00");
      expect(screen.getByTestId("link-status")).toHaveTextContent(/waiting/i);
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      expect(screen.getByTestId("link-countdown")).toHaveTextContent("8:5");
      expect(document.body.textContent).not.toMatch(/orx_/);
      expect(screen.getByTestId("link-mcp-command")).toHaveTextContent(/^orcie-external mcp$/);
      expect(screen.getByTestId("link-mcp-copy")).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
  it("switches to linked with last seen when the code is spent, and says so when it ran out", async () => {
    vi.useFakeTimers();
    try {
      const t0 = Date.now();
      let linked = false;
      const m = mk({ status: async () => linked ? { pending: false, linked: true, linkedAt: new Date(t0 + 1000).toISOString(), lastSeenAt: new Date(t0).toISOString() } : { pending: true, expiresAt: new Date(t0 + 600_000).toISOString(), linked: false } });
      render(<LinkPanel name="laptop" endpoint="http://10.0.0.2:7790/x/v1" issue={m.issue} status={m.status} onClose={() => undefined} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      linked = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(screen.getByTestId("link-status")).toHaveTextContent(/linked/i);
      expect(screen.getByTestId("link-last-seen")).toBeInTheDocument();
      expect(screen.queryByTestId("link-command")).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("does not say linked from a last-seen that is older than this code", async () => {
    vi.useFakeTimers();
    try {
      const t0 = Date.now();
      const m = mk({ status: async () => ({ pending: false, linked: true, linkedAt: new Date(t0 - 3_600_000).toISOString(), lastSeenAt: new Date(t0 - 60_000).toISOString() }) });
      render(<LinkPanel name="laptop" endpoint="http://10.0.0.2:7790/x/v1" issue={m.issue} status={m.status} onClose={() => undefined} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(screen.getByTestId("link-status")).not.toHaveTextContent(/^linked/i);
      expect(screen.queryByTestId("link-last-seen")).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("expires after 10 minutes and offers a new code", async () => {
    vi.useFakeTimers();
    try {
      const m = mk({ status: async () => ({ pending: false, linked: false }) });
      render(<LinkPanel name="laptop" endpoint="http://10.0.0.2:7790/x/v1" issue={m.issue} status={m.status} onClose={() => undefined} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(601_000); });
      expect(screen.getByTestId("link-status")).toHaveTextContent(/expired/i);
      await act(async () => { fireEvent.click(screen.getByTestId("link-new")); });
      expect(m.issue).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it("explains when the listener isn't running, and a failed issue says so in its own words", async () => {
    const m = mk({ issue: async () => { throw new ApiError(404, "not_found"); } });
    render(<LinkPanel name="laptop" endpoint={null} issue={m.issue} status={m.status} onClose={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("link-error")).toHaveTextContent("not found"));
  });
  it("is reached from the agent menu for an external agent", async () => {
    const m = mk();
    const actions = { external: { rotate: async () => TOKEN, revoke: async () => undefined, endpoint: async () => "http://10.0.0.2:7790/x/v1", loadDeny: async () => [], saveDeny: async () => [], others: () => [], issueLink: m.issue, linkStatus: m.status } } as unknown as AgentMenuActions;
    render(<AgentMenu agent={{ id: "a_ext1", name: "laptop", kind: "external" }} actions={actions} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    await act(async () => { fireEvent.click(screen.getByTestId("external-link-code")); });
    await waitFor(() => expect(screen.getByTestId("link-command")).toHaveTextContent("K7QM-2XPD"));
  });
});
