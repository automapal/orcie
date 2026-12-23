// #229 (web): the Connected agents section against be's slice 1 contract. Author: automapal-orcie-fe-3.
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ConnectedAgentsSection, ConnectorConsent, UntrustedReplyMark, parseEndpoint, type ConnectBody } from "../../src/ConnectedAgents";
import { ApiError } from "../../src/api";
import { setLocale } from "../../src/i18n";
import type { AgentView } from "../../src/contract";

const view = (id: string, name: string, status: "connected" | "login expired", service = "Acme Cloud") =>
  ({ id, name, kind: "connected", status: "idle", connector: { service, status } }) as unknown as AgentView;
const plain = { id: "p1", name: "Scout", kind: "container", status: "idle" } as unknown as AgentView;
const mk = (list: readonly AgentView[] | Error) => ({
  agents: vi.fn(async () => { if (list instanceof Error) throw list; return list; }),
  connectAgent: vi.fn(async (b: ConnectBody) => view("c9", b.name, "login expired", b.service)),
  signInConnector: vi.fn(async (id: string, _token: string) => view(id, "Acme", "connected")),
  probeConnector: vi.fn(async (id: string) => ({ probe: "ok" as const, agent: view(id, "Acme", "connected") })),
  removeConnector: vi.fn(async (id: string) => ({ id, name: "Acme", kind: "connected", status: "idle" }) as unknown as AgentView),
});
function fill(name = "Acme") {
  fireEvent.change(screen.getByTestId("connect-name"), { target: { value: name } });
  fireEvent.change(screen.getByTestId("connect-service"), { target: { value: " Acme Cloud " } });
  fireEvent.change(screen.getByTestId("connect-endpoint"), { target: { value: "https://agent.example.com/v1" } });
  fireEvent.change(screen.getByTestId("connect-credential"), { target: { value: "sk-secret-123" } });
}

