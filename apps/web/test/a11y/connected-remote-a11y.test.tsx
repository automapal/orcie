// #329 [automapal-orcie-fe-2]: a11y pass on ConnectedAgents.tsx and RemoteAgents.tsx, the same checks as #1126. Busy buttons stay
// focusable (aria-disabled) and send once; Escape is handled once and never while busy; repeated buttons say which card or agent.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectedAgentsSection, ConnectorConsent } from "../../src/ConnectedAgents";
import { PeerAgentsPanel, RemoteDmView } from "../../src/RemoteAgents";
import type { Api } from "../../src/api";
import type { AgentView } from "../../src/contract";

afterEach(() => cleanup());

const view = (id: string, name: string, status: "connected" | "login expired", service = "Acme Cloud") =>
  ({ id, name, kind: "connected", status: "idle", connector: { service, status } }) as unknown as AgentView;
function pending<T>() { let done: (v: T) => void = () => {}; let fail: (e: unknown) => void = () => {}; const p = new Promise<T>((r, j) => { done = r; fail = j; }); return { p, done, fail }; }
const connApi = (list: readonly AgentView[]) => ({
  agents: vi.fn(async () => list),
  connectAgent: vi.fn(async () => view("c9", "Acme", "login expired")),
  signInConnector: vi.fn(async (id: string) => view(id, "Acme", "connected")),
  probeConnector: vi.fn(async (id: string) => ({ probe: "ok" as const, agent: view(id, "Acme", "connected") })),
  removeConnector: vi.fn(async (id: string) => view(id, "Acme", "connected")),
});
const busyNotDisabled = (el: HTMLElement) => { expect((el as HTMLButtonElement).disabled).toBe(false); expect(el.getAttribute("aria-disabled")).toBe("true"); };

describe("#329 ConnectorConsent", () => {
  it("Allow stays focusable while it waits, a second press sends nothing, Escape and Cancel close nothing, and a failure keeps focus", async () => {
    const wait = pending<void>();
    const yes = vi.fn(() => wait.p), no = vi.fn();
    render(<ConnectorConsent agentName="Acme" service="Acme Cloud" where={{ kind: "dm" }} onConfirm={yes} onCancel={no} />);
    const allow = screen.getByTestId("connector-consent-yes");
    allow.focus();
    fireEvent.click(allow);
    busyNotDisabled(allow);
    busyNotDisabled(screen.getByTestId("connector-consent-no"));
    expect(document.activeElement).toBe(allow);
    fireEvent.click(allow);
    fireEvent.click(screen.getByTestId("connector-consent-no"));
    fireEvent.keyDown(allow, { key: "Escape" });
    expect(yes).toHaveBeenCalledTimes(1);
    expect(no).not.toHaveBeenCalled();
    await act(async () => { wait.fail(new Error("down")); await wait.p.catch(() => {}); });
    await screen.findByTestId("connector-consent-error");
    expect(document.activeElement).toBe(allow);
    expect(allow.getAttribute("aria-disabled")).toBeNull();
  });
  it("an Escape already handled inside does not cancel it", () => {
    const no = vi.fn();
    render(<ConnectorConsent agentName="Acme" service="Acme Cloud" where={{ kind: "dm" }} onConfirm={() => {}} onCancel={no} />);
    const cancel = screen.getByTestId("connector-consent-no");
    cancel.addEventListener("keydown", (e) => e.preventDefault());
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(no).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId("connector-consent-yes"), { key: "Escape" });
    expect(no).toHaveBeenCalledTimes(1);
  });
});

