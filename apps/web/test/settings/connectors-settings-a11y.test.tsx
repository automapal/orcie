// Settings → Connectors a11y: Escape closes each confirm and gives focus back, busy buttons keep focus (aria-disabled) and
// don't run twice, and the loading lines are announced (en + zh-CN). [automapal-orcie-fe-2]
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const conn = (name: string) => ({ name, host: `${name}.example.com`, headers: {}, tools: [{ name: "a", description: "a" }], refreshedAt: "2026-12-22T10:00:00Z" });
const agents = { agents: [{ id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] };

function fakeApi(handler: (method: string, url: string, body?: string) => Response | Promise<Response | undefined> | undefined) {
  return new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    return (await handler(method, u, init?.body ? String(init.body) : undefined)) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const esc = () => fireEvent.keyDown(document.activeElement!, { key: "Escape" });
afterEach(() => { act(() => setLocale("en")); });

/** A server whose PUT and DELETE wait until `release()` is called, so the busy state can be looked at. */
function slowApi() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const calls = { put: 0, del: 0 };
  let gone = false;
  const api = fakeApi(async (m, u, body) => {
    if (u === "/api/agents") return json(agents);
    if (u === "/api/local/mcp") return json({ servers: [], connectors: gone ? [] : [conn("linear")] });
    if (u === "/api/local/mcp?agentId=a1") return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["a"] }] });
    if (m === "PUT") { calls.put++; await gate; return json(JSON.parse(body!)); }
    if (m === "DELETE") { calls.del++; await gate; gone = true; return new Response(null, { status: 204 }); }
    return undefined;
  });
  return { api, calls, release: () => release() };
}

describe.each(["en", "zh-CN"] as const)("Settings → Connectors a11y (%s)", (locale) => {
  it("Escape closes the Remove and the Forget confirm and gives focus back to the button that opened it", async () => {
    act(() => setLocale(locale));
    const { api } = slowApi();
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    press(await screen.findByTestId("connectors-settings-remove"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-confirm-no")));
    esc();
    expect(screen.queryByTestId("connectors-settings-confirm")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-remove")));

    press(screen.getByTestId("connectors-settings-forget"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-forget-no")));
    esc();
    expect(screen.queryByTestId("connectors-settings-forget-confirm")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-forget")));
  });

  it("Remove: the busy button keeps focus, a second press and Escape do nothing, then focus lands on the note", async () => {
    act(() => setLocale(locale));
    const { api, calls, release } = slowApi();
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    press(await screen.findByTestId("connectors-settings-remove"));
    const yes = await screen.findByTestId("connectors-settings-confirm-yes");
    press(yes);
    await waitFor(() => expect(yes.getAttribute("aria-disabled")).toBe("true"));
    expect(yes.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(yes);
    expect(screen.getByTestId("connectors-settings-confirm-no").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(yes);
    esc();
    fireEvent.click(screen.getByTestId("connectors-settings-confirm-no"));
    expect(screen.getByTestId("connectors-settings-confirm")).toBeTruthy();
    expect(calls.put).toBe(1);
    await act(async () => { release(); });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-note")));
    expect(screen.getByTestId("connectors-settings-note").getAttribute("role")).toBe("status");
    expect(calls.put).toBe(1);
  });

  it("Forget: the busy button keeps focus and sends one request; focus lands on the note", async () => {
    act(() => setLocale(locale));
    const { api, calls, release } = slowApi();
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    press(await screen.findByTestId("connectors-settings-forget"));
    const yes = await screen.findByTestId("connectors-settings-forget-yes");
    press(yes);
    await waitFor(() => expect(yes.getAttribute("aria-disabled")).toBe("true"));
    expect(document.activeElement).toBe(yes);
    fireEvent.click(yes);
    esc();
    expect(screen.getByTestId("connectors-settings-forget-confirm")).toBeTruthy();
    expect(calls.del).toBe(1);
    await act(async () => { release(); });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-note")));
    expect(screen.getByTestId("connectors-settings-none")).toBeTruthy();
    expect(calls.del).toBe(1);
  });

  it("the page and the Used by line say they are loading as a status", async () => {
    act(() => setLocale(locale));
    let releaseAgents!: () => void;
    const agentsGate = new Promise<void>((r) => { releaseAgents = r; });
    let releaseList!: () => void;
    const listGate = new Promise<void>((r) => { releaseList = r; });
    const api = fakeApi(async (_m, u) => {
      if (u === "/api/local/mcp") { await listGate; return json({ servers: [], connectors: [conn("linear")] }); }
      if (u === "/api/agents") return json(agents);
      if (u === "/api/local/mcp?agentId=a1") { await agentsGate; return json({ servers: [], connectors: [], picked: [] }); }
      return undefined;
    });
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    // #1440: the installed plugins block below has its own loading status; this one is the connectors list's.
    expect(screen.getAllByRole("status").find((el) => !el.closest("[data-testid=\"plugins-installed\"]"))?.textContent).toBeTruthy();
    await act(async () => { releaseList(); });
    const row = await screen.findByTestId("connectors-settings-row");
    // The rows show before the agents' picks are read; until then Used by is a loading status and there are no buttons.
    expect(within(row).getByTestId("connectors-settings-users").getAttribute("role")).toBe("status");
    expect(within(row).queryByTestId("connectors-settings-forget")).toBeNull();
    await act(async () => { releaseAgents(); });
    await waitFor(() => expect(within(row).getByTestId("connectors-settings-users").getAttribute("role")).toBeNull());
  });
});
