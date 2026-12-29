// #1440 step 3 slice 1 [automapal-orcie-fe-3]: Settings → Plugins, the installed plugins block (docs/design/plugins-settings-ui.md
// §1, §2, §9), en + zh-CN. Fails on main: the block, its strings and api.plugins() don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api, pluginRowOf } from "../../src/api";
import { PLUGINS_POLL_MS, PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
type Row = Record<string, unknown>;
const plugin = (id: string, over: Row = {}): Row => ({
  id, name: id === "okta" ? "Okta sign-in" : id === "ntfy" ? "ntfy" : `Plugin ${id}`, version: "1.2.0", author: "Example", badge: "verified",
  state: "off", signInOnly: 0, grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [], ...over,
});

type Server = { docker: boolean; plugins: Row[] };
async function setup(server: Server, opts: { twoFactor?: boolean; enable?: (id: string) => Promise<Response> | Response; disable?: (id: string) => Promise<Response> | Response; list?: () => Response } = {}) {
  const calls: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/plugins" && method === "GET") { calls.push("list"); return opts.list ? opts.list() : json(server); }
    const m = /^\/api\/plugins\/([^/]+)\/(enable|disable)$/.exec(u);
    if (m && method === "POST") {
      const id = decodeURIComponent(m[1]!);
      calls.push(`${m[2]} ${id}`);
      const answer = m[2] === "enable" ? opts.enable : opts.disable;
      if (answer) return answer(id);
      const row = server.plugins.find((p) => p.id === id)!;
      row.state = m[2] === "enable" ? "starting" : "off";
      return json(row);
    }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  const signedOut = vi.fn();
  const r = render(<PluginsInstalledSection api={api} onSignedOut={signedOut} twoFactor={opts.twoFactor} />);
  return { api, calls, signedOut, ...r };
}
const rowOf = (id: string) => screen.getAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === id)!;
const switchOf = (id: string) => within(rowOf(id)).getByTestId("plugins-switch") as HTMLInputElement;
const stateOf = (id: string) => within(rowOf(id)).getByTestId("plugins-state");
const deferred = () => { let resolve!: (r: Response) => void; const p = new Promise<Response>((r) => { resolve = r; }); return { p, resolve }; };

