import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ConnectedAgentsSection, ConnectorConsent, UntrustedReplyMark, parseEndpoint, type ConnectorView } from "../src/ConnectedAgents";
import { setLocale } from "../src/i18n";

const card: ConnectorView = { id: "c1", name: "Acme", host: "agent.example.com", status: "connected" };
const mk = (list: ConnectorView[] | undefined) => ({ connectors: vi.fn(async () => list), connectAgent: vi.fn(async (b: { name: string }) => ({ ...card, name: b.name })) });

describe("#229 connected agents (web)", () => {
  it("accepts only plain https endpoints", () => {
    expect(parseEndpoint("https://a.example.com/v1")).toBeDefined();
    for (const bad of ["http://a.example.com", "https://u:p@a.example.com", "nope", ""]) expect(parseEndpoint(bad)).toBeUndefined();
  });
  it("submits name, endpoint and credential, then clears the credential and never shows it", async () => {
    const api = mk([]);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("connect-form");
    fireEvent.change(screen.getByTestId("connect-name"), { target: { value: "Acme" } });
    fireEvent.change(screen.getByTestId("connect-endpoint"), { target: { value: "https://agent.example.com/v1" } });
    const cred = screen.getByTestId("connect-credential") as HTMLInputElement;
    expect(cred.type).toBe("password");
    fireEvent.change(cred, { target: { value: "sk-secret-123" } });
    fireEvent.click(screen.getByTestId("connect-submit"));
    expect(api.connectAgent).not.toHaveBeenCalled(); // slice 2: nothing is sent until the owner allows the DM
    expect(screen.getByTestId("connector-consent").textContent).toContain("agent.example.com");
    fireEvent.click(screen.getByTestId("connector-consent-yes"));
    await screen.findByTestId("connector-card");
    expect(api.connectAgent).toHaveBeenCalledWith({ name: "Acme", endpoint: "https://agent.example.com/v1", credential: "sk-secret-123", consent: { dm: true } });
    await waitFor(() => expect(cred.value).toBe(""));
    expect(document.body.textContent).not.toContain("sk-secret-123");
  });
  it("blocks http and shows only connected / login expired", async () => {
    const api = mk([card, { ...card, id: "c2", status: "login_expired" }]);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findAllByTestId("connector-card");
    expect(screen.getAllByTestId("connector-status").map((e) => e.textContent)).toEqual(["connected", "login expired"]);
    fireEvent.change(screen.getByTestId("connect-endpoint"), { target: { value: "http://x.example.com" } });
    expect(screen.getByTestId("connect-endpoint-error")).toBeTruthy();
    expect((screen.getByTestId("connect-submit") as HTMLButtonElement).disabled).toBe(true);
  });
  it("renders nothing when the server does not serve connectors", async () => {
    const { container } = render(<ConnectedAgentsSection api={mk(undefined)} onSignedOut={() => {}} />);
    await waitFor(() => expect(container.innerHTML).toBe(""));
  });
  it("consent names the host for a DM and for a room, and the reply mark is untrusted", () => {
    const yes = vi.fn();
    const { rerender } = render(<ConnectorConsent agentName="Acme" host="agent.example.com" where={{ kind: "dm" }} onConfirm={yes} onCancel={() => {}} />);
    expect(screen.getByTestId("connector-consent").textContent).toContain("agent.example.com");
    fireEvent.click(screen.getByTestId("connector-consent-yes")); expect(yes).toHaveBeenCalled();
    rerender(<ConnectorConsent agentName="Acme" host="agent.example.com" where={{ kind: "room", name: "design" }} onConfirm={yes} onCancel={() => {}} />);
    expect(screen.getByTestId("connector-consent").textContent).toContain("design");
    rerender(<UntrustedReplyMark />);
    expect(screen.getByTestId("connected-untrusted").textContent).toBe("untrusted reply");
  });
  it("speaks zh-CN", async () => {
    setLocale("zh-CN");
    try {
      render(<ConnectedAgentsSection api={mk([card])} onSignedOut={() => {}} />);
      expect((await screen.findByTestId("connector-status")).textContent).toBe("已连接");
    } finally { setLocale("en"); }
  });
});