describe("#329 connector cards", () => {
  it("each card's buttons say which card they act on", async () => {
    render(<ConnectedAgentsSection api={connApi([view("c1", "Acme", "connected"), view("c2", "Beta", "login expired", "Beta Labs")])} onSignedOut={() => {}} />);
    const checks = await screen.findAllByTestId("connector-check");
    expect(checks[0]).toHaveAccessibleDescription(expect.stringContaining("Acme"));
    expect(checks[1]).toHaveAccessibleDescription(expect.stringContaining("Beta Labs"));
    expect(screen.getAllByTestId("connector-remove")[1]).toHaveAccessibleDescription(expect.stringContaining("Beta"));
    // #276 [automapal-orcie-frontend]: the name now says the agent too (a list of buttons reads names only), and still starts
    // with the visible verb (it was the plain verb).
    expect(checks[0]).toHaveAccessibleName("Check connection for Acme");
    expect(checks[1]).toHaveAccessibleName(expect.stringMatching(new RegExp(`^${checks[1]!.textContent!}`)));
  });
  it("Check stays focusable while it runs and probes once", async () => {
    const api = connApi([view("c1", "Acme", "connected")]);
    const wait = pending<{ probe: "ok"; agent: AgentView }>();
    api.probeConnector.mockImplementationOnce(() => wait.p);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    const check = await screen.findByTestId("connector-check");
    check.focus();
    fireEvent.click(check);
    busyNotDisabled(check);
    busyNotDisabled(screen.getByTestId("connector-remove"));
    fireEvent.click(check);
    fireEvent.click(screen.getByTestId("connector-remove"));
    expect(api.probeConnector).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("connector-remove-confirm")).toBeNull();
    await act(async () => { wait.done({ probe: "ok", agent: view("c1", "Acme", "connected") }); await wait.p; });
    await screen.findByTestId("connector-card-note");
    expect(document.activeElement).toBe(screen.getByTestId("connector-check"));
  });
  it("Disconnect stays focusable while it runs, removes once, and Escape and Cancel do nothing meanwhile", async () => {
    const api = connApi([view("c1", "Acme", "connected")]);
    const wait = pending<AgentView>();
    api.removeConnector.mockImplementationOnce(() => wait.p);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("connector-remove"));
    const yes = screen.getByTestId("connector-remove-yes");
    yes.focus();
    fireEvent.click(yes);
    busyNotDisabled(yes);
    busyNotDisabled(screen.getByTestId("connector-remove-no"));
    fireEvent.click(yes);
    fireEvent.click(screen.getByTestId("connector-remove-no"));
    fireEvent.keyDown(yes, { key: "Escape" });
    expect(api.removeConnector).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("connector-remove-confirm")).toBeTruthy();
    expect(document.activeElement).toBe(yes);
    await act(async () => { wait.fail(new Error("down")); await wait.p.catch(() => {}); });
    await screen.findByTestId("connector-card-note");
    expect(document.activeElement).toBe(screen.getByTestId("connector-remove-yes"));
  });
  it("sign in again keeps the field and button focusable while it runs and sends once", async () => {
    const api = connApi([view("c2", "Beta", "login expired")]);
    const wait = pending<AgentView>();
    api.signInConnector.mockImplementationOnce(() => wait.p);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    const field = await screen.findByTestId("connector-signin-token") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "sk-new" } });
    field.focus();
    fireEvent.submit(screen.getByTestId("connector-signin"));
    expect(field.disabled).toBe(false);
    expect(field.readOnly).toBe(true);
    busyNotDisabled(screen.getByTestId("connector-signin-submit"));
    fireEvent.submit(screen.getByTestId("connector-signin"));
    expect(api.signInConnector).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field);
    await act(async () => { wait.fail(new Error("down")); await wait.p.catch(() => {}); });
    await screen.findByTestId("connector-signin-error");
    expect(document.activeElement).toBe(screen.getByTestId("connector-signin-token"));
    expect((screen.getByTestId("connector-signin-submit") as HTMLButtonElement).disabled).toBe(true); // emptied: nothing to send
  });
});

const REX = { ref: "r_AbC123", name: "Rex", role: "Researcher" };
const IVY = { ref: "r_Ivy456", name: "Ivy", role: "" };
const remoteApi = () => ({
  peerAgents: vi.fn(async () => ({ agents: [REX, IVY], stale: false })),
  remoteDm: vi.fn(async () => ({ messages: [] })),
  sendRemoteDm: vi.fn(async () => ({})),
});

describe("#329 remote agents", () => {
  it("Send stays focusable while sending and sends once", async () => {
    const api = remoteApi();
    const wait = pending<{ dmId?: string }>();
    api.sendRemoteDm.mockImplementationOnce(() => wait.p);
    render(<RemoteDmView api={api as unknown as Api} peerId="peer_1" agent={REX} onClose={() => {}} onSignedOut={() => {}} />);
    await screen.findByTestId("remote-dm-empty");
    fireEvent.change(screen.getByTestId("remote-dm-text"), { target: { value: "hello" } });
    const send = screen.getByTestId("remote-dm-send");
    send.focus();
    fireEvent.click(send);
    busyNotDisabled(send);
    expect(document.activeElement).toBe(send);
    fireEvent.click(send);
    expect(api.sendRemoteDm).toHaveBeenCalledTimes(1);
    await act(async () => { wait.done({}); await wait.p; });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("remote-dm-text")));
    expect((screen.getByTestId("remote-dm-send") as HTMLButtonElement).disabled).toBe(true); // emptied
  });
  it("each Message says which agent, Escape in the DM goes back to the list, and Escape on the list closes it", async () => {
    const api = remoteApi();
    const close = vi.fn();
    render(<PeerAgentsPanel api={api as unknown as Api} peer={{ id: "peer_1", name: "Studio Mac" }} onClose={close} onSignedOut={() => {}} />);
    const msgs = await screen.findAllByTestId("peer-agent-message");
    expect(msgs[0]).toHaveAccessibleDescription(expect.stringContaining("Rex"));
    expect(msgs[1]).toHaveAccessibleDescription(expect.stringContaining("Ivy"));
    fireEvent.click(msgs[1]!);
    fireEvent.keyDown(await screen.findByTestId("remote-dm-text"), { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByTestId("peer-agent-message")[1]));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });
});
