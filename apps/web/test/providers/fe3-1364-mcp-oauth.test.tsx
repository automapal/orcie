// #1364 slice 6 [automapal-orcie-fe-3] (docs/design/agent-skills-mcp.md §10): Settings → Connectors signs in to an MCP endpoint
// with OAuth. "Add endpoint" → "Sign in with OAuth" asks POST /api/mcp-oauth/start, keeps the sign-in's `state` in this tab and
// goes to the server's sign-in page; the server sends the owner back to /settings?mcp_oauth=back|error and the page finishes it
// with POST /api/mcp-oauth/complete. An OAuth row offers "Sign in again" (not Edit), and needs_sign_in says to sign in again.
// en + zh-CN, 390 + 1280. The server side (be's #1404) is mocked.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection, type OAuthReturn } from "../../src/ConnectorsSettingsSection";
import { MCP_OAUTH_KEY } from "../../src/McpEndpointForm";
import { SettingsPage } from "../../src/SettingsPage";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tools = [{ name: "search", description: "s" }, { name: "fetch", description: "f" }];
const tokenRow = { name: "docs", host: "docs.example.com", headers: {}, tools, refreshedAt: "2026-12-22T10:00:00Z", source: "workspace", auth: { kind: "header" } };
const oauthRow = { name: "notes", host: "notes.example.com", url: "https://notes.example.com/mcp", headers: {}, tools, refreshedAt: "2026-12-22T10:00:00Z", source: "workspace", auth: { kind: "oauth" } };
const vault = { entries: [{ id: "v_aaaaaaaaaa", service: "notes", account: "app", note: "", createdAt: "2026-12-01T00:00:00Z" }] };
const AUTHORIZE = "https://auth.example.com/authorize?client_id=orcie-app&state=st_123&code_challenge=x";

type Call = { method: string; url: string; body?: unknown };
function server(answer: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  let rows: unknown[] = [tokenRow, oauthRow];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/agents") return json({ agents: [] });
    if (u === "/api/local/mcp") return json({ servers: [], connectors: rows });
    if (u.startsWith("/api/vault")) return json(vault);
    // #1440: the installed plugins block below the list reads /api/plugins on its own; these tests look at the connectors calls only.
    if (u.startsWith("/api/plugins")) return json({ error: "missing" }, 404);
    const c: Call = { method, url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) };
    calls.push(c);
    const a = answer(c);
    if (a) return a;
    if (method === "POST" && u === "/api/mcp-oauth/start") return json({ authorizeUrl: AUTHORIZE });
    if (method === "POST" && u === "/api/mcp-oauth/complete") {
      const row = { name: "wiki", host: "wiki.example.com", headers: {}, tools, refreshedAt: "2026-12-26T10:00:00Z", source: "workspace", auth: { kind: "oauth" } };
      rows = [...rows, row];
      return json({ ...row, dropped: [] }, 201);
    }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}

const T = {
  en: { oauth: "Signs in with OAuth", again: "Sign in again", go: "Go to sign in", leaving: "Going to the sign-in page", heading: "Sign in to notes again",
    signedIn: "wiki is signed in. Tools: 2.", signedInAgain: "wiki is signed in again. Tools: 2.", failed: "The sign-in didn't finish",
    lost: "This sign-in can't be finished from here", needs: "notes needs you to sign in again", issuer: "came from another server", clientId: "Type the client ID." },
  "zh-CN": { oauth: "用 OAuth 登录", again: "重新登录", go: "前往登录", leaving: "正在前往登录页", heading: "重新登录 notes",
    signedIn: "已登录 wiki。工具：2。", signedInAgain: "已重新登录 wiki。工具：2。", failed: "登录没有完成",
    lost: "这次登录无法在这里完成", needs: "notes 需要你重新登录", issuer: "来自另一个服务器", clientId: "请输入客户端 ID。" },
} as const;

const narrow = () => vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
const realLocation = window.location;
let assign: ReturnType<typeof vi.fn>;
beforeEach(() => {
  window.sessionStorage.clear();
  assign = vi.fn();
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, assign, href: realLocation.href, pathname: realLocation.pathname, search: realLocation.search } });
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  vi.unstubAllGlobals(); act(() => setLocale("en"));
});

async function open(api: Api, oauthReturn?: OAuthReturn, onOAuthTaken?: () => void) {
  await api.session();
  render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} oauthReturn={oauthReturn} onOAuthTaken={onOAuthTaken} />);
  await screen.findAllByTestId("connectors-settings-row");
}
const type = (testid: string, value: string) => fireEvent.change(screen.getByTestId(testid), { target: { value } });
const row = (name: string) => screen.getAllByTestId("connectors-settings-row").find((r) => r.dataset.name === name)!;

