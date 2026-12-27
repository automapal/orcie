// #1364 slice 6a [automapal-orcie-frontend] (docs/design/agent-skills-mcp.md §10.1, §10.5 item 6): Settings → Connectors →
// "Add endpoint" takes a name, an https URL and a token picked from the vault (no field to type a secret into), sends
// POST /api/mcp-connectors, and shows the server's refusals on the field they are about. Edit is offered only on an endpoint
// added here and sends PATCH with only what changed. en + zh-CN, 390 + 1280. The server side (be-2's slice 3) is mocked.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tools = [{ name: "search", description: "s" }, { name: "fetch", description: "f" }];
const configRow = { name: "linear", host: "mcp.linear.app", headers: {}, tools, refreshedAt: "2026-12-22T10:00:00Z", source: "config" };
// As be-2's slice 3 sends it: the host, never the URL; the auth kind; header names mapped to vault entry ids.
const wsRow = { name: "docs", host: "docs.example.com", headers: { Authorization: { entry: "v_aaaaaaaaaa", bearer: true } }, tools, refreshedAt: "2026-12-22T10:00:00Z", source: "workspace", auth: { kind: "header" } };
const vault = { entries: [{ id: "v_aaaaaaaaaa", service: "docs", account: "bot", note: "", createdAt: "2026-12-01T00:00:00Z" }, { id: "v_bbbbbbbbbb", service: "acme", account: "ci", note: "", createdAt: "2026-12-01T00:00:00Z" }] };

type Call = { method: string; url: string; body?: unknown; csrf?: string | null };
function server(answer: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  let rows: unknown[] = [configRow, wsRow];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/agents") return json({ agents: [] });
    if (u === "/api/local/mcp") return json({ servers: [], connectors: rows });
    if (u.startsWith("/api/vault")) return json(vault);
    // #1440: the installed plugins block below the list reads /api/plugins on its own; these tests look at the connectors calls only.
    if (u.startsWith("/api/plugins")) return json({ error: "missing" }, 404);
    const c: Call = { method, url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), csrf: new Headers(init?.headers).get("x-csrf-token") };
    calls.push(c);
    const a = answer(c);
    if (a) return a;
    if (method === "POST" && u === "/api/mcp-connectors") {
      const b = c.body as { name: string; url: string };
      const row = { name: b.name, host: new URL(b.url).host, headers: {}, tools, refreshedAt: "2026-12-26T10:00:00Z", source: "workspace", auth: { kind: "header" } };
      rows = [...rows, row];
      return json({ ...row, dropped: [] }, 201);
    }
    if (method === "PATCH" && u === "/api/mcp-connectors/docs") return json({ ...wsRow, dropped: [] });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}

const T = {
  en: { add: "Add a plugin by address", added: "nb is added. Tools: 2.", private: "private network", badUrl: "Use an https:// address", taken: "already uses this name", edit: "Edit", saved: "docs is saved." },
  "zh-CN": { add: "按地址添加插件", added: "已添加 nb。工具：2。", private: "私有网络", badUrl: "请使用 https:// 地址", taken: "已经在用这个名称", edit: "编辑", saved: "已保存 docs。" },
} as const;

const narrow = () => vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); act(() => setLocale("en")); });

async function open(api: Api) {
  await api.session();
  render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
  await screen.findAllByTestId("connectors-settings-row");
}
const type = (testid: string, value: string) => fireEvent.change(screen.getByTestId(testid), { target: { value } });

