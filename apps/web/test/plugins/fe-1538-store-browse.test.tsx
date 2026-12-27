// #1538 step 4 [automapal-orcie-frontend] (docs/design/plugin-store.md §3.3, §5, §5.1, §6, §7): Settings → Plugins → Browse.
// The store list is read as §7 says (bad rows left out, unknown badges never Verified), searched client-side, and Install / Update
// hand the server's answer to the existing approval and update cards on the Installed tab. en + zh-CN.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api, pluginStoreOf, type StoreRow } from "../../src/api";
import { PluginsTabs } from "../../src/PluginsTabs";
import { storeMatches } from "../../src/PluginStoreBrowse";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const grants = { net: ["api.acme.example"], secrets: [{ name: "ACME_TOKEN" }], ports: ["notify"], people: [] };
const storeRow = (over: Record<string, unknown> = {}) => ({
  id: "acme-chat", name: "Acme Chat", author: "Acme Ltd", summary: { en: "Send alerts to Acme", "zh-CN": "发送提醒到 Acme" }, categories: ["notify"],
  latest: { version: "1.2.0", badge: "verified", grants, size: 20480 }, ...over,
});
const manifest = {
  id: "acme-chat", name: "Acme Chat", version: "1.2.0", author: "Acme Ltd", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM" }] }, net: ["api.acme.example"], secrets: [{ name: "ACME_TOKEN", label: "API token", hosts: ["api.acme.example"] }],
};
const installed = (over: Record<string, unknown> = {}) => ({
  id: "kook", name: "Kook", version: "1.0.0", author: "K", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [], ...over,
});

type Route = (method: string, body: unknown) => Response;
async function makeApi(routes: Record<string, Route>) {
  const calls: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    calls.push(`${method} ${u}`);
    const r = routes[u.split("?")[0]!];
    if (r) return r(method, init?.body ? JSON.parse(String(init.body)) : undefined);
    if (u === "/api/plugins") return json({ docker: true, plugins: [] });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}
const openBrowse = async () => {
  fireEvent.click(screen.getByTestId("plugins-tab-browse"));
  return screen.findAllByTestId("plugins-store-row");
};

afterEach(() => { act(() => setLocale("en")); });

describe("#1538 pluginStoreOf and storeMatches", () => {
  it("leaves out bad rows, never reads an unknown badge as Verified, and keeps the cache flags", () => {
    const v = pluginStoreOf({ stale: true, lastError: "timeout", fetchedAt: "2026-12-01T00:00:00Z", plugins: [
      storeRow(), storeRow({ id: "Bad Id" }), storeRow({ id: "acme-chat" }), storeRow({ id: "x2", latest: { version: "1", badge: "gold", grants } }),
      storeRow({ id: "x3", summary: {} }), "nope",
    ] })!;
    expect(v.plugins.map((p) => p.id)).toEqual(["acme-chat", "x2"]);
    expect(v.plugins[1]!.latest.badge).toBe("unverified");
    expect(v).toMatchObject({ stale: true, lastError: true, offline: false, fetchedAt: "2026-12-01T00:00:00Z" });
    expect(pluginStoreOf({ plugins: [], offline: true })).toMatchObject({ offline: true, plugins: [] });
    expect(pluginStoreOf({})).toBeUndefined();
    expect(pluginStoreOf({ plugins: [] })!.autoUpdate).toBeUndefined();
    expect(pluginStoreOf({ plugins: [], autoUpdate: false })!.autoUpdate).toBe(false);
  });
  it("an update needs an installed version", () => {
    const v = pluginStoreOf({ plugins: [storeRow({ update: { version: "2.0.0" } }), storeRow({ id: "b", installed: { version: "1.0.0" }, update: { version: "2.0.0" } })] })!;
    expect(v.plugins[0]!.update).toBeUndefined();
    expect(v.plugins[1]!.update).toEqual({ version: "2.0.0", auto: false });
  });
  it("searches case-folded over name, id, author and both summaries, within a category", () => {
    const rows = pluginStoreOf({ plugins: [storeRow(), storeRow({ id: "lark-signin", name: "Lark", author: "Bytes", summary: { en: "Sign in with Lark" }, categories: ["signin"] })] })!.plugins as StoreRow[];
    expect(storeMatches(rows, "ACME", undefined).map((r) => r.id)).toEqual(["acme-chat"]);
    expect(storeMatches(rows, "bytes", undefined).map((r) => r.id)).toEqual(["lark-signin"]);
    expect(storeMatches(rows, "提醒", undefined).map((r) => r.id)).toEqual(["acme-chat"]);
    expect(storeMatches(rows, "", "signin").map((r) => r.id)).toEqual(["lark-signin"]);
    expect(storeMatches(rows, "acme", "signin")).toEqual([]);
  });
});

