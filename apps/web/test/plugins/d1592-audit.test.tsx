// #1592 acceptance audit (Q38), web half [automapal-orcie-fe-3]: one test per criterion of the issue, against main as it is. A plain
// `it` is a criterion main meets; an `it.fails` would mark a gap, with the reason on the line above it. The server half (the 410
// itself and its test) is packages/server/test/plugins/d1592-audit.test.ts.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";
import { PluginInstall } from "../../src/PluginInstall";
import { PLUGINS_POLL_MS, PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
type Row = Record<string, unknown>;
type Call = { method: string; url: string };
const noGrants = () => ({ ports: {}, net: [] as string[], secrets: [] as string[], people: [] as string[] });
const manifest = { id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme Ltd", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM" }] }, net: ["api.acme.example"], secrets: [] };
const plugin = (id: string, over: Row = {}): Row => ({
  id, name: id === "ntfy" ? "ntfy" : `Plugin ${id}`, version: "1.2.0", author: "Example", badge: "verified",
  state: "running", signInOnly: 0, grants: noGrants(), slots: [], ...over,
});

async function apiOf(answer: (c: Call) => Response | undefined) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    const c = { method, url: u };
    calls.push(c);
    return answer(c) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}
const rowOf = (id: string) => screen.getAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === id)!;
const inRow = (id: string, testid: string) => within(rowOf(id)).getByTestId(testid);

afterEach(() => { vi.useRealTimers(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1592 audit (%s)", (locale) => {
  it("1. a 410 on approve shows \"This upload expired after 30 minutes. Choose the file again.\", not the generic failure", async () => {
    act(() => setLocale(locale));
    const { api, calls } = await apiOf((c) => {
      if (c.method === "GET" && c.url === "/api/plugins") return json({ docker: true, plugins: [] });
      if (c.method === "GET" && c.url === "/api/plugins/packages/p_7") return json({ pendingId: "p_7", badge: "verified", manifest });
      if (c.method === "POST" && c.url === "/api/plugins/acme-chat/approve") return json({ error: "expired", code: "expired" }, 410);
      return undefined;
    });
    render(<PluginInstall api={api} onSignedOut={() => undefined} review={{ pendingId: "p_7", seq: 1 }} />);
    fireEvent.click(within(await screen.findByTestId("plugins-approve")).getByTestId("plugins-approve-submit"));
    const err = await screen.findByTestId("plugins-install-error");
    expect(calls.filter((c) => c.method === "POST" && c.url === "/api/plugins/acme-chat/approve")).toHaveLength(1);
    expect(err.textContent).toBe((locale === "en" ? en : zh)["plugins.approve.expired"]);
    expect(err.textContent).not.toBe(t("plugins.install.err.other"));
    expect(err.getAttribute("role")).toBe("alert");
    expect(en["plugins.approve.expired"]).toBe("This upload expired after 30 minutes. Choose the file again.");
  });

  it("2. \"<name> is now version <v>\" shows on screen when the new version starts on a later refresh, as well as in the live region", async () => {
    act(() => setLocale(locale));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = { docker: true, plugins: [plugin("ntfy"), plugin("okta")] };
    const { api } = await apiOf((c) => {
      if (c.method === "GET" && c.url === "/api/plugins") return json(server);
      if (c.method === "POST" && c.url === "/api/plugins/packages") {
        return json({ pendingId: "pend_1", manifest: { ...manifest, id: "ntfy", name: "ntfy", version: "1.3.0" }, badge: "verified",
          update: { from: "1.2.0", moreGrants: false, newGrants: noGrants() } });
      }
      if (c.method === "POST" && c.url === "/api/plugins/ntfy/approve") {
        server.plugins = [plugin("ntfy", { version: "1.3.0", state: "starting" }), plugin("okta")];
        return json(server.plugins[0]);
      }
      return undefined;
    });
    render(<PluginsInstalledSection api={api} onSignedOut={() => undefined} />);
    await screen.findAllByTestId("plugins-row");
    fireEvent.click(inRow("ntfy", "plugins-update"));
    const input = inRow("ntfy", "plugins-install-file") as HTMLInputElement;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "ntfy-1.3.0.orcieplugin")] });
    fireEvent.change(input);
    fireEvent.click(inRow("ntfy", "plugins-install-check"));
    fireEvent.click(await within(inRow("ntfy", "plugins-install-card")).findByTestId("plugins-update-confirm"));
    await waitFor(() => expect(within(rowOf("ntfy")).queryByTestId("plugins-install-card")).toBeNull());
    const done = t("plugins.update.done", { name: "ntfy", version: "1.3.0" });
    expect(document.body.textContent).not.toContain(done); // still starting: nothing to say yet
    server.plugins = [plugin("ntfy", { version: "1.3.0", state: "running" }), plugin("okta")];
    act(() => { vi.advanceTimersByTime(PLUGINS_POLL_MS); });
    const line = await waitFor(() => inRow("ntfy", "plugins-update-done"));
    expect(line.textContent).toBe(done);
    expect(line.closest(".sr-only")).toBeNull();
    expect(line.getAttribute("aria-hidden")).toBeNull();
    expect(line.hidden).toBe(false);
    expect(screen.getByTestId("plugins-live").textContent).toContain(done);
  });
});

describe("#1592 audit: the tests", () => {
  it("3. a unit test checks the visible done line, against the sr-only region, in en and zh-CN", () => {
    const src = readFileSync(resolve(__dirname, "fe-1592-update-done-visible.test.tsx"), "utf8");
    expect(src).toMatch(/describe\.each\(\["en", "zh-CN"\] as const\)/);
    expect(src).toContain('inRow("ntfy", "plugins-update-done")');
    expect(src).toContain("expect(line.textContent).toBe(done);");
    expect(src).toContain('expect(line.closest(".sr-only")).toBeNull();');
    expect(src).toMatch(/expect\(screen\.getByTestId\("plugins-live"\)\.textContent\)\.toContain\(done\)/);
  });
});