describe.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("#1364 Add endpoint (%s, %ipx)", (locale, width) => {
  const t = T[locale];
  it("adds an endpoint with a token picked from the vault, then lists it and says how many tools it has", async () => {
    act(() => setLocale(locale)); if (width === 390) narrow();
    const { api, calls } = server();
    await open(api);
    const add = screen.getByTestId("connectors-settings-add");
    expect(add).toHaveTextContent(t.add);
    fireEvent.click(add);
    const form = await screen.findByTestId("mcp-endpoint-form");
    await waitFor(() => expect(screen.getByTestId("mcp-endpoint-name")).toHaveFocus());
    // The token is only ever picked: no field in the form takes a secret's value.
    expect(form.querySelector('input[type="password"]')).toBeNull();
    await waitFor(() => expect(within(screen.getByTestId("mcp-endpoint-token")).getAllByRole("option")).toHaveLength(3));
    type("mcp-endpoint-name", "nb");
    type("mcp-endpoint-url", "https://nb.example.com/mcp");
    fireEvent.change(screen.getByTestId("mcp-endpoint-token"), { target: { value: "v_bbbbbbbbbb" } });
    expect(screen.getByTestId("mcp-endpoint-header")).toHaveValue("Authorization");
    expect(screen.getByTestId("mcp-endpoint-bearer")).toBeChecked();
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    const note = await screen.findByTestId("connectors-settings-note");
    expect(note).toHaveTextContent(t.added);
    expect(note).toHaveAttribute("role", "status");
    await waitFor(() => expect(note).toHaveFocus());
    expect(calls).toEqual([{ method: "POST", url: "/api/mcp-connectors", csrf: "tok",
      body: { name: "nb", url: "https://nb.example.com/mcp", auth: { kind: "header", header: "Authorization", entry: "v_bbbbbbbbbb", bearer: true } } }]);
    expect(screen.getAllByTestId("connectors-settings-row").map((r) => r.dataset.name)).toEqual(["linear", "docs", "nb"]);
    expect(screen.queryByTestId("mcp-endpoint-form")).toBeNull();
  });

  it.each([["private_address", "private"], ["bad_url", "badUrl"]] as const)("shows the server's %s refusal on the URL field", async (code, key) => {
    act(() => setLocale(locale)); if (width === 390) narrow();
    const { api } = server((c) => c.method === "POST" ? json({ code, error: "refused" }, 400) : undefined);
    await open(api);
    fireEvent.click(screen.getByTestId("connectors-settings-add"));
    type("mcp-endpoint-name", "nb");
    type("mcp-endpoint-url", "https://10.0.0.5/mcp");
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    const err = await screen.findByTestId("mcp-endpoint-url-error");
    expect(err).toHaveTextContent(t[key]);
    const url = screen.getByTestId("mcp-endpoint-url");
    expect(url).toHaveAttribute("aria-invalid", "true");
    expect(url.getAttribute("aria-describedby")).toContain(err.id);
    await waitFor(() => expect(url).toHaveFocus());
    expect(screen.getByTestId("mcp-endpoint-form")).toBeInTheDocument(); // what was typed stays, to fix
    expect(url).toHaveValue("https://10.0.0.5/mcp");
  });

  it("refuses a plain http URL before asking the server, and a name in use on the name field", async () => {
    act(() => setLocale(locale)); if (width === 390) narrow();
    const { api, calls } = server((c) => c.method === "POST" ? json({ code: "name_taken", error: "refused" }, 409) : undefined);
    await open(api);
    fireEvent.click(screen.getByTestId("connectors-settings-add"));
    type("mcp-endpoint-name", "docs");
    type("mcp-endpoint-url", "http://docs.example.com/mcp");
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    expect(await screen.findByTestId("mcp-endpoint-url-error")).toHaveTextContent(t.badUrl);
    expect(calls).toEqual([]);
    type("mcp-endpoint-url", "https://docs.example.com/mcp");
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    expect(await screen.findByTestId("mcp-endpoint-name-error")).toHaveTextContent(t.taken);
    expect(screen.getByTestId("mcp-endpoint-name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByTestId("mcp-endpoint-url-error")).toBeNull();
  });

  it("offers Edit only on an endpoint added here, and PATCHes only what changed", async () => {
    act(() => setLocale(locale)); if (width === 390) narrow();
    const { api, calls } = server();
    await open(api);
    const [linear, docs] = screen.getAllByTestId("connectors-settings-row");
    expect(within(linear!).queryByTestId("connectors-settings-edit")).toBeNull();
    const edit = within(docs!).getByTestId("connectors-settings-edit");
    expect(edit).toHaveTextContent(t.edit);
    fireEvent.click(edit);
    const form = await within(docs!).findByTestId("mcp-endpoint-form");
    expect(within(form).queryByTestId("mcp-endpoint-name")).toBeNull(); // the name is the endpoint's key
    // The server sends the host only: the address field starts empty (keep it) and says where it is now.
    const url = within(form).getByTestId("mcp-endpoint-url");
    expect(url).toHaveValue("");
    expect(document.getElementById(url.getAttribute("aria-describedby")!)).toHaveTextContent("docs.example.com");
    expect(within(form).getByTestId("mcp-endpoint-token")).toHaveValue("\u0000keep");
    type("mcp-endpoint-url", "https://docs.example.com/v2/mcp"); // same host: the saved token is kept, sent again as saved
    fireEvent.click(within(form).getByTestId("mcp-endpoint-save"));
    expect(await screen.findByTestId("connectors-settings-note")).toHaveTextContent(t.saved);
    expect(calls).toEqual([{ method: "PATCH", url: "/api/mcp-connectors/docs", csrf: "tok",
      body: { url: "https://docs.example.com/v2/mcp", auth: { kind: "header", header: "Authorization", entry: "v_aaaaaaaaaa", bearer: true } } }]);
  });

  it("Escape closes the form and gives focus back to Add endpoint", async () => {
    act(() => setLocale(locale)); if (width === 390) narrow();
    const { api, calls } = server();
    await open(api);
    fireEvent.click(screen.getByTestId("connectors-settings-add"));
    await waitFor(() => expect(screen.getByTestId("mcp-endpoint-name")).toHaveFocus());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("mcp-endpoint-form")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("connectors-settings-add")).toHaveFocus());
    expect(calls).toEqual([]);
  });
});

