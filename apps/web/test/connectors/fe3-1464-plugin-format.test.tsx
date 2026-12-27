// #1464 [automapal-orcie-fe-3]: Settings → Plugins has one "Add a plugin by address" entry. Its form starts with a format choice
// (MCP / OpenAPI, a labelled radio group, each choice described by a hint); switching shows the other form with focus on the
// checked choice, Cancel/Escape goes back to the entry, and once an OpenAPI spec is read the choice is gone.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const row = { name: "linear", host: "mcp.linear.app", headers: {}, tools: [{ name: "search" }], refreshedAt: "2026-12-22T10:00:00Z", source: "config" };
const parsed = {
  title: "Pets", version: "1", specHash: "h1", queryApiKeys: [], servers: [{ url: "https://api.example.com/v1", usable: true }],
  operations: [{ tool: "list_pets", method: "GET", path: "/pets", label: "read", dropped: [] }],
};

async function open() {
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/agents") return json({ agents: [] });
    if (u === "/api/local/mcp") return json({ servers: [], connectors: [row] });
    if (u.startsWith("/api/vault")) return json({ entries: [] });
    if (method === "POST" && u === "/api/mcp-connectors/openapi/parse") return json(parsed);
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
  await screen.findAllByTestId("connectors-settings-row");
}
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const hintOf = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby")!)!.textContent;

afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1464 Add a plugin by address (%s)", (locale) => {
  it("is one entry whose form starts with a labelled MCP / OpenAPI choice, MCP first", async () => {
    act(() => setLocale(locale));
    await open();
    expect(screen.queryByTestId("connectors-settings-import")).toBeNull();
    const add = screen.getByTestId("connectors-settings-add");
    expect(add).toHaveTextContent(t("connectors.endpoint.add"));
    press(add);
    const form = await screen.findByTestId("mcp-endpoint-form");
    expect(within(form).getByRole("heading", { level: 3 })).toHaveTextContent(t("connectors.endpoint.addHeading"));
    const group = within(form).getByRole("group", { name: t("connectors.add.format") });
    const mcp = within(group).getByRole("radio", { name: "MCP" });
    const openapi = within(group).getByRole("radio", { name: "OpenAPI" });
    expect(mcp).toBeChecked();
    expect(openapi).not.toBeChecked();
    expect(hintOf(mcp)).toBe(t("connectors.add.mcpHint"));
    expect(hintOf(openapi)).toBe(t("connectors.add.openapiHint"));
    // Opened from the entry, focus goes to the first field as before.
    await waitFor(() => expect(screen.getByTestId("mcp-endpoint-name")).toHaveFocus());
  });

  it("switching shows the other form with focus on the choice just made, and back; Escape returns to the entry", async () => {
    act(() => setLocale(locale));
    await open();
    press(screen.getByTestId("connectors-settings-add"));
    press(await screen.findByTestId("plugin-format-openapi"));
    const form = await screen.findByTestId("mcp-openapi-form");
    expect(screen.queryByTestId("mcp-endpoint-form")).toBeNull();
    expect(within(form).getByRole("heading", { level: 3 })).toHaveTextContent(t("connectors.openapi.heading"));
    await waitFor(() => expect(screen.getByTestId("plugin-format-openapi")).toHaveFocus());
    expect(screen.getByTestId("plugin-format-openapi")).toBeChecked();
    press(screen.getByTestId("plugin-format-mcp"));
    await screen.findByTestId("mcp-endpoint-form");
    expect(screen.queryByTestId("mcp-openapi-form")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("plugin-format-mcp")).toHaveFocus());
    fireEvent.keyDown(screen.getByTestId("plugin-format-mcp"), { key: "Escape" });
    await waitFor(() => expect(screen.getByTestId("connectors-settings-add")).toHaveFocus());
    expect(screen.queryByTestId("plugin-format")).toBeNull();
  });

  it("OpenAPI: Cancel goes back to the entry, and once the spec is read the choice is gone", async () => {
    act(() => setLocale(locale));
    await open();
    press(screen.getByTestId("connectors-settings-add"));
    press(await screen.findByTestId("plugin-format-openapi"));
    await screen.findByTestId("mcp-openapi-form");
    fireEvent.keyDown(screen.getByTestId("plugin-format-openapi"), { key: "Escape" });
    await waitFor(() => expect(screen.getByTestId("connectors-settings-add")).toHaveFocus());
    press(screen.getByTestId("connectors-settings-add"));
    press(await screen.findByTestId("plugin-format-openapi"));
    fireEvent.change(await screen.findByTestId("mcp-openapi-name"), { target: { value: "pets" } });
    fireEvent.change(screen.getByTestId("mcp-openapi-url"), { target: { value: "https://api.example.com/openapi.json" } });
    press(screen.getByTestId("mcp-openapi-read"));
    await screen.findAllByTestId("mcp-openapi-op");
    expect(screen.queryByTestId("plugin-format")).toBeNull();
  });
});