describe("#229 connected agents (web)", () => {
  it("accepts only plain https endpoints", () => {
    expect(parseEndpoint("https://a.example.com/v1")).toBeDefined();
    for (const bad of ["http://a.example.com", "https://u:p@a.example.com", "nope", ""]) expect(parseEndpoint(bad)).toBeUndefined();
  });
  it("asks first, then adds with consent and signs in with the token, which is cleared and never shown", async () => {
    const api = mk([plain]);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("connect-form");
    expect(screen.queryByTestId("connector-card")).toBeNull(); // a container agent is not a connector
    fill();
    const cred = screen.getByTestId("connect-credential") as HTMLInputElement;
    expect(cred.type).toBe("password");
    fireEvent.click(screen.getByTestId("connect-submit"));
    expect(api.connectAgent).not.toHaveBeenCalled(); // nothing is sent until the owner allows the DM
    expect(screen.getByTestId("connector-consent").textContent).toContain("Acme Cloud");
    fireEvent.click(screen.getByTestId("connector-consent-yes"));
    await screen.findByTestId("connect-note");
    expect(api.connectAgent).toHaveBeenCalledWith({ name: "Acme", service: "Acme Cloud", url: "https://agent.example.com/v1", consent: true });
    expect(api.signInConnector).toHaveBeenCalledWith("c9", "sk-secret-123");
    expect(screen.getByTestId("connector-status").textContent).toBe("connected");
    await waitFor(() => expect(cred.value).toBe(""));
    expect(document.body.textContent).not.toContain("sk-secret-123");
  });
  it("the consent still names the agent and service while the sign-in is in flight", async () => {
    const api = mk([]);
    let finish: (v: AgentView) => void = () => {};
    api.signInConnector.mockImplementationOnce(() => new Promise<AgentView>((r) => { finish = r; }));
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("connect-form");
    fill();
    fireEvent.click(screen.getByTestId("connect-submit"));
    fireEvent.click(screen.getByTestId("connector-consent-yes"));
    await waitFor(() => expect(api.signInConnector).toHaveBeenCalled());
    const text = screen.getByTestId("connector-consent").textContent ?? "";
    expect(text).toContain("Acme");
    expect(text).toContain("Acme Cloud");
    finish(view("c9", "Acme", "connected"));
    await screen.findByTestId("connect-note");
    expect(screen.queryByTestId("connector-consent")).toBeNull();
    expect((screen.getByTestId("connect-name") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("connect-service") as HTMLInputElement).value).toBe("");
  });
  it("Cancel on the consent sends nothing and keeps the form", async () => {
    const api = mk([]);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("connect-form");
    fill();
    fireEvent.click(screen.getByTestId("connect-submit"));
    fireEvent.click(screen.getByTestId("connector-consent-no"));
    expect(api.connectAgent).not.toHaveBeenCalled();
    expect((screen.getByTestId("connect-credential") as HTMLInputElement).value).toBe("sk-secret-123");
  });
  it("a failed sign-in keeps the added agent as login expired and lets the owner sign in again", async () => {
    const api = mk([]);
    api.signInConnector.mockRejectedValueOnce(new ApiError(400));
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("connect-form");
    fill();
    fireEvent.click(screen.getByTestId("connect-submit"));
    fireEvent.click(screen.getByTestId("connector-consent-yes"));
    expect((await screen.findByTestId("connect-note")).textContent).toContain("Sign in again");
    expect(screen.getByTestId("connector-status").textContent).toBe("login expired");
    fireEvent.change(screen.getByTestId("connector-signin-token"), { target: { value: "sk-new" } });
    fireEvent.click(screen.getByTestId("connector-signin-submit"));
    await waitFor(() => expect(screen.getByTestId("connector-status").textContent).toBe("connected"));
    expect(api.signInConnector).toHaveBeenLastCalledWith("c9", "sk-new");
    expect(screen.queryByTestId("connector-signin")).toBeNull();
  });
  it("names a taken name plainly", async () => {
    const api = mk([]);
    api.connectAgent.mockRejectedValueOnce(new ApiError(409, "name_taken"));
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("connect-form");
    fill();
    fireEvent.click(screen.getByTestId("connect-submit"));
    fireEvent.click(screen.getByTestId("connector-consent-yes"));
    expect((await screen.findByTestId("connect-note")).textContent).toContain("already exists");
    expect(api.signInConnector).not.toHaveBeenCalled();
  });
  it("blocks http and shows only connected / login expired", async () => {
    render(<ConnectedAgentsSection api={mk([view("c1", "Acme", "connected"), view("c2", "Beta", "login expired", "Beta Labs")])} onSignedOut={() => {}} />);
    await screen.findAllByTestId("connector-card");
    expect(screen.getAllByTestId("connector-status").map((e) => e.textContent)).toEqual(["connected", "login expired"]);
    fireEvent.change(screen.getByTestId("connect-endpoint"), { target: { value: "http://x.example.com" } });
    const err = screen.getByTestId("connect-endpoint-error");
    expect(screen.getByTestId("connect-endpoint")).toHaveAccessibleDescription(err.textContent!);
    expect((screen.getByTestId("connect-submit") as HTMLButtonElement).disabled).toBe(true);
  });
  it("renders nothing when the agents can't be loaded", async () => {
    const { container } = render(<ConnectedAgentsSection api={mk(new Error("down"))} onSignedOut={() => {}} />);
    await waitFor(() => expect(container.innerHTML).toBe(""));
  });
  it("consent names the service for a DM and for a room, and the reply mark is untrusted", () => {
    const yes = vi.fn();
    const { rerender } = render(<ConnectorConsent agentName="Acme" service="Acme Cloud" where={{ kind: "dm" }} onConfirm={yes} onCancel={() => {}} />);
    expect(screen.getByTestId("connector-consent").textContent).toContain("Acme Cloud");
    fireEvent.click(screen.getByTestId("connector-consent-yes")); expect(yes).toHaveBeenCalled();
    rerender(<ConnectorConsent agentName="Acme" service="Acme Cloud" where={{ kind: "room", name: "design" }} onConfirm={yes} onCancel={() => {}} />);
    expect(screen.getByTestId("connector-consent").textContent).toContain("design");
    rerender(<UntrustedReplyMark />);
    expect(screen.getByTestId("connected-untrusted").textContent).toBe("untrusted reply");
  });
  it("speaks zh-CN", async () => {
    setLocale("zh-CN");
    try {
      render(<ConnectedAgentsSection api={mk([view("c1", "Acme", "connected")])} onSignedOut={() => {}} />);
      expect((await screen.findByTestId("connector-status")).textContent).toBe("已连接");
      expect(screen.getByText("服务名称")).toBeTruthy();
    } finally { setLocale("en"); }
  });
});
