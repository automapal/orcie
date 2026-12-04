import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, isExternalToken, safeEndpoint } from "../src/api";
import { AddExternalDialog, TokenPanel } from "../src/ExternalAgent";
import { AgentMenu, LayoffDialog, type AgentMenuActions } from "../src/AgentMenu";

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
    const { externalPresence } = await import("../src/status");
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
