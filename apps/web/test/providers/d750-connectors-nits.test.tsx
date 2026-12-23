// #750: long tool descriptions have a More/Less toggle instead of a one-line clip; "Tools: n · 1 h ago" has a separator (en + zh-CN).
// [automapal-orcie-fe-3]
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const LONG = `${"Searches the issue tracker by title, label and assignee, ".repeat(4)}and returns the matching issues.`;
const server = { name: "linear", transport: "http", host: "linear.example.com", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } };
const conn = {
  name: "linear", host: "linear.example.com", headers: { Authorization: { entry: "v_entry00001", bearer: true } },
  tools: [{ name: "search", description: LONG }, { name: "get", description: "Gets one issue." }], refreshedAt: new Date(Date.now() - 3_600_000).toISOString(),
};
const agents = { agents: [{ id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] };

function fakeApi(handler: (url: string) => Response | undefined) {
  return new Api({ fetch: (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json({ entries: [{ id: "v_entry00001", service: "linear", account: "me@x", grantedTo: [], kind: "login" }] });
    return handler(u) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
afterEach(() => { act(() => setLocale("en")); });

describe.each([["en", "More", "Less", "Tools: 2 · "], ["zh-CN", "展开", "收起", "工具：2 个 · "]] as const)("#750 connectors nits (%s)", (locale, more, less, refreshed) => {
  it("agent section: a long description opens and closes with a toggle; a short one shows in full; the count and time are separated", async () => {
    act(() => setLocale(locale));
    const api = fakeApi(() => json({ servers: [server], connectors: [conn] }));
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    const tools = await screen.findAllByTestId("connector-tool");
    expect(screen.getByTestId("connector-refreshed").textContent).toMatch(new RegExp(`^${refreshed}\\S`));

    const [long, short] = tools.map((t) => within(t).getByTestId("connector-tool-desc"));
    expect(short!.textContent).toBe("Gets one issue.");
    expect(within(tools[1]!).queryByTestId("connector-tool-desc-more")).toBeNull();

    const toggle = within(long!).getByTestId("connector-tool-desc-more");
    expect(toggle.textContent).toBe(more);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-describedby")!)?.textContent).toBe("search");
    const text = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(text.textContent).toMatch(/…$/);
    expect(text.textContent!.length).toBeLessThan(LONG.length);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe(less);
    expect(text.textContent).toBe(LONG);
    fireEvent.click(toggle);
    expect(text.textContent).toMatch(/…$/);
  });

  it("settings: the count and refresh time are separated", async () => {
    act(() => setLocale(locale));
    const api = fakeApi((u) => u === "/api/agents" ? json(agents) : u === "/api/local/mcp" ? json({ servers: [], connectors: [conn] }) : json({ servers: [], connectors: [], picked: [] }));
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    const row = await screen.findByTestId("connectors-settings-row");
    await waitFor(() => expect(row.textContent).toContain(refreshed));
  });
});
