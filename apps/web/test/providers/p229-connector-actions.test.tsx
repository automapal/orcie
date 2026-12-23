// #229 (web): a connected agent's Check connection and Disconnect, against be's probe and DELETE routes (mocked). [automapal-orcie-frontend]
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ConnectedAgentsSection } from "../../src/ConnectedAgents";
import { Api, ApiError, SignedOutError } from "../../src/api";
import { setLocale } from "../../src/i18n";
import type { AgentView } from "../../src/contract";

const view = (id: string, name: string, status: "connected" | "login expired", service = "Acme Cloud") =>
  ({ id, name, kind: "connected", status: "idle", connector: { service, status } }) as unknown as AgentView;
type Probe = "ok" | "login_expired" | "unreachable";
const mk = (list: readonly AgentView[], probe: Probe = "ok") => ({
  agents: vi.fn(async () => list),
  connectAgent: vi.fn(async () => view("c9", "New", "login expired")),
  signInConnector: vi.fn(async (id: string) => view(id, "Acme", "connected")),
  probeConnector: vi.fn(async (id: string) => ({ probe, agent: view(id, "Acme", probe === "login_expired" ? "login expired" : "connected") })),
  removeConnector: vi.fn(async (id: string) => ({ id, name: "Acme", kind: "connected", status: "idle" }) as unknown as AgentView),
});

afterEach(() => { setLocale("en"); });

describe("#229 connected agent card: check and disconnect", () => {
  it("Check connection says the service is reachable", async () => {
    const api = mk([view("c1", "Acme", "connected")]);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("connector-check"));
    expect((await screen.findByTestId("connector-card-note")).textContent).toBe("Acme can reach its service.");
    expect(api.probeConnector).toHaveBeenCalledWith("c1");
    expect(screen.getByTestId("connector-card-note").getAttribute("role")).toBe("status");
  });
  it("an expired login flips the card to login expired and offers sign-in", async () => {
    render(<ConnectedAgentsSection api={mk([view("c1", "Acme", "connected")], "login_expired")} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("connector-check"));
    await waitFor(() => expect(screen.getByTestId("connector-status").textContent).toBe("login expired"));
    expect(screen.getByTestId("connector-signin")).toBeTruthy();
    expect(screen.getByTestId("connector-card-note").textContent).toContain("Sign in again");
  });
  it("an unreachable service is an alert, and the status is unchanged", async () => {
    render(<ConnectedAgentsSection api={mk([view("c1", "Acme", "connected")], "unreachable")} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("connector-check"));
    const note = await screen.findByTestId("connector-card-note");
    expect(note.getAttribute("role")).toBe("alert");
    expect(note.textContent).toContain("couldn't reach");
    expect(screen.getByTestId("connector-status").textContent).toBe("connected");
  });
  it("Disconnect asks first; Cancel and Escape send nothing and put focus back", async () => {
    const api = mk([view("c1", "Acme", "connected")]);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("connector-remove"));
    expect(screen.getByTestId("connector-remove-confirm").textContent).toContain("Acme Cloud");
    expect(document.activeElement).toBe(screen.getByTestId("connector-remove-no"));
    fireEvent.click(screen.getByTestId("connector-remove-no"));
    expect(document.activeElement).toBe(screen.getByTestId("connector-remove"));
    fireEvent.click(screen.getByTestId("connector-remove"));
    fireEvent.keyDown(screen.getByTestId("connector-remove-no"), { key: "Escape" });
    expect(screen.queryByTestId("connector-remove-confirm")).toBeNull();
    expect(api.removeConnector).not.toHaveBeenCalled();
  });
  it("Disconnect removes the card and says nothing more goes to the service", async () => {
    const api = mk([view("c1", "Acme", "connected"), view("c2", "Beta", "connected", "Beta Labs")]);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findAllByTestId("connector-card");
    fireEvent.click(screen.getAllByTestId("connector-remove")[0]!);
    fireEvent.click(screen.getByTestId("connector-remove-yes"));
    await waitFor(() => expect(screen.getAllByTestId("connector-card")).toHaveLength(1));
    expect(api.removeConnector).toHaveBeenCalledWith("c1");
    expect(screen.getByTestId("connect-note").textContent).toBe("Acme is disconnected. Nothing more is sent to Acme Cloud.");
    expect(screen.getByText("Beta")).toBeTruthy();
  });
  it("a failed disconnect keeps the card and says why; signed out goes to sign-in", async () => {
    const api = mk([view("c1", "Acme", "connected")]);
    api.removeConnector.mockRejectedValueOnce(new ApiError(500));
    const out = vi.fn();
    api.probeConnector.mockRejectedValueOnce(new SignedOutError());
    render(<ConnectedAgentsSection api={api} onSignedOut={out} />);
    fireEvent.click(await screen.findByTestId("connector-remove"));
    fireEvent.click(screen.getByTestId("connector-remove-yes"));
    expect((await screen.findByTestId("connector-card-note")).getAttribute("role")).toBe("alert");
    expect(screen.getByTestId("connector-card")).toBeTruthy();
    expect((screen.getByTestId("connector-remove-yes") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("connector-remove-no"));
    fireEvent.click(screen.getByTestId("connector-check"));
    await waitFor(() => expect(out).toHaveBeenCalled());
  });
  it("read-only (not the first owner) shows no actions", async () => {
    render(<ConnectedAgentsSection api={mk([view("c1", "Acme", "connected")])} onSignedOut={() => {}} readOnly />);
    await screen.findByTestId("connector-card");
    expect(screen.queryByTestId("connector-check")).toBeNull();
    expect(screen.queryByTestId("connector-remove")).toBeNull();
  });
  it("speaks zh-CN", async () => {
    setLocale("zh-CN");
    render(<ConnectedAgentsSection api={mk([view("c1", "Acme", "connected")])} onSignedOut={() => {}} />);
    expect((await screen.findByTestId("connector-check")).textContent).toBe("检查连接");
    expect(screen.getByTestId("connector-remove").textContent).toBe("断开连接");
  });
  it("Api sends POST /probe with {} and DELETE, and reads an unknown probe answer as unreachable", async () => {
    const calls: Array<[string, string, string | undefined]> = [];
    const f = vi.fn(async (url: string, init: RequestInit) => {
      if (url === "/api/session") return new Response(JSON.stringify({ personId: "owner", displayName: "Owner", role: "owner", firstOwner: true, secondFactorPassed: true, csrfToken: "tok_1" }), { status: 200, headers: { "content-type": "application/json" } });
      calls.push([init.method ?? "GET", String(url), init.body as string | undefined]);
      const agent = { id: "c1", name: "Acme", kind: "connected", status: "idle" };
      return new Response(JSON.stringify(init.method === "POST" ? { probe: "weird", agent } : { agent }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const api = new Api({ fetch: f });
    await api.session();
    expect((await api.probeConnector("c1")).probe).toBe("unreachable");
    await api.removeConnector("c1");
    expect(calls.map(([m, u, b]) => [m, u, b])).toEqual([["POST", "/api/connectors/c1/probe", "{}"], ["DELETE", "/api/connectors/c1", undefined]]);
  });
});
