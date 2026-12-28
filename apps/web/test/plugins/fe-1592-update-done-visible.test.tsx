// #1592 item 2 [automapal-orcie-frontend]: "{name} is now version {version}." after an update the page sees finish on a poll is shown
// on the plugin's row (`plugins-update-done`), not only in the sr-only live region, which still says it; en + zh-CN.
// Fails on main: there the text is only in `plugins-live`.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { PLUGINS_POLL_MS, PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
type Row = Record<string, unknown>;
const noGrants = () => ({ ports: {}, net: [] as string[], secrets: [] as string[], people: [] as string[] });
const plugin = (id: string, over: Row = {}): Row => ({
  id, name: id === "okta" ? "Okta sign-in" : id === "ntfy" ? "ntfy" : `Plugin ${id}`, version: "1.2.0", author: "Example", badge: "verified",
  state: "running", signInOnly: 0, grants: noGrants(), slots: [], ...over,
});
const TOKEN = { name: "NTFY_TOKEN", label: "ntfy token", hosts: ["ntfy.sh"] };
const ntfy = (over: Row = {}) => plugin("ntfy", {
  grants: { ports: { notify: [{ id: "push", label: "ntfy" }] }, net: ["ntfy.sh"], secrets: ["NTFY_TOKEN"], people: [] },
  slots: [{ ...TOKEN, set: false }], ...over,
});
const pkg = (over: Row = {}, manifest: Row = {}) => ({
  pendingId: "pend_1", manifest: { id: "ntfy", name: "ntfy", version: "1.3.0", ...manifest }, badge: "verified", ...over,
});

type Call = { method: string; url: string; body?: unknown };
type Answer = (c: Call) => Promise<Response> | Response | undefined;
async function setup(plugins: Row[], answer: Answer = () => undefined) {
  const calls: Call[] = [];
  const server = { docker: true, plugins };
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    const c: Call = { method, url: u, ...(body !== undefined ? { body } : {}) };
    calls.push(c);
    const a = await answer(c);
    if (a) return a;
    if (u === "/api/plugins" && method === "GET") return json(server);
    if (method === "DELETE" && u.startsWith("/api/plugins/packages/")) return new Response(null, { status: 204 });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  const r = render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
  await screen.findAllByTestId("plugins-row");
  return { api, calls, server, ...r };
}
const rowOf = (id: string) => screen.getAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === id)!;
const inRow = (id: string, testid: string) => within(rowOf(id)).getByTestId(testid);
const pickFile = (id: string) => {
  const input = inRow(id, "plugins-install-file") as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "ntfy-1.3.0.orcieplugin")] });
  fireEvent.change(input);
  fireEvent.click(inRow(id, "plugins-install-check"));
};

afterEach(() => { vi.useRealTimers(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1592 a finished update shows on its row (%s)", (locale) => {
  it("shows the done line on the updated row once the new version runs, keeps the live region, and drops the line on the next switch", async () => {
    act(() => setLocale(locale));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server } = await setup([ntfy(), plugin("okta")], (c) => {
      if (c.method === "POST" && c.url === "/api/plugins/packages") return json(pkg({ update: { from: "1.2.0", moreGrants: false, newGrants: noGrants() } }));
      if (c.method === "POST" && c.url === "/api/plugins/ntfy/approve") { server.plugins = [ntfy({ version: "1.3.0", state: "starting" }), plugin("okta")]; return json(server.plugins[0]); }
      if (c.method === "POST" && c.url === "/api/plugins/ntfy/disable") return json(ntfy({ version: "1.3.0", state: "off" }));
      return undefined;
    });
    fireEvent.click(inRow("ntfy", "plugins-update"));
    pickFile("ntfy");
    fireEvent.click(await within(inRow("ntfy", "plugins-install-card")).findByTestId("plugins-update-confirm"));
    await waitFor(() => expect(within(rowOf("ntfy")).queryByTestId("plugins-install-card")).toBeNull());
    expect(within(rowOf("ntfy")).queryByTestId("plugins-update-done")).toBeNull();
    server.plugins = [ntfy({ version: "1.3.0", state: "running" }), plugin("okta")];
    act(() => { vi.advanceTimersByTime(PLUGINS_POLL_MS); });
    const done = t("plugins.update.done", { name: "ntfy", version: "1.3.0" });
    const line = await waitFor(() => inRow("ntfy", "plugins-update-done"));
    expect(line.textContent).toBe(done);
    expect(line.getAttribute("role")).toBeNull();
    expect(line.closest(".sr-only")).toBeNull();
    expect(within(rowOf("okta")).queryByTestId("plugins-update-done")).toBeNull();
    expect(screen.getByTestId("plugins-live").textContent).toContain(done);
    fireEvent.click(inRow("ntfy", "plugins-switch"));
    await waitFor(() => expect(within(rowOf("ntfy")).queryByTestId("plugins-update-done")).toBeNull());
  });
});
