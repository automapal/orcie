// #642 design §4 (web): Settings → Connectors lists every saved MCP connector, which agents use it, and removes it from all.
// [automapal-orcie-fe-2]
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgentView } from "@orcie/contract";
import { Api, ApiError, localMcpOf } from "../src/api";
import { ConnectorsSection, usersByConnector } from "../src/ConnectorsSection";
import { SETTINGS_SECTIONS } from "../src/routes";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const agent = (id: string, name: string, kind = "container") => ({ id, name, kind } as AgentView);
const conn = (name: string, tools = 2) => ({ name, host: `${name}.example.com`, headers: {}, tools: Array.from({ length: tools }, (_, i) => ({ name: `t${i}` })), refreshedAt: "2026-12-01T00:00:00Z" });

describe("#642 connectors: api", () => {
  it("GET with and without agentId; PUT sends the pick; parsing drops malformed entries", async () => {
    const calls: { method: string; url: string; body?: string }[] = [];
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), method = init?.method ?? "GET";
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      calls.push({ method, url: u, ...(init?.body ? { body: String(init.body) } : {}) });
      if (method === "PUT") return json({ connectors: [{ server: "gh", tools: ["a"] }, { tools: [] }] });
      return json({ servers: [], connectors: [conn("gh"), { host: "x" }], ...(u.includes("agentId") ? { picked: [{ server: "gh", tools: ["a", 3] }] } : {}) });
    }) as unknown as typeof fetch });
    await api.session();
    const all = await api.localMcp();
    expect(all.connectors.map((c) => c.name)).toEqual(["gh"]);
    expect(all.picked).toBeUndefined();
    expect((await api.localMcp("a1")).picked).toEqual([{ server: "gh", tools: ["a"] }]);
    expect(await api.setAgentMcp("a1", [{ server: "gh", tools: ["a"] }])).toEqual([{ server: "gh", tools: ["a"] }]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["GET /api/local/mcp", "GET /api/local/mcp?agentId=a1", "PUT /api/agents/a1/mcp-connectors"]);
    expect(calls[2]?.body).toBe(JSON.stringify({ connectors: [{ server: "gh", tools: ["a"] }] }));
    expect(() => localMcpOf({ servers: [] })).toThrow();
  });

  it("usersByConnector groups agents by connector name, sorted, once each", () => {
    const m = usersByConnector([
      { agent: { id: "a2", name: "zed" }, picks: [{ server: "gh", tools: [] }] },
      { agent: { id: "a1", name: "ada" }, picks: [{ server: "gh", tools: [] }, { server: "gh", tools: ["x"] }, { server: "jira", tools: [] }] },
    ]);
    expect(m.get("gh")?.map((a) => a.name)).toEqual(["ada", "zed"]);
    expect(m.get("jira")?.map((a) => a.name)).toEqual(["ada"]);
  });

  it("is a Settings section", () => { expect(SETTINGS_SECTIONS).toContain("connectors"); });
});

function fakeApi(picks: Record<string, { server: string; tools: string[] }[]>, over: Partial<Record<"localMcp" | "setAgentMcp", unknown>> = {}) {
  const localMcp = vi.fn(async (agentId?: string) => (agentId === undefined
    ? { servers: [], connectors: [conn("gh", 3), conn("jira", 1), conn("idle", 0)] }
    : { servers: [], connectors: [], picked: picks[agentId] ?? [] }));
  const setAgentMcp = vi.fn(async (_id: string, c: readonly { server: string; tools: readonly string[] }[]) => c);
  const api = { agents: vi.fn(async () => [agent("a1", "ada"), agent("a2", "bob"), agent("h1", "you", "human")]), localMcp, setAgentMcp, ...over } as unknown as Api;
  return { api, localMcp, setAgentMcp };
}

