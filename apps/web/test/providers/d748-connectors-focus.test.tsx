// #748: keyboard focus after a connector button hides itself, and row context for repeated button names (en + zh-CN).
// [automapal-orcie-fe-3]
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = (name: string, extra: object = {}) => ({ name, transport: "http", host: `${name}.example.com`, envNames: [], headerNames: ["Authorization"], source: { kind: "user" }, ...extra });
const tool = (name: string) => ({ name, description: `${name} does things` });
const conn = (name: string, tools: object[]) => ({ name, host: `${name}.example.com`, headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools, refreshedAt: "2026-12-22T10:00:00Z" });
const vault = { entries: [{ id: "v_entry00001", service: "linear", account: "me@x", grantedTo: [], kind: "login" }] };
const agents = { agents: [{ id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] };

function fakeApi(handler: (method: string, url: string, body?: string) => Response | undefined) {
  return new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json(vault);
    return handler(method, u, init?.body ? String(init.body) : undefined) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
/** A keyboard press: the button has focus, then activates. */
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const rowOf = (testid: string, name: string) => screen.getAllByTestId(testid).find((r) => r.getAttribute("data-name") === name)!;
const nameOf = (button: HTMLElement) => document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent;
afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#748 connectors focus (%s)", (locale) => {
  it("agent section: Change secrets, Cancel, Connect and Save move focus to a control that is shown", async () => {
    act(() => setLocale(locale));
    const api = fakeApi((m) => {
      if (m === "GET") return json({ servers: [server("linear"), server("gh")], connectors: [conn("linear", [tool("a")]), conn("gh", [tool("b")])] });
      if (m === "POST") return json({ ...conn("linear", [tool("a")]), dropped: [] });
      if (m === "PUT") return json({ connectors: [{ server: "linear", tools: ["a"] }] });
      return undefined;
    });
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    await screen.findAllByTestId("connector");
    const row = () => rowOf("connector", "linear");

    // Repeated names say which row they belong to.
    const refreshes = screen.getAllByTestId("connector-refresh");
    expect(refreshes.map(nameOf)).toEqual(["linear", "gh"]);
    expect(screen.getAllByTestId("connector-remap").map(nameOf)).toEqual(["linear", "gh"]);
    expect(new Set(refreshes.map((b) => b.getAttribute("aria-describedby"))).size).toBe(2);

    press(within(row()).getByTestId("connector-remap"));
    await waitFor(() => expect(document.activeElement).toBe(within(row()).getAllByTestId("connector-entry")[0]));
    expect(nameOf(within(row()).getByTestId("connector-connect"))).toBe("linear");

    press(within(row()).getByTestId("connector-remap-cancel"));
    await waitFor(() => expect(document.activeElement).toBe(within(row()).getByTestId("connector-remap")));

    press(within(row()).getByTestId("connector-remap"));
    press(within(row()).getByTestId("connector-connect"));
    await waitFor(() => expect(document.activeElement).toBe(within(row()).getByTestId("connector-refresh")));

    fireEvent.click(within(row()).getByTestId("connector-tool-pick"));
    press(screen.getByTestId("connectors-save"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-saved")));
    expect(screen.queryByTestId("connectors-save")).toBeNull();
  });

  it("a header_unmapped answer to Refresh moves focus to the first secret to pick", async () => {
    act(() => setLocale(locale));
    const api = fakeApi((m) => {
      if (m === "GET") return json({ servers: [server("linear")], connectors: [conn("linear", [tool("a")])] });
      if (m === "POST") return json({ error: "x", code: "header_unmapped", headers: ["Authorization"] }, 409);
      return undefined;
    });
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    press(await screen.findByTestId("connector-refresh"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByTestId("connector-entry")[0]));
  });

  it("settings: Remove opens the confirm on Cancel, Cancel goes back, Remove and Forget land on the note", async () => {
    act(() => setLocale(locale));
    const api = fakeApi((m, u, body) => {
      if (u === "/api/agents") return json(agents);
      if (m === "DELETE") return new Response(null, { status: 204 });
      if (u === "/api/local/mcp") return json({ servers: [], connectors: [conn("linear", [tool("a")]), conn("gh", [tool("b")])] });
      if (u === "/api/local/mcp?agentId=a1") return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["a"] }, { server: "gh", tools: ["b"] }] });
      if (m === "PUT") return json(JSON.parse(body!));
      return undefined;
    });
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getAllByTestId("connectors-settings-remove")).toHaveLength(2));
    expect(screen.getAllByTestId("connectors-settings-remove").map(nameOf)).toEqual(["linear", "gh"]);
    expect(screen.getAllByTestId("connectors-settings-forget").map(nameOf)).toEqual(["linear", "gh"]);
    const row = () => rowOf("connectors-settings-row", "linear");

    press(within(row()).getByTestId("connectors-settings-remove"));
    await waitFor(() => expect(document.activeElement).toBe(within(row()).getByTestId("connectors-settings-confirm-no")));
    expect(nameOf(within(row()).getByTestId("connectors-settings-confirm-yes"))).toBe("linear");
    press(within(row()).getByTestId("connectors-settings-confirm-no"));
    await waitFor(() => expect(document.activeElement).toBe(within(row()).getByTestId("connectors-settings-remove")));

    press(within(row()).getByTestId("connectors-settings-forget"));
    await waitFor(() => expect(document.activeElement).toBe(within(row()).getByTestId("connectors-settings-forget-no")));
    press(within(row()).getByTestId("connectors-settings-forget-no"));
    await waitFor(() => expect(document.activeElement).toBe(within(row()).getByTestId("connectors-settings-forget")));

    press(within(row()).getByTestId("connectors-settings-remove"));
    press(within(row()).getByTestId("connectors-settings-confirm-yes"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-note")));

    press(within(rowOf("connectors-settings-row", "gh")).getByTestId("connectors-settings-forget"));
    press(within(rowOf("connectors-settings-row", "gh")).getByTestId("connectors-settings-forget-yes"));
    await waitFor(() => expect(screen.getByTestId("connectors-settings-note").textContent).toContain("gh"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-settings-note")));
  });
});