afterEach(() => { vi.useRealTimers(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1440 installed plugins (%s)", (locale) => {
  it("lists each plugin with its badge, its state text and a labelled switch, inside a labelled section", async () => {
    act(() => setLocale(locale));
    await setup({ docker: true, plugins: [
      plugin("okta", { state: "running" }), plugin("ntfy", { badge: "unsigned", state: "off" }), plugin("p3", { badge: "unverified", state: "starting" }),
      plugin("p4", { state: "restarting", restartTry: 3 }), plugin("p5", { state: "failing", exitCode: 137 }), plugin("p6", { state: "needsDocker" }),
      plugin("p7", { state: "unapproved" }), plugin("p8", { state: "held", held: { version: "1.3.0", newGrants: {} } }),
      plugin("p9", { state: "running", held: { version: "1.3.0", newGrants: {} } }), plugin("p10", { badge: "mystery" }),
    ] });
    const section = await screen.findByRole("region", { name: t("plugins.heading") });
    expect(await within(section).findAllByTestId("plugins-row")).toHaveLength(10);
    expect(stateOf("okta").textContent).toBe(t("plugins.state.running"));
    expect(stateOf("ntfy").textContent).toBe(t("plugins.state.off"));
    expect(stateOf("p3").textContent).toBe(t("plugins.state.starting"));
    expect(stateOf("p4").textContent).toBe(t("plugins.state.restarting", { n: 3 }));
    expect(stateOf("p5").textContent).toBe(`${t("plugins.state.failing")} · ${t("plugins.state.failingCode", { code: 137 })}`);
    expect(stateOf("p6").textContent).toBe(t("plugins.state.needsDocker"));
    expect(stateOf("p7").textContent).toBe(t("plugins.state.unapproved"));
    expect(stateOf("p8").textContent).toBe(t("plugins.state.held"));
    expect(stateOf("p9").textContent).toBe(`${t("plugins.state.held")} · ${t("plugins.state.running")}`);
    // The switch is named "Run {name}" and checked while the plugin is on (a held update's old version keeps running).
    expect(screen.getByRole("switch", { name: t("plugins.switch", { name: "Okta sign-in" }) })).toBe(switchOf("okta"));
    expect(["okta", "p3", "p4", "p8", "p9"].map((id) => switchOf(id).checked)).toEqual([true, true, true, true, true]);
    expect(["ntfy", "p5", "p6", "p7"].map((id) => switchOf(id).checked)).toEqual([false, false, false, false]);
    // Badges: an unknown one is shown as Unsigned; Unverified and Unsigned say why in a description.
    const badge = (id: string) => within(rowOf(id)).getByTestId("plugins-badge");
    expect(badge("okta").textContent).toBe(t("plugins.badge.verified"));
    expect(badge("okta").getAttribute("aria-describedby")).toBeNull();
    expect(badge("p10").getAttribute("data-badge")).toBe("unsigned");
    expect(badge("ntfy").textContent).toBe(t("plugins.badge.unsigned"));
    expect(document.getElementById(badge("ntfy").getAttribute("aria-describedby")!)!.textContent).toBe(t("plugins.badge.unsigned.hint"));
    expect(document.getElementById(badge("p3").getAttribute("aria-describedby")!)!.textContent).toBe(t("plugins.badge.unverified.hint"));
    // Ids and versions are code, plain text.
    expect(within(rowOf("okta")).getAllByText((_, el) => el?.tagName === "CODE").map((c) => c.textContent)).toEqual(["okta", "1.2.0"]);
    // No Docker, not approved: the switch is aria-disabled and says why; pressing it calls nothing.
    for (const id of ["p6", "p7"]) {
      expect(switchOf(id).getAttribute("aria-disabled")).toBe("true");
      expect(switchOf(id).getAttribute("aria-describedby")).toBe(stateOf(id).id);
    }
    expect(within(rowOf("p5")).getByTestId("plugins-restart").textContent).toBe(t("plugins.restart"));
    expect(within(rowOf("okta")).queryByTestId("plugins-restart")).toBeNull();
  });

  it("moves the switch at once, keeps it there while the call runs, drops a second press, and moves it back with an alert on failure", async () => {
    act(() => setLocale(locale));
    const answer = deferred();
    const { calls } = await setup({ docker: true, plugins: [plugin("ntfy")] }, { enable: () => answer.p });
    await screen.findAllByTestId("plugins-row");
    switchOf("ntfy").focus();
    fireEvent.click(switchOf("ntfy"));
    expect(switchOf("ntfy").checked).toBe(true);
    expect(stateOf("ntfy").textContent).toBe(t("plugins.state.starting"));
    expect(switchOf("ntfy").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("plugins-busy").textContent).toBe(t("common.confirm.busy"));
    fireEvent.click(switchOf("ntfy"));
    expect(calls.filter((c) => c.startsWith("enable"))).toEqual(["enable ntfy"]);
    answer.resolve(json({ error: "plugin_failed" }, 500));
    await waitFor(() => expect(switchOf("ntfy").checked).toBe(false));
    expect(stateOf("ntfy").textContent).toBe(t("plugins.state.off"));
    const note = screen.getByTestId("plugins-note");
    expect(note.getAttribute("role")).toBe("alert");
    expect(note.textContent).toBe(t("plugins.switch.failedOn", { name: "ntfy" }));
    expect(switchOf("ntfy").getAttribute("aria-describedby")).toContain(note.id);
    expect(document.activeElement).toBe(switchOf("ntfy"));
    expect(screen.getByTestId("plugins-busy").textContent).toBe("");
  });

  it("asks before turning off a plugin people sign in with only: Cancel first, Escape closes it, Turn off turns it off", async () => {
    act(() => setLocale(locale));
    const { calls } = await setup({ docker: true, plugins: [plugin("okta", { state: "running", signInOnly: 3 })] });
    await screen.findAllByTestId("plugins-row");
    // Focus is on the switch, as after Space in a browser: the switch stays enabled, and Cancel must still take focus.
    switchOf("okta").focus();
    fireEvent.click(switchOf("okta"));
    const card = await screen.findByTestId("plugins-disable-confirm");
    expect(card.textContent).toContain(t("plugins.disable.warnSignIn", { count: 3, name: "Okta sign-in" }));
    await waitFor(() => expect(document.activeElement).toBe(within(card).getByTestId("plugins-disable-no")));
    expect(switchOf("okta").checked).toBe(true);
    fireEvent.keyDown(within(card).getByTestId("plugins-disable-no"), { key: "Escape" });
    expect(screen.queryByTestId("plugins-disable-confirm")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(switchOf("okta")));
    expect(calls.some((c) => c.startsWith("disable"))).toBe(false);

    fireEvent.click(switchOf("okta"));
    fireEvent.click(within(await screen.findByTestId("plugins-disable-confirm")).getByTestId("plugins-disable-no"));
    expect(screen.queryByTestId("plugins-disable-confirm")).toBeNull();
    expect(calls.some((c) => c.startsWith("disable"))).toBe(false);

    fireEvent.click(switchOf("okta"));
    fireEvent.click(within(await screen.findByTestId("plugins-disable-confirm")).getByTestId("plugins-disable-yes"));
    await waitFor(() => expect(stateOf("okta").textContent).toBe(t("plugins.state.off")));
    expect(calls.filter((c) => c.startsWith("disable"))).toEqual(["disable okta"]);
    await waitFor(() => expect(document.activeElement).toBe(switchOf("okta")));
  });

  it("turns off a plugin no one signs in with only without asking, and Start again starts a failing one", async () => {
    act(() => setLocale(locale));
    const { calls } = await setup({ docker: true, plugins: [plugin("ntfy", { state: "running" }), plugin("p5", { state: "failing" })] });
    await screen.findAllByTestId("plugins-row");
    fireEvent.click(switchOf("ntfy"));
    expect(screen.queryByTestId("plugins-disable-confirm")).toBeNull();
    await waitFor(() => expect(stateOf("ntfy").textContent).toBe(t("plugins.state.off")));
    fireEvent.click(within(rowOf("p5")).getByTestId("plugins-restart"));
    await waitFor(() => expect(stateOf("p5").textContent).toBe(t("plugins.state.starting")));
    expect(calls.filter((c) => c !== "list")).toEqual(["disable ntfy", "enable p5"]);
    expect(within(rowOf("p5")).queryByTestId("plugins-restart")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(switchOf("p5")));
  });

  it("is read-only without two-step sign-in, except that a running plugin can still be turned off", async () => {
    act(() => setLocale(locale));
    const { calls } = await setup({ docker: true, plugins: [plugin("ntfy"), plugin("okta", { state: "running" }), plugin("p5", { state: "failing" })] }, { twoFactor: false });
    await screen.findAllByTestId("plugins-row");
    const note = screen.getByTestId("plugins-needs2fa");
    expect(note.textContent).toBe(t("plugins.needs2fa"));
    expect(switchOf("ntfy").getAttribute("aria-disabled")).toBe("true");
    expect(switchOf("ntfy").getAttribute("aria-describedby")).toBe(note.id);
    expect(within(rowOf("p5")).getByTestId("plugins-restart").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(switchOf("ntfy"));
    fireEvent.click(within(rowOf("p5")).getByTestId("plugins-restart"));
    expect(switchOf("okta").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(switchOf("okta"));
    await waitFor(() => expect(stateOf("okta").textContent).toBe(t("plugins.state.off")));
    expect(calls.filter((c) => c !== "list")).toEqual(["disable okta"]);
  });

  it("becomes read-only when the server refuses to turn one on for want of two-step sign-in", async () => {
    act(() => setLocale(locale));
    await setup({ docker: true, plugins: [plugin("ntfy")] }, { enable: () => json({ code: "needs_2fa", error: "Two-step sign-in is needed" }, 403) });
    await screen.findAllByTestId("plugins-row");
    fireEvent.click(switchOf("ntfy"));
    expect((await screen.findByTestId("plugins-needs2fa")).textContent).toBe(t("plugins.needs2fa"));
    expect(switchOf("ntfy").checked).toBe(false);
    expect(switchOf("ntfy").getAttribute("aria-disabled")).toBe("true");
  });

  it("says when the server doesn't serve plugins, when the list can't be read, when none are installed, and when Docker is missing", async () => {
    act(() => setLocale(locale));
    const a = await setup({ docker: true, plugins: [] }, { list: () => json({ error: "missing" }, 404) });
    expect((await screen.findByTestId("plugins-unserved")).textContent).toBe(t("plugins.unserved"));
    a.unmount();
    const b = await setup({ docker: true, plugins: [] }, { list: () => json({ error: "boom" }, 500) });
    const error = await screen.findByTestId("plugins-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toBe(t("plugins.loadFailed"));
    expect(screen.queryByTestId("plugins-loading")).toBeNull();
    b.unmount();
    const c = await setup({ docker: true, plugins: [] });
    expect(screen.getByTestId("plugins-loading").getAttribute("role")).toBe("status");
    expect((await screen.findByTestId("plugins-none")).textContent).toBe(t("plugins.none"));
    c.unmount();
    await setup({ docker: false, plugins: [plugin("ntfy", { state: "needsDocker" })] });
    const docker = await screen.findByTestId("plugins-needs-docker");
    expect(docker.getAttribute("role")).toBe("note");
    expect(docker.textContent).toBe(t("plugins.needDocker"));
  });

  it("signs out on a 401", async () => {
    act(() => setLocale(locale));
    const { signedOut } = await setup({ docker: true, plugins: [] }, { list: () => json({ error: "signed_out", code: "session_expired" }, 401) });
    await waitFor(() => expect(signedOut).toHaveBeenCalled());
  });

  it("reads the list again every 5 s and says only a crash, a start finishing and Docker going", async () => {
    act(() => setLocale(locale));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server: Server = { docker: true, plugins: [plugin("okta", { state: "starting" }), plugin("ntfy", { state: "running" }), plugin("p3", { state: "running" })] };
    const { calls } = await setup(server);
    await screen.findAllByTestId("plugins-row");
    const live = screen.getByTestId("plugins-live");
    expect(live.getAttribute("aria-live")).toBe("polite");
    server.plugins[0]!.state = "running"; server.plugins[1]!.state = "failing"; server.plugins[2]!.state = "restarting";
    act(() => { vi.advanceTimersByTime(PLUGINS_POLL_MS); });
    await waitFor(() => expect(stateOf("ntfy").textContent).toBe(t("plugins.state.failing")));
    expect(calls.filter((c) => c === "list")).toHaveLength(2);
    expect(live.textContent).toBe(`${t("plugins.live.running", { name: "Okta sign-in" })} ${t("plugins.live.failing", { name: "ntfy" })}`);
    server.docker = false; server.plugins[2]!.state = "needsDocker";
    act(() => { vi.advanceTimersByTime(PLUGINS_POLL_MS); });
    await waitFor(() => expect(live.textContent).toBe(t("plugins.needDocker")));
    expect(screen.getByTestId("plugins-needs-docker")).toBeTruthy();
  });
});

describe("#1440 pluginRowOf", () => {
  it("keeps well-formed rows, drops malformed ones, and never shows an unknown badge as Verified", () => {
    expect(pluginRowOf(plugin("okta", { state: "running", restartTry: 2, exitCode: 1, pendingId: "p_1", held: { version: "2.0.0", newGrants: { people: ["link", "other"] } } })))
      .toMatchObject({ id: "okta", state: "running", badge: "verified", restartTry: 2, exitCode: 1, pendingId: "p_1", held: { version: "2.0.0", newGrants: { people: ["link"] } } });
    expect(pluginRowOf(plugin("x", { state: "exploded" }))).toBeUndefined();
    expect(pluginRowOf(plugin("", {}))).toBeUndefined();
    expect(pluginRowOf({ ...plugin("x"), name: 3 })).toBeUndefined();
    expect(pluginRowOf(null)).toBeUndefined();
    expect(pluginRowOf(plugin("x", { badge: "trusted" }))!.badge).toBe("unsigned");
    expect(pluginRowOf(plugin("x", { pendingId: "../etc", signInOnly: -1 }))).not.toHaveProperty("pendingId");
    expect(pluginRowOf(plugin("x", { signInOnly: -1 }))!.signInOnly).toBe(0);
  });
});
