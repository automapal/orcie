// #1364 OAuth sign-in [automapal-orcie-fe-4] (docs/design/agent-skills-mcp.md §10.1, PR 1404's routes): Settings → Connectors →
// "Add with sign-in" and "Sign in again" on a connector whose auth kind is "oauth". Sign in sends POST /api/mcp-oauth/start, keeps
// the state and goes to the provider; back on /settings?mcp_oauth=back the page sends POST /api/mcp-oauth/complete {state} and
// says how it went; ?mcp_oauth=error and a refused complete (needs_sign_in among them) are shown as alerts. en + zh-CN, 390 + 1280.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";
import { goTo } from "../../src/McpOAuthForm";
import { noteMcpOAuthLanding } from "../../src/mcpOAuth";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tools = [{ name: "search", description: "s" }, { name: "fetch", description: "f" }];
const configRow = { name: "linear", host: "mcp.linear.app", headers: {}, tools, refreshedAt: "2026-12-22T10:00:00Z", source: "config" };
const oauthRow = { name: "notion", host: "mcp.notion.com", headers: {}, tools, refreshedAt: "2026-12-22T10:00:00Z", source: "workspace", auth: { kind: "oauth" } };
const vault = { entries: [{ id: "v_aaaaaaaaaa", service: "notion", account: "app", note: "", createdAt: "2026-12-01T00:00:00Z" }] };
const AUTHORIZE = "https://auth.notion.com/authorize?client_id=cid&state=st_123&code_challenge=x";

type Call = { method: string; url: string; body?: unknown; csrf?: string | null };
function server(answer: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/agents") return json({ agents: [] });
    if (u === "/api/local/mcp") return json({ servers: [], connectors: [configRow, oauthRow] });
    if (u.startsWith("/api/vault")) return json(vault);
    const c: Call = { method, url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), csrf: new Headers(init?.headers).get("x-csrf-token") };
    calls.push(c);
    const a = answer(c);
    if (a) return a;
    if (u === "/api/mcp-oauth/start") return json({ authorizeUrl: AUTHORIZE });
    if (u === "/api/mcp-oauth/complete") return json({ ...oauthRow, tools: [...tools, { name: "write", description: "w" }], dropped: [] });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}

const S = { en, "zh-CN": zh } as const;
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k]));

const narrow = () => vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
let assign: ReturnType<typeof vi.spyOn>;
beforeEach(() => { localStorage.clear(); assign = vi.spyOn(goTo, "assign").mockImplementation(() => undefined); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); act(() => setLocale("en")); });

async function open(api: Api) {
  await api.session();
  render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
  await screen.findAllByTestId("connectors-settings-row");
}
const type = (testid: string, value: string) => fireEvent.change(screen.getByTestId(testid), { target: { value } });
const pending = (adding: boolean) => localStorage.setItem("orcie.mcpOAuth", JSON.stringify({ state: "st_123", name: "notion", adding, at: Date.now() }));