describe("#1364 Edit endpoint: a new address", () => {
  it("drops 'keep the saved token' when the origin changes, and sends the token picked again", async () => {
    const { api, calls } = server();
    await open(api);
    const docs = screen.getAllByTestId("connectors-settings-row")[1]!;
    fireEvent.click(within(docs).getByTestId("connectors-settings-edit"));
    await waitFor(() => expect(within(screen.getByTestId("mcp-endpoint-token")).getAllByRole("option")).toHaveLength(4));
    type("mcp-endpoint-url", "https://new.example.com/mcp");
    expect(screen.getByTestId("mcp-endpoint-token-hint")).toHaveTextContent("A new address drops the saved token");
    expect(within(screen.getByTestId("mcp-endpoint-token")).queryByText("Keep the saved token")).toBeNull();
    fireEvent.change(screen.getByTestId("mcp-endpoint-token"), { target: { value: "v_aaaaaaaaaa" } });
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    await screen.findByTestId("connectors-settings-note");
    expect(calls[0]!.body).toEqual({ url: "https://new.example.com/mcp", auth: { kind: "header", header: "Authorization", entry: "v_aaaaaaaaaa", bearer: true } });
  });

  it("an empty address keeps the saved one: picking no token sends only that, and nothing changed sends nothing", async () => {
    const { api, calls } = server();
    await open(api);
    fireEvent.click(within(screen.getAllByTestId("connectors-settings-row")[1]!).getByTestId("connectors-settings-edit"));
    fireEvent.click(screen.getByTestId("mcp-endpoint-save")); // keep, keep: nothing to send
    expect(screen.queryByTestId("mcp-endpoint-form")).toBeNull();
    fireEvent.click(within(screen.getAllByTestId("connectors-settings-row")[1]!).getByTestId("connectors-settings-edit"));
    fireEvent.change(screen.getByTestId("mcp-endpoint-token"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    await screen.findByTestId("connectors-settings-note");
    expect(calls).toEqual([{ method: "PATCH", url: "/api/mcp-connectors/docs", csrf: "tok", body: { auth: { kind: "none" } } }]);
  });

  it("says why when the server refuses: not_workspace, and connector_failed in the probe's own words", async () => {
    let answer = json({ code: "not_workspace", error: "refused" }, 409);
    const { api } = server((c) => c.method === "PATCH" ? answer : undefined);
    await open(api);
    fireEvent.click(within(screen.getAllByTestId("connectors-settings-row")[1]!).getByTestId("connectors-settings-edit"));
    type("mcp-endpoint-url", "https://docs.example.com/v3");
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    const err = await screen.findByTestId("mcp-endpoint-error");
    expect(err).toHaveTextContent("comes from your config file");
    await waitFor(() => expect(err).toHaveFocus());
    answer = json({ code: "connector_failed", error: "refused", reason: "unreachable" }, 502);
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    await waitFor(() => expect(screen.getByTestId("mcp-endpoint-error")).toHaveTextContent("The server couldn't be reached."));
  });

  it("a 404 on Edit means the endpoint is gone: the list reloads and says so", async () => {
    const { api } = server((c) => c.method === "PATCH" ? json({ code: "not_found", error: "refused" }, 404) : undefined);
    await open(api);
    fireEvent.click(within(screen.getAllByTestId("connectors-settings-row")[1]!).getByTestId("connectors-settings-edit"));
    type("mcp-endpoint-url", "https://docs.example.com/v3");
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    expect(await screen.findByTestId("connectors-settings-note")).toHaveTextContent("docs is no longer here.");
  });
});
