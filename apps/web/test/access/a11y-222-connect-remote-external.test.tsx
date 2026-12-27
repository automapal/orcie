// #222 [automapal-orcie-frontend]: a11y pass on ConnectedAgents, RemoteAgents and ExternalAgent. Focus after each action (none may
// fall to the page), Escape, live regions and unique ids, in English and Chinese.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectedAgentsSection } from "../../src/ConnectedAgents";
import { LinkPanel, TokenPanel } from "../../src/ExternalAgent";
import { PeerAgentsPanel, RemoteDmView } from "../../src/RemoteAgents";
import { ApiError, type Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import type { AgentView } from "../../src/contract";

const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
const esc = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
const focused = () => (document.activeElement as HTMLElement | null)?.dataset?.testid;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); cleanup(); act(() => setLocale("en")); localStorage.clear(); });

const view = (id: string, name: string, status: "connected" | "login expired", service = "Acme Cloud") =>
  ({ id, name, kind: "connected", status: "idle", connector: { service, status } }) as unknown as AgentView;
const mk = (list: readonly AgentView[]) => ({
  agents: vi.fn(async () => list),
  connectAgent: vi.fn(async () => view("c9", "New", "login expired")),
  signInConnector: vi.fn(async (id: string) => view(id, "New", "connected")),
  probeConnector: vi.fn(async (id: string) => ({ probe: "ok" as const, agent: view(id, "Acme", "connected") })),
  removeConnector: vi.fn(async (id: string) => ({ id, name: "Acme", kind: "connected", status: "idle" }) as unknown as AgentView),
});
function fill() {
  fireEvent.change(screen.getByTestId("connect-name"), { target: { value: "New" } });
  fireEvent.change(screen.getByTestId("connect-service"), { target: { value: "Acme Cloud" } });
  fireEvent.change(screen.getByTestId("connect-endpoint"), { target: { value: "https://acme.example/agent" } });
  fireEvent.change(screen.getByTestId("connect-credential"), { target: { value: "s3cret" } });
}
const card = (id: string) => document.querySelector<HTMLElement>(`[data-testid="connector-card"][data-id="${id}"]`)!;