describe.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("#1364 OAuth sign-in (%s, %ipx)", (locale, width) => {
  const s = S[locale] as unknown as Record<string, string>;
  const setup = () => { act(() => setLocale(locale)); if (width === 390) narrow(); };

  it("offers Sign in again on a connector that signs in, not Edit, and nothing like it on others", async () => {
    setup();
    const { api } = server();
    await open(api);
    const [linear, notion] = screen.getAllByTestId("connectors-settings-row");
    expect(within(linear!).queryByTestId("connectors-settings-sign-in")).toBeNull();
    const again = within(notion!).getByTestId("connectors-settings-sign-in");
    expect(again).toHaveTextContent(s["connectors.oauth.signInAgain"]!);
    expect(within(notion!).queryByTestId("connectors-settings-edit")).toBeNull();
    fireEvent.click(again);
    const form = await within(notion!).findByTestId("mcp-oauth-form");
    expect(form).toHaveAttribute("data-mode", "again");
    expect(within(form).queryByTestId("mcp-oauth-name")).toBeNull();
    // The row has the host only: the address is typed again, and the hint says where it is now.
    await waitFor(() => expect(screen.getByTestId("mcp-oauth-url")).toHaveFocus());
    expect(document.getElementById(screen.getByTestId("mcp-oauth-url").getAttribute("aria-describedby")!.split(" ")[0]!)).toHaveTextContent("mcp.notion.com");
    fireEvent.keyDown(form, { key: "Escape" });
    expect(screen.queryByTestId("mcp-oauth-form")).toBeNull();
    await waitFor(() => expect(within(notion!).getByTestId("connectors-settings-sign-in")).toHaveFocus());
  });

  it("adds with sign-in: posts the start, keeps the state and goes to the provider's page", async () => {
    setup();
    const { api, calls } = server();
    await open(api);
    const add = screen.getByTestId("connectors-settings-oauth-add");
    expect(add).toHaveTextContent(s["connectors.oauth.add"]!);
    fireEvent.click(add);
    const form = await screen.findByTestId("mcp-oauth-form");
    expect(form.querySelector('input[type="password"]')).toBeNull(); // the secret is only ever picked from the vault
    await waitFor(() => expect(within(screen.getByTestId("mcp-oauth-secret")).getAllByRole("option")).toHaveLength(2));
    fireEvent.click(screen.getByTestId("mcp-oauth-sign-in"));
    expect(await screen.findByTestId("mcp-oauth-client-id-error")).toHaveTextContent(s["connectors.oauth.err.clientId"]!);
    expect(calls).toEqual([]);
    type("mcp-oauth-name", "nb");
    type("mcp-oauth-url", "https://mcp.nb.example.com/mcp");
    type("mcp-oauth-client-id", "cid");
    fireEvent.change(screen.getByTestId("mcp-oauth-secret"), { target: { value: "v_aaaaaaaaaa" } });
    type("mcp-oauth-scopes", "read write");
    fireEvent.click(screen.getByTestId("mcp-oauth-sign-in"));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(AUTHORIZE));
    expect(calls).toEqual([{ method: "POST", url: "/api/mcp-oauth/start", csrf: "tok",
      body: { name: "nb", url: "https://mcp.nb.example.com/mcp", clientId: "cid", clientSecretEntry: "v_aaaaaaaaaa", scopes: ["read", "write"] } }]);
    expect(JSON.parse(localStorage.getItem("orcie.mcpOAuth")!)).toMatchObject({ state: "st_123", name: "nb", adding: true });
    expect(screen.getByTestId("mcp-oauth-sign-in")).toHaveTextContent(s["connectors.oauth.going"]!);
  });

  it("shows the server's bad_metadata refusal on the URL field", async () => {
    setup();
    const { api } = server((c) => c.url === "/api/mcp-oauth/start" ? json({ code: "bad_metadata", error: "refused" }, 502) : undefined);
    await open(api);
    fireEvent.click(screen.getByTestId("connectors-settings-oauth-add"));
    type("mcp-oauth-name", "nb");
    type("mcp-oauth-url", "https://mcp.nb.example.com/mcp");
    type("mcp-oauth-client-id", "cid");
    fireEvent.click(screen.getByTestId("mcp-oauth-sign-in"));
    expect(await screen.findByTestId("mcp-oauth-url-error")).toHaveTextContent(s["connectors.oauth.err.badMetadata"]!);
    await waitFor(() => expect(screen.getByTestId("mcp-oauth-url")).toHaveFocus());
    expect(assign).not.toHaveBeenCalled();
    expect(localStorage.getItem("orcie.mcpOAuth")).toBeNull();
  });

  it.each([[true, "connectors.oauth.added"], [false, "connectors.oauth.signedIn"]] as const)("back from the provider (adding: %s): completes and says so", async (adding, key) => {
    setup();
    pending(adding);
    noteMcpOAuthLanding("?mcp_oauth=back");
    const { api, calls } = server();
    await open(api);
    const note = await screen.findByTestId("connectors-settings-note");
    await waitFor(() => expect(note).toHaveTextContent(fill(s[key]!, { name: "notion", n: 3 })));
    expect(note).toHaveAttribute("role", "status");
    expect(calls).toEqual([{ method: "POST", url: "/api/mcp-oauth/complete", csrf: "tok", body: { state: "st_123" } }]);
    expect(localStorage.getItem("orcie.mcpOAuth")).toBeNull(); // once
  });

  it("an error landing says the sign-in was refused, and nothing is sent", async () => {
    setup();
    pending(false);
    noteMcpOAuthLanding("?mcp_oauth=error");
    const { api, calls } = server();
    await open(api);
    const note = await screen.findByTestId("connectors-settings-note");
    expect(note).toHaveTextContent(fill(s["connectors.oauth.refusedFor"]!, { name: "notion" }));
    expect(note).toHaveAttribute("role", "alert");
    expect(calls).toEqual([]);
  });

  it("back with no flow kept in this browser says to start again", async () => {
    setup();
    noteMcpOAuthLanding("?mcp_oauth=back");
    const { api, calls } = server();
    await open(api);
    expect(await screen.findByTestId("connectors-settings-note")).toHaveTextContent(s["connectors.oauth.lost"]!);
    expect(calls).toEqual([]);
  });

  it.each([
    ["needs_sign_in", { code: "needs_sign_in", error: "x" }, 502],
    ["connector_failed: needs_sign_in", { code: "connector_failed", reason: "needs_sign_in", error: "x" }, 502],
  ] as const)("a complete refused with %s says to sign in again", async (_, body, status) => {
    setup();
    pending(false);
    noteMcpOAuthLanding("?mcp_oauth=back");
    const { api } = server((c) => c.url === "/api/mcp-oauth/complete" ? json(body, status) : undefined);
    await open(api);
    const note = await screen.findByTestId("connectors-settings-note");
    await waitFor(() => expect(note).toHaveTextContent(s["connectors.failedCode.needs_sign_in"]!));
    expect(note).toHaveAttribute("role", "alert");
  });

  it("a complete refused with bad_state says the sign-in expired", async () => {
    setup();
    pending(true);
    noteMcpOAuthLanding("?mcp_oauth=back");
    const { api } = server((c) => c.url === "/api/mcp-oauth/complete" ? json({ code: "bad_state", error: "x" }, 400) : undefined);
    await open(api);
    const note = await screen.findByTestId("connectors-settings-note");
    await waitFor(() => expect(note).toHaveTextContent(s["connectors.oauth.err.badState"]!));
  });
});
