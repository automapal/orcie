// #1364 [automapal-orcie-fe-3]: failing tests for the bugs the browser check of Import from OpenAPI on main found (lead #432).
// 1. Design §10.3 says "upload a file or give an https URL", and the server's parse and add routes take an inline {spec}, but
//    the form only has a URL field.
// 2. On an agent's profile, a connector added in Settings (source "workspace" or "openapi") is not in the owner's Claude Code
//    setup by design, yet its row says "Not in your Claude Code setup any more".
// 3. On an agent's profile, an OpenAPI row offers Refresh tools (and Change secrets), which the server always refuses with
//    409 is_openapi: an imported connector is changed by re-importing its spec in Settings.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const parsed = {
  title: "Notes", version: "3.0.3", specHash: "h1", queryApiKeys: [],
  servers: [{ url: "https://notes.example.com/v1", usable: true }],
  operations: [
    { tool: "listNotes", method: "GET", path: "/notes", label: "read", dropped: [] },
    { tool: "getNote", method: "GET", path: "/notes/{id}", label: "read", dropped: [] },
  ],
};
const SPEC_TEXT = JSON.stringify({ openapi: "3.0.3", info: { title: "Notes", version: "3.0.3" }, paths: {} });
const tools = [{ name: "listNotes" }, { name: "getNote" }];
const row = (name: string, source: string, headers: object = {}) => ({ name, host: `${name}.example.com`, headers, tools, refreshedAt: "2026-12-26T10:00:00Z", source, auth: { kind: "none" } });

type Call = { method: string; url: string; body?: unknown };
function fakeApi(view: { servers: unknown[]; connectors: unknown[] }) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/agents") return json({ agents: [] });
    if (u.startsWith("/api/vault")) return json({ entries: [] });
    if (u.startsWith("/api/local/mcp")) return json({ ...view, picked: [] });
    // #1440: the installed plugins block below the list reads /api/plugins on its own; these tests look at the connectors calls only.
    if (u.startsWith("/api/plugins")) return json({ error: "missing" }, 404);
    const c: Call = { method, url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) };
    calls.push(c);
    if (method === "POST" && u === "/api/mcp-connectors/openapi/parse") return json(parsed);
    if (method === "POST" && u === "/api/mcp-connectors") return json({ ...row((c.body as { name: string }).name, "openapi"), dropped: [] }, 201);
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}
afterEach(() => { act(() => setLocale("en")); });

describe("#1364 Import from OpenAPI by file", () => {
  it("has a file picker; a picked file is read here and sent as the spec, for the parse and the import", async () => {
    const { api, calls } = fakeApi({ servers: [], connectors: [row("linear", "config")] });
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    await screen.findAllByTestId("connectors-settings-row");
    fireEvent.click(screen.getByTestId("connectors-settings-add"));
    fireEvent.click(await screen.findByTestId("plugin-format-openapi"));
    await screen.findByTestId("mcp-openapi-form");
    fireEvent.change(screen.getByTestId("mcp-openapi-name"), { target: { value: "notes" } });
    const file = screen.getByTestId("mcp-openapi-file") as HTMLInputElement;
    expect(file).toHaveAttribute("type", "file");
    // A file input is named by its label like every other field.
    expect(file).toHaveAccessibleName();
    fireEvent.change(file, { target: { files: [new File([SPEC_TEXT], "notes.json", { type: "application/json" })] } });
    const read = screen.getByTestId("mcp-openapi-read");
    fireEvent.click(read);
    await screen.findByTestId("mcp-openapi-spec");
    expect(calls[0]).toEqual({ method: "POST", url: "/api/mcp-connectors/openapi/parse", body: { spec: SPEC_TEXT } });
    fireEvent.click(within(screen.getAllByTestId("mcp-openapi-op").find((r) => r.getAttribute("data-tool") === "listNotes")!).getByRole("checkbox"));
    fireEvent.click(screen.getByTestId("mcp-openapi-import"));
    await screen.findByTestId("mcp-openapi-done");
    expect(calls.at(-1)).toEqual({ method: "POST", url: "/api/mcp-connectors", body: {
      name: "notes", openapi: { spec: SPEC_TEXT, baseUrl: "https://notes.example.com/v1", ops: ["listNotes"] }, auth: { kind: "none" },
    } });
  });
});

describe("#1364 an agent's profile: connectors added in Settings", () => {
  const mount = async (api: Api) => {
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    await screen.findAllByTestId("connector");
  };
  const rowOf = (name: string) => screen.getAllByTestId("connector").find((r) => r.dataset.name === name)!;

  it.each([["workspace"], ["openapi"]])("a connector with source %s never says it is gone from the Claude Code setup", async (source) => {
    const { api } = fakeApi({ servers: [], connectors: [row("added", source)] });
    await mount(api);
    await waitFor(() => expect(within(rowOf("added")).getAllByTestId("connector-tool")).toHaveLength(2));
    expect(within(rowOf("added")).queryByTestId("connector-not-found")).toBeNull();
  });

  it("a config connector the setup no longer has still says so", async () => {
    const { api } = fakeApi({ servers: [], connectors: [row("gone", "config")] });
    await mount(api);
    expect(within(rowOf("gone")).getByTestId("connector-not-found")).toBeInTheDocument();
  });

  it("an OpenAPI row offers no Refresh tools or Change secrets, which the server refuses with is_openapi", async () => {
    const { api, calls } = fakeApi({ servers: [], connectors: [row("apia", "openapi", { Authorization: { entry: "v_entry00001", bearer: true } }), row("docs", "workspace")] });
    await mount(api);
    await waitFor(() => expect(within(rowOf("apia")).getAllByTestId("connector-tool")).toHaveLength(2));
    expect(within(rowOf("apia")).queryByTestId("connector-refresh")).toBeNull();
    expect(within(rowOf("apia")).queryByTestId("connector-remap")).toBeNull();
    // A workspace endpoint has a tools/list to refresh.
    expect(within(rowOf("docs")).getByTestId("connector-refresh")).toBeInTheDocument();
    expect(calls.filter((c) => c.url.endsWith("/refresh"))).toEqual([]);
  });
});