describe.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("#1364 OAuth sign-in (%s, %ipx)", (locale, width) => {
  const t = T[locale];
  beforeEach(() => { act(() => setLocale(locale)); if (width === 390) narrow(); });

  it("adds an endpoint with OAuth: asks the server to start, keeps the state in this tab and goes to the sign-in page", async () => {
    const { api, calls } = server();
    await open(api);
    fireEvent.click(screen.getByTestId("connectors-settings-add"));
    fireEvent.click(await screen.findByTestId("mcp-endpoint-auth-oauth"));
    // The token picker is for the other kind; a client secret is picked from the vault, never typed.
    expect(screen.queryByTestId("mcp-endpoint-token")).toBeNull();
    const form = screen.getByTestId("mcp-endpoint-form");
    expect(form.querySelector('input[type="password"]')).toBeNull();
    type("mcp-endpoint-name", "wiki");
    type("mcp-endpoint-url", "https://wiki.example.com/mcp");
    const save = screen.getByTestId("mcp-endpoint-save");
    expect(save).toHaveTextContent(t.go);
    fireEvent.click(save);
    expect(await screen.findByTestId("mcp-endpoint-clientId-error")).toHaveTextContent(t.clientId);
    await waitFor(() => expect(screen.getByTestId("mcp-endpoint-client-id")).toHaveFocus());
    expect(calls).toEqual([]);
    type("mcp-endpoint-client-id", " orcie-app ");
    await waitFor(() => expect(within(screen.getByTestId("mcp-endpoint-client-secret")).getAllByRole("option")).toHaveLength(2));
    fireEvent.change(screen.getByTestId("mcp-endpoint-client-secret"), { target: { value: "v_aaaaaaaaaa" } });
    type("mcp-endpoint-scopes", " read  write ");
    fireEvent.click(save);
    await waitFor(() => expect(assign).toHaveBeenCalledWith(AUTHORIZE));
    expect(calls).toEqual([{ method: "POST", url: "/api/mcp-oauth/start",
      body: { name: "wiki", url: "https://wiki.example.com/mcp", clientId: "orcie-app", clientSecretEntry: "v_aaaaaaaaaa", scopes: ["read", "write"] } }]);
    expect(JSON.parse(window.sessionStorage.getItem(MCP_OAUTH_KEY)!)).toEqual({ state: "st_123", name: "wiki" });
    expect(save).toHaveTextContent(t.leaving);
    expect(save).toHaveAttribute("aria-disabled", "true");
  });

  it("finishes the sign-in on the way back, lists the endpoint as OAuth and says how many tools it has", async () => {
    const { api, calls } = server();
    const taken = vi.fn();
    await open(api, { how: "back", pending: { state: "st_123", name: "wiki" } }, taken);
    const note = screen.getByTestId("connectors-settings-note");
    await waitFor(() => expect(note).toHaveTextContent(t.signedIn));
    expect(note).toHaveAttribute("role", "status");
    await waitFor(() => expect(note).toHaveFocus());
    expect(taken).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([{ method: "POST", url: "/api/mcp-oauth/complete", body: { state: "st_123" } }]);
    const wiki = row("wiki");
    expect(within(wiki).getByTestId("connectors-settings-oauth")).toHaveTextContent(t.oauth);
    // An OAuth endpoint changes by signing in again: Edit (the token form) would drop its sign-in.
    expect(within(wiki).getByTestId("connectors-settings-sign-in")).toHaveTextContent(t.again);
    expect(within(wiki).queryByTestId("connectors-settings-edit")).toBeNull();
    expect(within(row("docs")).getByTestId("connectors-settings-edit")).toBeInTheDocument();
    expect(within(row("docs")).queryByTestId("connectors-settings-sign-in")).toBeNull();
  });

  it("Sign in again on an OAuth row starts a sign-in for that endpoint, and Cancel gives focus back", async () => {
    const { api, calls } = server();
    await open(api);
    const again = within(row("notes")).getByTestId("connectors-settings-sign-in");
    fireEvent.click(again);
    const form = within(row("notes")).getByTestId("mcp-endpoint-form");
    expect(form).toHaveAttribute("data-mode", "sign-in");
    expect(within(form).getByRole("heading")).toHaveTextContent(t.heading);
    expect(screen.queryByTestId("mcp-endpoint-name")).toBeNull();
    expect(screen.getByTestId("mcp-endpoint-url")).toHaveValue("https://notes.example.com/mcp");
    await waitFor(() => expect(screen.getByTestId("mcp-endpoint-client-id")).toHaveFocus());
    fireEvent.click(screen.getByTestId("mcp-endpoint-cancel"));
    await waitFor(() => expect(within(row("notes")).getByTestId("connectors-settings-sign-in")).toHaveFocus());
    fireEvent.click(within(row("notes")).getByTestId("connectors-settings-sign-in"));
    type("mcp-endpoint-client-id", "orcie-app");
    fireEvent.click(screen.getByTestId("mcp-endpoint-save"));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(AUTHORIZE));
    expect(calls).toEqual([{ method: "POST", url: "/api/mcp-oauth/start", body: { name: "notes", url: "https://notes.example.com/mcp", clientId: "orcie-app" } }]);
    expect(JSON.parse(window.sessionStorage.getItem(MCP_OAUTH_KEY)!)).toEqual({ state: "st_123", name: "notes", again: true });
  });

  it("says signed in again when the way back is from Sign in again", async () => {
    const { api } = server();
    await open(api, { how: "back", pending: { state: "st_123", name: "wiki", again: true } });
    await waitFor(() => expect(screen.getByTestId("connectors-settings-note")).toHaveTextContent(t.signedInAgain));
  });

  it.each([["error", { how: "error" }, "failed"], ["lost", { how: "back" }, "lost"]] as const)("the way back with %s says so and asks nothing", async (_, back, key) => {
    const { api, calls } = server();
    await open(api, back as OAuthReturn);
    const note = screen.getByTestId("connectors-settings-note");
    expect(note).toHaveTextContent(t[key]);
    expect(note).toHaveAttribute("role", "alert");
    await waitFor(() => expect(note).toHaveFocus());
    expect(calls).toEqual([]);
  });

  it("needs_sign_in from complete says to sign in again, with a button that opens it", async () => {
    const { api } = server((c) => c.url === "/api/mcp-oauth/complete" ? json({ code: "needs_sign_in", error: "x" }, 502) : undefined);
    await open(api, { how: "back", pending: { state: "st_123", name: "notes", again: true } });
    const note = screen.getByTestId("connectors-settings-note");
    await waitFor(() => expect(note).toHaveTextContent(t.needs));
    expect(note).toHaveAttribute("role", "alert");
    const button = screen.getByTestId("connectors-settings-note-sign-in");
    expect(button).toHaveTextContent(t.again);
    expect(button.getAttribute("aria-describedby")).toBe(note.id);
    // The row's own button is described by the note too, so going back to it says why.
    expect(within(row("notes")).getByTestId("connectors-settings-sign-in").getAttribute("aria-describedby")).toContain(note.id);
    fireEvent.click(button);
    expect(within(row("notes")).getByTestId("mcp-endpoint-form")).toHaveAttribute("data-mode", "sign-in");
  });

  // [automapal-orcie-fe-3] QA on 777fa09e5: a first sign-in the server answers needs_sign_in is not saved (complete drops a new
  // connector), so there is no row to sign in to again: say the sign-in didn't finish, with no Sign in again button.
  it("needs_sign_in from complete on a first sign-in says it didn't finish, with no sign-in button", async () => {
    const { api } = server((c) => c.url === "/api/mcp-oauth/complete" ? json({ code: "needs_sign_in", error: "x" }, 502) : undefined);
    await open(api, { how: "back", pending: { state: "st_123", name: "fresh" } });
    const note = screen.getByTestId("connectors-settings-note");
    await waitFor(() => expect(note).toHaveTextContent(t.failed));
    expect(note).toHaveAttribute("role", "alert");
    expect(note).not.toHaveTextContent("fresh");
    expect(screen.queryByTestId("connectors-settings-note-sign-in")).toBeNull();
  });

  it("issuer_mismatch from complete is shown as an alert, with no sign-in button", async () => {
    const { api } = server((c) => c.url === "/api/mcp-oauth/complete" ? json({ code: "issuer_mismatch", error: "x" }, 400) : undefined);
    await open(api, { how: "back", pending: { state: "st_123", name: "wiki" } });
    await waitFor(() => expect(screen.getByTestId("connectors-settings-note")).toHaveTextContent(t.issuer));
    expect(screen.queryByTestId("connectors-settings-note-sign-in")).toBeNull();
  });
});

describe("#1364 Settings takes the way back from a sign-in", () => {
  it("strips ?mcp_oauth, takes the stored sign-in once and opens Connectors", async () => {
    window.sessionStorage.setItem(MCP_OAUTH_KEY, JSON.stringify({ state: "st_123", name: "wiki" }));
    const replace = vi.spyOn(window.history, "replaceState");
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, assign, pathname: "/settings", search: "?mcp_oauth=back" } });
    const { api, calls } = server();
    await api.session();
    const onSection = vi.fn();
    render(<SettingsPage api={api} onSection={onSection} onSignedOut={() => undefined} linkPending={false} />);
    await waitFor(() => expect(screen.getByTestId("connectors-settings-note")).toHaveTextContent(T.en.signedIn));
    expect(onSection).toHaveBeenCalledWith("connectors");
    expect(replace).toHaveBeenCalledWith(null, "", "/settings");
    expect(window.sessionStorage.getItem(MCP_OAUTH_KEY)).toBeNull();
    expect(calls.filter((c) => c.url === "/api/mcp-oauth/complete")).toHaveLength(1);
    replace.mockRestore();
  });
});