describe.each(["en", "zh-CN"] as const)("#222 connected agents (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });

  it("Connect → Allow: focus starts the next one at the name; Escape on the consent goes back to Connect", async () => {
    const api = mk([]);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("connector-list");
    expect(screen.getByTestId("connector-list").getAttribute("aria-label")).toBe(t("connected.title"));
    fill();
    press(screen.getByTestId("connect-submit"));
    const dialog = screen.getByRole("alertdialog");
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toBe(t("connected.consent.title"));
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)).toBeTruthy();
    esc();
    await flush();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(focused()).toBe("connect-submit");
    press(screen.getByTestId("connect-submit"));
    press(screen.getByTestId("connector-consent-yes"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await flush();
    expect(focused()).toBe("connect-name");
    expect(api.signInConnector).toHaveBeenCalledWith("c9", "s3cret");
  });

  it("a taken name puts focus on the name; added but not signed in, on the new card's sign-in", async () => {
    const api = mk([]);
    api.connectAgent.mockRejectedValueOnce(new ApiError(409, "name_taken"));
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findByTestId("connector-list");
    fill();
    press(screen.getByTestId("connect-submit"));
    press(screen.getByTestId("connector-consent-yes"));
    await waitFor(() => expect(screen.getByTestId("connect-note").getAttribute("role")).toBe("alert"));
    await flush();
    expect(focused()).toBe("connect-name");
    fireEvent.change(screen.getByTestId("connect-credential"), { target: { value: "s3cret" } });
    api.signInConnector.mockRejectedValueOnce(new ApiError(502));
    press(screen.getByTestId("connect-submit"));
    press(screen.getByTestId("connector-consent-yes"));
    await waitFor(() => expect(card("c9")).toBeTruthy());
    await flush();
    expect(document.activeElement).toBe(card("c9").querySelector('[data-testid="connector-signin-token"]'));
  });

  it("sign in again: success goes to that card's Check, a refusal back to the emptied field", async () => {
    const api = mk([view("c1", "Acme", "connected"), view("c2", "Beta", "login expired")]);
    api.signInConnector.mockRejectedValueOnce(new ApiError(500));
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findAllByTestId("connector-card");
    const token = () => card("c2").querySelector<HTMLInputElement>('[data-testid="connector-signin-token"]')!;
    fireEvent.change(token(), { target: { value: "x" } });
    press(card("c2").querySelector<HTMLElement>('[data-testid="connector-signin-submit"]')!);
    await screen.findByTestId("connector-signin-error");
    await flush();
    expect(document.activeElement).toBe(token());
    fireEvent.change(token(), { target: { value: "y" } });
    press(card("c2").querySelector<HTMLElement>('[data-testid="connector-signin-submit"]')!);
    await waitFor(() => expect(card("c2").querySelector('[data-testid="connector-signin"]')).toBeNull());
    await flush();
    expect(document.activeElement).toBe(card("c2").querySelector('[data-testid="connector-check"]'));
  });

  it("Check keeps focus on Check; Disconnect goes to the list, a refused one back to Disconnect", async () => {
    const api = mk([view("c1", "Acme", "connected"), view("c2", "Beta", "connected")]);
    render(<ConnectedAgentsSection api={api} onSignedOut={() => {}} />);
    await screen.findAllByTestId("connector-card");
    const check = card("c2").querySelector<HTMLElement>('[data-testid="connector-check"]')!;
    press(check);
    await screen.findByTestId("connector-card-note");
    await flush();
    expect(document.activeElement).toBe(card("c2").querySelector('[data-testid="connector-check"]'));
    api.removeConnector.mockRejectedValueOnce(new ApiError(500));
    press(card("c1").querySelector<HTMLElement>('[data-testid="connector-remove"]')!);
    press(card("c1").querySelector<HTMLElement>('[data-testid="connector-remove-yes"]')!);
    await waitFor(() => expect(card("c1").querySelector('[data-testid="connector-card-note"]')?.getAttribute("role")).toBe("alert"));
    await flush();
    expect(document.activeElement).toBe(card("c1").querySelector('[data-testid="connector-remove-yes"]'));
    press(card("c1").querySelector<HTMLElement>('[data-testid="connector-remove-yes"]')!);
    await waitFor(() => expect(screen.getAllByTestId("connector-card")).toHaveLength(1));
    await flush();
    expect(focused()).toBe("connector-list");
  });

  it("loading is announced and two sections share no ids", async () => {
    const api = { ...mk([]), agents: vi.fn(() => new Promise<readonly AgentView[]>(() => {})) };
    render(<><ConnectedAgentsSection api={api} onSignedOut={() => {}} /><ConnectedAgentsSection api={mk([])} onSignedOut={() => {}} /></>);
    expect(screen.getAllByTestId("connector-loading")[0]!.getAttribute("role")).toBe("status");
    await screen.findByTestId("connector-list");
    const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const cred of screen.getAllByTestId("connect-credential"))
      expect(document.getElementById(cred.getAttribute("aria-describedby")!)?.textContent).toBe(t("connected.credential.once"));
  });
});

const REX = { ref: "r_AbC123", name: "Rex", role: "Researcher" };
const remoteApi = (o: Partial<Record<string, unknown>> = {}) => ({
  remoteDm: vi.fn(async () => ({ messages: [] })),
  sendRemoteDm: vi.fn(async () => ({})),
  peerAgents: vi.fn(async () => ({ agents: [REX], stale: false })),
  ...o,
}) as unknown as Api;