describe("#642 connectors: page", () => {
  it("lists every connector with host, tool count and the agents using it", async () => {
    const { api, localMcp } = fakeApi({ a1: [{ server: "gh", tools: [] }, { server: "jira", tools: ["x"] }], a2: [{ server: "gh", tools: ["y"] }] });
    render(<ConnectorsSection api={api} onSignedOut={() => undefined} />);
    const gh = await screen.findByTestId("connector-gh");
    expect(gh.textContent).toContain("gh.example.com");
    expect(gh.textContent).toContain("3 tools");
    expect(screen.getByTestId("connector-users-gh").textContent).toBe("Used by ada, bob");
    expect(screen.getByTestId("connector-users-jira").textContent).toBe("Used by ada");
    expect(screen.getByTestId("connector-users-idle").textContent).toBe("No agent uses it.");
    expect(screen.queryByTestId("connector-remove-idle")).toBeNull();
    // Only container agents are read.
    expect(localMcp.mock.calls.map((c) => c[0])).toEqual([undefined, "a1", "a2"]);
  });

  it("remove from all asks first, then saves each user's pick without that connector", async () => {
    const { api, setAgentMcp } = fakeApi({ a1: [{ server: "gh", tools: [] }, { server: "jira", tools: ["x"] }], a2: [{ server: "gh", tools: ["y"] }] });
    render(<ConnectorsSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("connector-remove-gh"));
    expect(setAgentMcp).not.toHaveBeenCalled();
    expect(within(screen.getByTestId("connector-gh")).getByRole("note").textContent).toBe("Remove gh from 2 agents? They restart without it.");
    fireEvent.click(screen.getByTestId("connector-remove-yes-gh"));
    await waitFor(() => expect(screen.getByTestId("connectors-note").textContent).toBe("Removed gh from 2 agents."));
    expect(setAgentMcp.mock.calls).toEqual([["a1", [{ server: "jira", tools: ["x"] }]], ["a2", []]]);
    expect(screen.getByTestId("connector-users-gh").textContent).toBe("No agent uses it.");
    expect(screen.getByTestId("connector-users-jira").textContent).toBe("Used by ada");
  });

  it("cancel keeps everything", async () => {
    const { api, setAgentMcp } = fakeApi({ a1: [{ server: "gh", tools: [] }] });
    render(<ConnectorsSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("connector-remove-gh"));
    fireEvent.click(screen.getByTestId("connector-remove-no-gh"));
    expect(screen.getByTestId("connector-remove-gh")).toBeTruthy();
    expect(setAgentMcp).not.toHaveBeenCalled();
  });

  it("a failure part way says how many were done; the rest still use it", async () => {
    let n = 0;
    const setAgentMcp = vi.fn(async (_id: string, c: unknown) => { if (n++ > 0) throw new ApiError(500); return c; });
    const { api } = fakeApi({ a1: [{ server: "gh", tools: [] }], a2: [{ server: "gh", tools: [] }] }, { setAgentMcp });
    render(<ConnectorsSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("connector-remove-gh"));
    fireEvent.click(screen.getByTestId("connector-remove-yes-gh"));
    await waitFor(() => expect(screen.getByTestId("connectors-note").getAttribute("role")).toBe("alert"));
    expect(screen.getByTestId("connectors-note").textContent).toContain("Removed gh from 1 agent, then");
    expect(screen.getByTestId("connector-users-gh").textContent).toBe("Used by bob");
  });

  it("no connectors yet says so", async () => {
    const { api } = fakeApi({}, { localMcp: vi.fn(async () => ({ servers: [], connectors: [] })) });
    render(<ConnectorsSection api={api} onSignedOut={() => undefined} />);
    expect((await screen.findByTestId("connectors-none")).textContent).toContain("No connectors yet");
  });

  it("without the two-step: a hint and a set-up button", async () => {
    const onSetUp = vi.fn();
    const { api } = fakeApi({}, { localMcp: vi.fn(async () => { throw new ApiError(403, "2fa_setup_required"); }) });
    render(<ConnectorsSection api={api} onSignedOut={() => undefined} onSetUpTwoFactor={onSetUp} />);
    await screen.findByTestId("connectors-needs2fa");
    fireEvent.click(screen.getByTestId("connectors-setup-2fa"));
    expect(onSetUp).toHaveBeenCalled();
  });

  it("a server without the routes (404) shows nothing", async () => {
    const localMcp = vi.fn(async () => { throw new ApiError(404); });
    const { api } = fakeApi({}, { localMcp });
    const { container } = render(<ConnectorsSection api={api} onSignedOut={() => undefined} />);
    await waitFor(() => expect(localMcp).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toBe(""));
  });

  it("a 401 signs out", async () => {
    const onSignedOut = vi.fn();
    const { api } = fakeApi({}, { localMcp: vi.fn(async () => { throw new ApiError(401); }) });
    render(<ConnectorsSection api={api} onSignedOut={onSignedOut} />);
    await waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });
});