describe.each(["en", "zh-CN"] as const)("#1538 Settings → Plugins → Browse (%s)", (locale) => {
  it("reads the store only once Browse is shown, with tabs that follow the ARIA pattern", async () => {
    act(() => setLocale(locale));
    const { api, calls } = await makeApi({ "/api/plugins/store": () => json({ plugins: [storeRow()] }) });
    render(<PluginsTabs api={api} onSignedOut={() => undefined} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((x) => x.textContent)).toEqual([t("plugins.tab.installed"), t("plugins.tab.browse")]);
    expect(screen.getByRole("tablist")).toHaveAccessibleName(t("plugins.tabs"));
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(calls).toContain("GET /api/plugins"));
    expect(calls.some((c) => c.includes("/api/plugins/store"))).toBe(false);
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(tabs[1]);
    expect(screen.getByTestId("plugins-panel-installed")).not.toBeVisible();
    const [row] = await screen.findAllByTestId("plugins-store-row");
    expect(within(row!).getByTestId("plugins-store-badge").textContent).toBe(t("plugins.badge.verified"));
    expect(within(row!).getByTestId("plugins-store-summary").textContent).toBe(locale === "zh-CN" ? "发送提醒到 Acme" : "Send alerts to Acme");
    expect(within(row!).getByTestId("plugins-store-author").textContent).toContain("Acme Ltd");
    expect(within(row!).getByTestId("plugins-store-grants").textContent).toContain("api.acme.example");
    expect(within(row!).getByTestId("plugins-store-install")).toHaveAccessibleDescription(/Acme Chat/);
  });

  it("search and category chips narrow the list and say how many are left", async () => {
    act(() => setLocale(locale));
    const { api } = await makeApi({ "/api/plugins/store": () => json({ plugins: [storeRow(), storeRow({ id: "lark", name: "Lark", summary: { en: "Sign in" }, categories: ["signin"] })] }) });
    render(<PluginsTabs api={api} onSignedOut={() => undefined} />);
    expect(await openBrowse()).toHaveLength(2);
    fireEvent.change(screen.getByTestId("plugins-store-search"), { target: { value: "lark" } });
    expect(screen.getAllByTestId("plugins-store-row")).toHaveLength(1);
    expect(screen.getByTestId("plugins-store-count").textContent).toBe(t("plugins.store.count", { count: 1 }));
    fireEvent.change(screen.getByTestId("plugins-store-search"), { target: { value: "" } });
    const notify = screen.getAllByTestId("plugins-store-category").find((c) => c.dataset.category === "notify")!;
    fireEvent.click(notify);
    expect(notify).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByTestId("plugins-store-row").map((r) => r.dataset.plugin)).toEqual(["acme-chat"]);
    fireEvent.change(screen.getByTestId("plugins-store-search"), { target: { value: "zzz" } });
    expect(screen.getByTestId("plugins-store-none").textContent).toBe(t("plugins.store.noMatch"));
  });

  it("Install opens the approval card on Installed with the package the server fetched", async () => {
    act(() => setLocale(locale));
    const { api, calls } = await makeApi({
      "/api/plugins/store": () => json({ plugins: [storeRow()] }),
      "/api/plugins/store/acme-chat/install": () => json({ pendingId: "p_9", badge: "verified", manifest }),
    });
    render(<PluginsTabs api={api} onSignedOut={() => undefined} />);
    const [row] = await openBrowse();
    fireEvent.click(within(row!).getByTestId("plugins-store-install"));
    await waitFor(() => expect(screen.getByTestId("plugins-tab-installed")).toHaveAttribute("aria-selected", "true"));
    expect(calls).toContain("POST /api/plugins/store/acme-chat/install");
    const card = await screen.findByTestId("plugins-install-card");
    expect(card).toBeVisible();
    expect(card.textContent).toContain("Acme Chat");
  });

  it("a refusal says why on the row; needs_2fa makes the list read-only", async () => {
    act(() => setLocale(locale));
    let answer = () => json({ code: "digest_mismatch" }, 502);
    const { api } = await makeApi({
      "/api/plugins/store": () => json({ plugins: [storeRow()] }),
      "/api/plugins/store/acme-chat/install": () => answer(),
    });
    render(<PluginsTabs api={api} onSignedOut={() => undefined} />);
    const [row] = await openBrowse();
    fireEvent.click(within(row!).getByTestId("plugins-store-install"));
    expect((await within(row!).findByTestId("plugins-store-row-error")).textContent).toBe(t("plugins.install.err.digest_mismatch"));
    expect(within(row!).getByTestId("plugins-store-install")).toHaveAccessibleDescription(new RegExp(t("plugins.install.err.digest_mismatch").slice(0, 10)));
    answer = () => json({ code: "needs_2fa" }, 403);
    fireEvent.click(within(row!).getByTestId("plugins-store-install"));
    await waitFor(() => expect(within(screen.getByTestId("plugins-store")).getByTestId("plugins-store-needs2fa")).toBeTruthy());
    expect(within(row!).getByTestId("plugins-store-install")).toHaveAttribute("aria-disabled", "true");
  });

  it("an installed row with a newer version offers Update, which opens that row's update card", async () => {
    act(() => setLocale(locale));
    const { api, calls } = await makeApi({
      "/api/plugins": () => json({ docker: true, plugins: [installed()] }),
      "/api/plugins/store": () => json({ plugins: [storeRow({ id: "kook", name: "Kook", installed: { version: "1.0.0" }, update: { version: "1.1.0" } })] }),
      "/api/plugins/store/kook/install": (_m, body) => {
        expect(body).toEqual({ version: "1.1.0" });
        return json({ pendingId: "p_u", badge: "verified", manifest: { ...manifest, id: "kook", name: "Kook", version: "1.1.0" }, update: { from: "1.0.0", moreGrants: false } });
      },
    });
    render(<PluginsTabs api={api} onSignedOut={() => undefined} />);
    await screen.findAllByTestId("plugins-row");
    const [row] = await openBrowse();
    expect(within(row!).getByTestId("plugins-store-installed").textContent).toBe(t("plugins.store.installed", { version: "1.0.0" }));
    expect(within(row!).queryByTestId("plugins-store-install")).toBeNull();
    fireEvent.click(within(row!).getByTestId("plugins-store-update"));
    await waitFor(() => expect(screen.getByTestId("plugins-tab-installed")).toHaveAttribute("aria-selected", "true"));
    expect(calls).toContain("POST /api/plugins/store/kook/install");
    const installedRow = screen.getAllByTestId("plugins-row").find((r) => r.dataset.plugin === "kook")!;
    expect(await within(installedRow).findByTestId("plugins-update-confirm")).toBeVisible();
  });

  it("says when the list is stale, offline, or not served", async () => {
    act(() => setLocale(locale));
    let body: () => Response = () => json({ stale: true, plugins: [storeRow()] });
    const { api } = await makeApi({ "/api/plugins/store": () => body() });
    const r = render(<PluginsTabs api={api} onSignedOut={() => undefined} />);
    await openBrowse();
    expect(screen.getByTestId("plugins-store-stale").textContent).toBe(t("plugins.store.stale"));
    body = () => json({ offline: true, plugins: [] });
    fireEvent.click(screen.getByTestId("plugins-store-refresh"));
    expect((await screen.findByTestId("plugins-store-offline")).textContent).toBe(t("plugins.store.offline"));
    expect(screen.queryByTestId("plugins-store-none")).toBeNull();
    r.unmount();
    body = () => json({ error: "missing" }, 404);
    render(<PluginsTabs api={api} onSignedOut={() => undefined} />);
    fireEvent.click(screen.getByTestId("plugins-tab-browse"));
    expect((await screen.findByTestId("plugins-store-unserved")).textContent).toBe(t("plugins.store.unserved"));
  });
  it("the Automatic updates switch sends {on}, shows what the server kept, and says when a change fails (§5.2)", async () => {
    act(() => setLocale(locale));
    const bodies: unknown[] = [];
    let answer: (b: unknown) => Response = (b) => json({ autoUpdate: (b as { on: boolean }).on });
    const { api, calls } = await makeApi({
      "/api/plugins/store": () => json({ autoUpdate: true, plugins: [storeRow()] }),
      "/api/plugins/store/auto-update": (m, b) => { bodies.push([m, b]); return answer(b); },
    });
    render(<PluginsTabs api={api} onSignedOut={() => undefined} />);
    await openBrowse();
    const sw = screen.getByRole("switch", { name: t("plugins.store.autoUpdate") });
    expect(sw).toBe(screen.getByTestId("plugins-store-autoupdate"));
    expect(sw).toBeChecked();
    expect(sw).toHaveAccessibleDescription(t("plugins.store.autoUpdateHint"));
    fireEvent.click(sw);
    await waitFor(() => expect(sw).not.toBeChecked());
    expect(bodies).toEqual([["PUT", { on: false }]]);
    expect(calls).toContain("PUT /api/plugins/store/auto-update");
    answer = () => json({ code: "internal" }, 500);
    fireEvent.click(sw);
    expect((await screen.findByTestId("plugins-store-autoupdate-error")).textContent).toBe(t("plugins.store.autoUpdateFailed"));
    expect(sw).not.toBeChecked();
    expect(sw).toHaveAccessibleDescription(new RegExp(t("plugins.store.autoUpdateFailed").slice(0, 8)));
    answer = (b) => json({ autoUpdate: (b as { on: boolean }).on });
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toBeChecked());
    expect(screen.queryByTestId("plugins-store-autoupdate-error")).toBeNull();
  });
  it("needs_2fa leaves the switch read-only; no switch when the server doesn't report it", async () => {
    act(() => setLocale(locale));
    let n = 0;
    const { api } = await makeApi({
      "/api/plugins/store": () => json({ autoUpdate: false, plugins: [storeRow()] }),
      "/api/plugins/store/auto-update": () => { n++; return json({ code: "needs_2fa" }, 403); },
    });
    const r = render(<PluginsTabs api={api} onSignedOut={() => undefined} />);
    await openBrowse();
    const sw = screen.getByTestId("plugins-store-autoupdate");
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute("aria-disabled", "true"));
    expect(sw).not.toBeChecked();
    expect(sw).toHaveAccessibleDescription(new RegExp(t("plugins.needs2fa").slice(0, 8)));
    fireEvent.click(sw);
    expect(n).toBe(1);
    expect(screen.queryByTestId("plugins-store-autoupdate-error")).toBeNull();
    r.unmount();
    const other = await makeApi({ "/api/plugins/store": () => json({ plugins: [storeRow()] }) });
    render(<PluginsTabs api={other.api} onSignedOut={() => undefined} />);
    await openBrowse();
    expect(screen.queryByTestId("plugins-store-autoupdate")).toBeNull();
  });
});