describe.each(["en", "zh-CN"] as const)("#222 remote agents (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });

  it("Escape in the DM closes it and focus goes back to that agent's Message", async () => {
    render(<PeerAgentsPanel api={remoteApi()} peer={{ id: "peer_1", name: "Studio Mac" }} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    press(await screen.findByTestId("peer-agent-message"));
    await screen.findByTestId("remote-dm-empty");
    screen.getByTestId("remote-dm-text").focus();
    esc();
    await flush();
    expect(screen.queryByTestId("remote-dm")).toBeNull();
    expect(focused()).toBe("peer-agent-message");
  });

  it("loading is announced; too big is the box's description", async () => {
    const close = vi.fn();
    render(<RemoteDmView api={remoteApi({ remoteDm: vi.fn(() => new Promise(() => {})) })} peerId="peer_1" agent={REX} onClose={close} onSignedOut={vi.fn()} />);
    expect(screen.getByTestId("remote-dm-loading").getAttribute("role")).toBe("status");
    const box = screen.getByTestId("remote-dm-text");
    expect(box.getAttribute("aria-describedby")).toBeNull();
    fireEvent.change(box, { target: { value: "x".repeat(70_000) } });
    expect(document.getElementById(box.getAttribute("aria-describedby")!)).toBe(screen.getByTestId("remote-dm-too-big"));
  });

  it("the peer list's loading is announced", () => {
    render(<PeerAgentsPanel api={remoteApi({ peerAgents: vi.fn(() => new Promise(() => {})) })} peer={{ id: "peer_1", name: "Studio Mac" }} onClose={vi.fn()} onSignedOut={vi.fn()} />);
    expect(screen.getByTestId("peer-agents-loading").getAttribute("role")).toBe("status");
  });
});

describe.each(["en", "zh-CN"] as const)("#222 external agent panels (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });
  const issue = () => vi.fn(async () => ({ code: "K7QM-2XPD", expiresAt: new Date(Date.now() + 600_000).toISOString() }));
  const status = vi.fn(async () => ({ pending: false, linked: false }));

  it("one quiet live line says waiting (no clock in it), and the countdown has no aria-label", async () => {
    render(<LinkPanel name="laptop" endpoint="http://10.0.0.2:7790/x/v1" issue={issue()} status={status} onClose={() => undefined} />);
    await screen.findByTestId("link-command");
    expect(screen.getByTestId("link-announce").getAttribute("role")).toBe("status");
    expect(screen.getByTestId("link-announce").textContent).toBe(t("ext.link.waitingSr"));
    expect(screen.getByTestId("link-status").getAttribute("role")).toBeNull();
    expect(screen.getByTestId("link-countdown").getAttribute("aria-label")).toBeNull();
    expect(screen.getAllByRole("status").every((s) => !/\d:\d\d/.test(s.textContent ?? ""))).toBe(true);
  });

  it("New code (after it ran out) puts focus on the new Copy; Copy is announced; Escape closes", async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    const m = issue();
    render(<LinkPanel name="laptop" endpoint="http://10.0.0.2:7790/x/v1" issue={m} status={status} onClose={close} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(601_000); });
    expect(screen.getByTestId("link-announce").textContent).toBe(t("ext.link.expired"));
    await act(async () => { press(screen.getByTestId("link-new")); await vi.advanceTimersByTimeAsync(0); });
    expect(focused()).toBe("link-copy");
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
    await act(async () => { press(screen.getByTestId("link-copy")); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByTestId("link-copy-status").textContent).toBe(t("common.copied"));
    esc();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("a refused new code puts focus on Done", async () => {
    vi.useFakeTimers();
    const m = issue();
    render(<LinkPanel name="laptop" endpoint="http://10.0.0.2:7790/x/v1" issue={m} status={status} onClose={() => undefined} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(601_000); });
    m.mockRejectedValueOnce(new ApiError(500));
    await act(async () => { press(screen.getByTestId("link-new")); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByTestId("link-error")).toBeTruthy();
    expect(focused()).toBe("link-done");
  });

  it("the token panel stays open on Escape (the token shows once); Copy is announced", async () => {
    const close = vi.fn();
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
    render(<TokenPanel name="laptop" token={"xt_" + "A".repeat(43)} endpoint={null} onClose={close} />);
    expect(focused()).toBe("external-token-done");
    esc();
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByTestId("external-token-panel")).toBeTruthy();
    press(screen.getByTestId("external-token-copy"));
    await waitFor(() => expect(screen.getByTestId("external-token-copy-status").textContent).toBe(t("common.copied")));
  });
});
