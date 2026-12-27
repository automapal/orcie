// #1538 §9 choice 8 [automapal-orcie-frontend] (docs/design/plugin-store.md): Settings → Plugins → the Installed tab counts the
// installed rows with a held update, including one kept on the page after Not now, with screen-reader words; nothing at 0. en + zh-CN.
// Fails on main: the count, its testids and plugins.tab.heldCount don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { PLUGINS_POLL_MS } from "../../src/PluginsInstalledSection";
import { PluginsTabs } from "../../src/PluginsTabs";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
type Row = Record<string, unknown>;
const noGrants = () => ({ ports: {}, net: [] as string[], secrets: [] as string[], people: [] as string[] });
const plugin = (id: string, over: Row = {}): Row => ({
  id, name: id, version: "1.2.0", author: "Example", badge: "verified", state: "running", signInOnly: 0, grants: noGrants(), slots: [], ...over,
});
const held = (version = "2.0.0") => ({ held: { version, newGrants: { ...noGrants(), people: ["link"] } }, pendingId: `pend_${version}` });

type Call = { method: string; url: string };
async function setup(server: { docker: boolean; plugins: Row[] }, answer: (c: Call) => Response | undefined = () => undefined) {
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    const a = answer({ method, url: u });
    if (a) return a;
    if (u === "/api/plugins" && method === "GET") return json(server);
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<PluginsTabs api={api} onSignedOut={vi.fn()} />);
  await screen.findAllByTestId("plugins-row");
}
const tab = () => screen.getByTestId("plugins-tab-installed");
const rowOf = (id: string) => screen.getAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === id)!;
const inRow = (id: string, testid: string) => within(rowOf(id)).getByTestId(testid);

afterEach(() => { vi.useRealTimers(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1538 the held-update count on the Installed tab (%s)", (locale) => {
  it("counts the rows the server holds, names the tab with it, and is gone at 0", async () => {
    act(() => setLocale(locale));
    const server = { docker: true, plugins: [plugin("a", held()), plugin("b"), plugin("c", { ...held("3.0.0"), state: "held" })] };
    await setup(server);
    const count = await within(tab()).findByTestId("plugins-tab-installed-count");
    expect(count.textContent).toBe("2");
    expect(count.getAttribute("aria-hidden")).toBe("true");
    const words = within(tab()).getByTestId("plugins-tab-installed-held");
    expect(words.textContent).toBe(t("plugins.tab.heldCount", { count: 2 }));
    expect(words.textContent).toBe(locale === "en" ? "2 updates need approval" : "2 个更新需要批准");
    expect(screen.getByRole("tab", { name: `${t("plugins.tab.installed")} ${t("plugins.tab.heldCount", { count: 2 })}` })).toBe(tab());
    expect(within(screen.getByTestId("plugins-tab-browse")).queryByTestId("plugins-tab-installed-count")).toBeNull();
    // The next read has one held: the count follows; then none, and the tab is just its name again.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.plugins = [plugin("a"), plugin("b"), plugin("c", { ...held("3.0.0"), state: "held" })];
    await act(async () => { await vi.advanceTimersByTimeAsync(PLUGINS_POLL_MS); });
    await waitFor(() => expect(within(tab()).getByTestId("plugins-tab-installed-count").textContent).toBe("1"));
    if (locale === "en") expect(within(tab()).getByTestId("plugins-tab-installed-held").textContent).toBe("1 update needs approval");
    server.plugins = [plugin("a"), plugin("b"), plugin("c")];
    await act(async () => { await vi.advanceTimersByTimeAsync(PLUGINS_POLL_MS); });
    await waitFor(() => expect(within(tab()).queryByTestId("plugins-tab-installed-count")).toBeNull());
    expect(within(tab()).queryByTestId("plugins-tab-installed-held")).toBeNull();
    expect(tab().textContent).toBe(t("plugins.tab.installed"));
  });

  it("counts an update held on this page with Not now while the server's list doesn't say so yet", async () => {
    act(() => setLocale(locale));
    const server = { docker: true, plugins: [plugin("ntfy")] };
    const extra = { ...noGrants(), people: ["link"] };
    const pkg = { pendingId: "pend_1", manifest: { id: "ntfy", name: "ntfy", version: "2.0.0" }, badge: "verified", update: { from: "1.2.0", moreGrants: true, newGrants: extra } };
    await setup(server, (c) => (c.method === "POST" && c.url === "/api/plugins/packages" ? json(pkg) : undefined));
    expect(within(tab()).queryByTestId("plugins-tab-installed-count")).toBeNull();
    fireEvent.click(inRow("ntfy", "plugins-update"));
    const input = inRow("ntfy", "plugins-install-file") as HTMLInputElement;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "ntfy-2.0.0.orcieplugin")] });
    fireEvent.change(input);
    fireEvent.click(inRow("ntfy", "plugins-install-check"));
    fireEvent.click(await within(rowOf("ntfy")).findByTestId("plugins-update-notnow"));
    await waitFor(() => expect(within(tab()).getByTestId("plugins-tab-installed-count").textContent).toBe("1"));
    expect(within(tab()).getByTestId("plugins-tab-installed-held").textContent).toBe(t("plugins.tab.heldCount", { count: 1 }));
    // A poll that still says nothing of it keeps the hold, so the count stays.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(PLUGINS_POLL_MS); });
    expect(within(tab()).getByTestId("plugins-tab-installed-count").textContent).toBe("1");
  });
});
