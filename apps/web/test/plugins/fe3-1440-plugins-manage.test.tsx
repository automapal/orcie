// #1440 step 3 slice 3 [automapal-orcie-fe-3]: an installed plugin's Settings (grants, secret slots with Save/Clear), Update (same
// grants, more grants or held, downgrade, rolled back) and Remove (docs/design/plugins-settings-ui.md §4, §5, §9), en + zh-CN.
// Fails on main: PluginManage, its strings and the api calls it makes don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { compareVersions, unionGrants } from "../../src/PluginManage";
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
const said = (calls: Call[], method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);
const rowOf = (id: string) => screen.getAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === id)!;
const inRow = (id: string, testid: string) => within(rowOf(id)).getByTestId(testid);
const deferred = () => { let resolve!: (r: Response) => void; const p = new Promise<Response>((r) => { resolve = r; }); return { p, resolve }; };
const note = () => screen.getByTestId("plugins-note");
const pickFile = (id: string) => {
  const input = inRow(id, "plugins-install-file") as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "ntfy-1.3.0.orcieplugin")] });
  fireEvent.change(input);
  fireEvent.click(inRow(id, "plugins-install-check"));
};

afterEach(() => { vi.useRealTimers(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1440 manage an installed plugin (%s)", (locale) => {
  it("Settings is a disclosure with the approved grants and each secret slot; an unapproved row has Remove only", async () => {
    act(() => setLocale(locale));
    await setup([ntfy(), plugin("p7", { state: "unapproved" })]);
    const settings = inRow("ntfy", "plugins-settings");
    expect(settings.textContent).toBe(t("plugins.settings"));
    expect(settings.getAttribute("aria-expanded")).toBe("false");
    expect(within(rowOf("ntfy")).queryByTestId("plugins-secret")).toBeNull();
    fireEvent.click(settings);
    expect(settings.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(settings.getAttribute("aria-controls")!)!;
    expect([...panel.querySelectorAll("[data-grant]")].map((l) => [l.getAttribute("data-grant"), l.textContent])).toEqual([
      ["port:notify:push", t("plugins.grant.notify", { label: "ntfy" })],
      ["net:ntfy.sh", t("plugins.grant.net", { host: "ntfy.sh" })],
      ["secret:NTFY_TOKEN", t("plugins.grant.secret", { label: "ntfy token", secret: "NTFY_TOKEN", hosts: "ntfy.sh" })],
    ]);
    const slot = within(panel).getByTestId("plugins-secret");
    expect(slot.getAttribute("data-secret")).toBe("NTFY_TOKEN");
    expect(within(slot).getByTestId("plugins-secret-state").textContent).toBe(`${t("plugins.secret.notSet")} · ${t("plugins.secret.notSetRunning")}`);
    expect(within(slot).getByLabelText(t("plugins.secret.value", { label: "ntfy token" }))).toBe(within(slot).getByTestId("plugins-secret-input"));
    expect((within(slot).getByTestId("plugins-secret-input") as HTMLInputElement).type).toBe("password");
    expect(within(slot).queryByTestId("plugins-secret-clear")).toBeNull();
    fireEvent.click(settings);
    expect(within(rowOf("ntfy")).queryByTestId("plugins-secret")).toBeNull();
    for (const id of ["plugins-settings", "plugins-update"]) expect(within(rowOf("p7")).queryByTestId(id)).toBeNull();
    expect(inRow("p7", "plugins-remove").textContent).toBe(t("plugins.remove"));
  });

  it("Save sends the value once and empties the field at once; an empty field sends nothing; a failure is an alert", async () => {
    act(() => setLocale(locale));
    const put = deferred();
    let n = 0;
    const { calls } = await setup([ntfy()], (c) => (c.method === "PUT" ? (n++ === 0 ? put.p : json({ error: "nope" }, 500)) : undefined));
    fireEvent.click(inRow("ntfy", "plugins-settings"));
    const input = inRow("ntfy", "plugins-secret-input") as HTMLInputElement;
    fireEvent.click(inRow("ntfy", "plugins-secret-save"));
    expect(said(calls, "PUT", "/api/plugins/ntfy/secrets/NTFY_TOKEN")).toHaveLength(0);
    input.value = "canary-ntfy-secret";
    fireEvent.click(inRow("ntfy", "plugins-secret-save"));
    expect(input.value).toBe("");
    expect(said(calls, "PUT", "/api/plugins/ntfy/secrets/NTFY_TOKEN").map((c) => c.body)).toEqual([{ value: "canary-ntfy-secret" }]);
    put.resolve(json({ name: "NTFY_TOKEN", set: true, setAt: new Date().toISOString() }));
    await waitFor(() => expect(inRow("ntfy", "plugins-secret-state").getAttribute("data-set")).toBe("true"));
    expect(note().getAttribute("role")).toBe("status");
    expect(note().textContent).toBe(t("plugins.secret.saved", { label: "ntfy token" }));
    expect(input.getAttribute("aria-describedby")).toContain(note().id);
    expect(document.body.innerHTML).not.toContain("canary-ntfy-secret");
    input.value = "second-value";
    fireEvent.click(inRow("ntfy", "plugins-secret-save"));
    expect(input.value).toBe("");
    await waitFor(() => expect(note().getAttribute("role")).toBe("alert"));
    expect(note().textContent).toBe(t("plugins.secret.saveFailed", { label: "ntfy token" }));
    expect(inRow("ntfy", "plugins-secret-state").getAttribute("data-set")).toBe("true");
  });

  it("Clear asks first with Cancel focused, Escape closes it back on Clear, and Clear clears it and focuses the field", async () => {
    act(() => setLocale(locale));
    const { calls } = await setup([ntfy({ slots: [{ ...TOKEN, set: true }] })], (c) => (c.method === "DELETE" && c.url.includes("/secrets/") ? json({ name: "NTFY_TOKEN", set: false }) : undefined));
    fireEvent.click(inRow("ntfy", "plugins-settings"));
    expect(inRow("ntfy", "plugins-secret-state").textContent).toBe(t("plugins.secret.set"));
    fireEvent.click(inRow("ntfy", "plugins-secret-clear"));
    expect(screen.getByText(t("plugins.secret.clearConfirm", { label: "ntfy token" }))).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe(t("common.cancel")));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("plugins-secret-clear-yes")).toBeNull();
    expect(document.activeElement).toBe(inRow("ntfy", "plugins-secret-clear"));
    expect(said(calls, "DELETE", "/api/plugins/ntfy/secrets/NTFY_TOKEN")).toHaveLength(0);
    fireEvent.click(inRow("ntfy", "plugins-secret-clear"));
    fireEvent.click(inRow("ntfy", "plugins-secret-clear-yes"));
    await waitFor(() => expect(inRow("ntfy", "plugins-secret-state").getAttribute("data-set")).toBe("false"));
    expect(said(calls, "DELETE", "/api/plugins/ntfy/secrets/NTFY_TOKEN")).toHaveLength(1);
    expect(note().textContent).toBe(t("plugins.secret.cleared", { label: "ntfy token" }));
    expect(document.activeElement).toBe(inRow("ntfy", "plugins-secret-input"));
    expect(within(rowOf("ntfy")).queryByTestId("plugins-secret-clear")).toBeNull();
  });

  it("an update with the same grants asks once, sends the approved grants, and says done when the new version runs", async () => {
    act(() => setLocale(locale));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // The server moves to 1.3.0 as it approves, as the real one does: a poll that lands while the test runs (shouldAdvanceTime on a
    // slow runner) then sees 1.3.0 starting, never 1.2.0 running, which would read as rolled back.
    const { calls, server } = await setup([ntfy()], (c) => {
      if (c.method === "POST" && c.url === "/api/plugins/packages") return json(pkg({ update: { from: "1.2.0", moreGrants: false, newGrants: noGrants() } }));
      if (c.method === "POST" && c.url === "/api/plugins/ntfy/approve") { server.plugins = [ntfy({ version: "1.3.0", state: "starting" })]; return json(server.plugins[0]); }
      return undefined;
    });
    fireEvent.click(inRow("ntfy", "plugins-update"));
    const card = inRow("ntfy", "plugins-install-card");
    expect(card.getAttribute("role")).toBe("group");
    expect(within(card).getByRole("heading").textContent).toBe(t("plugins.update.title", { name: "ntfy" }));
    await waitFor(() => expect(document.activeElement).toBe(inRow("ntfy", "plugins-install-file")));
    pickFile("ntfy");
    const question = await within(card).findByText((_, el) => el?.tagName === "P" && el.textContent === t("plugins.update.confirm", { name: "ntfy", from: "1.2.0", to: "1.3.0" }));
    await waitFor(() => expect(document.activeElement).toBe(question));
    expect(within(card).queryByTestId("plugins-update-downgrade")).toBeNull();
    expect(within(card).queryByTestId("plugins-update-notnow")).toBeNull();
    expect(within(card).queryAllByTestId("plugins-grant")).toHaveLength(0);
    fireEvent.click(within(card).getByTestId("plugins-update-confirm"));
    await waitFor(() => expect(within(rowOf("ntfy")).queryByTestId("plugins-install-card")).toBeNull());
    expect(said(calls, "POST", "/api/plugins/ntfy/approve").map((c) => c.body)).toEqual([{ pendingId: "pend_1", grants: (ntfy().grants), secrets: {} }]);
    await waitFor(() => expect(document.activeElement).toBe(inRow("ntfy", "plugins-update")));
    server.plugins = [ntfy({ version: "1.3.0", state: "running" })];
    act(() => { vi.advanceTimersByTime(PLUGINS_POLL_MS); });
    await waitFor(() => expect(screen.getByTestId("plugins-live").textContent).toContain(t("plugins.update.done", { name: "ntfy", version: "1.3.0" })));
    // #1550 bug 2 [automapal-orcie-fe-2]: settling on a later poll shows in the visible note as well, not only the live region.
    expect(note().getAttribute("role")).toBe("status");
    expect(note().textContent).toBe(t("plugins.update.done", { name: "ntfy", version: "1.3.0" }));
  });

  it("an unsigned update needs the unsigned tick: Confirm waits and focuses it, then sends acceptUnsigned; a signed one never sends it", async () => {
    act(() => setLocale(locale));
    const { calls } = await setup([ntfy({ badge: "unsigned" })], (c) => {
      if (c.method === "POST" && c.url === "/api/plugins/packages") return json(pkg({ badge: "unsigned", update: { from: "1.2.0", moreGrants: false, newGrants: noGrants() } }));
      if (c.method === "POST" && c.url === "/api/plugins/ntfy/approve") return json(ntfy({ version: "1.3.0", state: "starting", badge: "unsigned" }));
      return undefined;
    });
    fireEvent.click(inRow("ntfy", "plugins-update"));
    pickFile("ntfy");
    const tick = await within(rowOf("ntfy")).findByTestId("plugins-approve-unsigned") as HTMLInputElement;
    expect(tick.checked).toBe(false);
    expect(tick.required).toBe(true);
    expect(within(rowOf("ntfy")).getByLabelText(t("plugins.approve.unsigned"))).toBe(tick);
    const confirm = inRow("ntfy", "plugins-update-confirm");
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(confirm.getAttribute("aria-describedby")!)?.textContent).toBe(t("plugins.approve.unsigned"));
    fireEvent.click(confirm);
    expect(said(calls, "POST", "/api/plugins/ntfy/approve")).toHaveLength(0);
    expect(document.activeElement).toBe(tick);
    fireEvent.click(tick);
    expect(confirm.getAttribute("aria-disabled")).toBeNull();
    expect(confirm.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(confirm);
    await waitFor(() => expect(within(rowOf("ntfy")).queryByTestId("plugins-install-card")).toBeNull());
    expect(said(calls, "POST", "/api/plugins/ntfy/approve").map((c) => c.body)).toEqual([{ pendingId: "pend_1", grants: ntfy().grants, secrets: {}, acceptUnsigned: true }]);
  });

  it("more grants: the new ones are ticked and marked New, unticking one leaves it out; Not now holds it and Review update brings it back", async () => {
    act(() => setLocale(locale));
    const extra = { ports: { hooks: [{ path: "in" }] }, net: ["api.ntfy.sh"], secrets: [], people: ["link"] };
    const { calls } = await setup([ntfy()], (c) => {
      if (c.method === "POST" && c.url === "/api/plugins/packages") return json(pkg({ update: { from: "1.2.0", moreGrants: true, newGrants: extra } }, { version: "2.0.0" }));
      if (c.method === "GET" && c.url === "/api/plugins/packages/pend_1") return json(pkg({ update: { from: "1.2.0", moreGrants: true, newGrants: extra } }, { version: "2.0.0" }));
      if (c.method === "POST" && c.url === "/api/plugins/ntfy/approve") return json(ntfy({ version: "2.0.0", state: "running" }));
      return undefined;
    });
    fireEvent.click(inRow("ntfy", "plugins-update"));
    pickFile("ntfy");
    const card = inRow("ntfy", "plugins-install-card");
    const lead = await within(card).findByText(t("plugins.update.moreGrants"));
    await waitFor(() => expect(document.activeElement).toBe(lead));
    const boxes = within(card).getAllByTestId("plugins-grant") as HTMLInputElement[];
    expect(boxes.map((b) => [b.getAttribute("data-grant"), b.checked])).toEqual([["port:hooks:in", true], ["net:api.ntfy.sh", true], ["people:link", true]]);
    expect(within(card).getByRole("group", { name: t("plugins.update.newGrants") })).toBeTruthy();
    expect(within(card).getAllByText(t("plugins.grant.new"))).toHaveLength(3);
    // Not now: the card closes, the row offers Review update and focus goes there; nothing is dropped.
    fireEvent.click(within(card).getByTestId("plugins-update-notnow"));
    await waitFor(() => expect(document.activeElement).toBe(inRow("ntfy", "plugins-update-review")));
    expect(said(calls, "DELETE", "/api/plugins/packages/pend_1")).toHaveLength(0);
    fireEvent.click(inRow("ntfy", "plugins-update-review"));
    await within(rowOf("ntfy")).findAllByTestId("plugins-grant");
    expect(said(calls, "GET", "/api/plugins/packages/pend_1")).toHaveLength(1);
    fireEvent.click(within(rowOf("ntfy")).getAllByTestId("plugins-grant")[1]!);
    fireEvent.click(inRow("ntfy", "plugins-update-confirm"));
    await waitFor(() => expect(said(calls, "POST", "/api/plugins/ntfy/approve")).toHaveLength(1));
    expect(said(calls, "POST", "/api/plugins/ntfy/approve")[0]!.body).toEqual({ pendingId: "pend_1", secrets: {}, grants: {
      ports: { notify: [{ id: "push", label: "ntfy" }], hooks: [{ path: "in" }] }, net: ["ntfy.sh"], secrets: ["NTFY_TOKEN"], people: ["link"] } });
    await waitFor(() => expect(note().textContent).toBe(t("plugins.update.done", { name: "ntfy", version: "2.0.0" })));
    expect(within(rowOf("ntfy")).queryByTestId("plugins-update-review")).toBeNull();
  });

  it("Review update on an expired upload says so in the file step; Cancel on a held one drops it and the row stops offering Review", async () => {
    act(() => setLocale(locale));
    let expired = true;
    const { calls } = await setup([ntfy({ held: { version: "2.0.0", newGrants: { people: ["link"] } }, pendingId: "pend_1" })], (c) => {
      if (c.method === "GET" && c.url === "/api/plugins/packages/pend_1") return expired ? json({ error: "gone" }, 410)
        : json(pkg({ update: { from: "1.2.0", moreGrants: true, newGrants: { ...noGrants(), people: ["link"] } } }, { version: "2.0.0" }));
      return undefined;
    });
    fireEvent.click(inRow("ntfy", "plugins-update-review"));
    const err = await within(rowOf("ntfy")).findByTestId("plugins-install-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toBe(t("plugins.approve.expired"));
    expect(inRow("ntfy", "plugins-install-file").getAttribute("aria-describedby")).toBe(err.id);
    fireEvent.keyDown(inRow("ntfy", "plugins-install-file"), { key: "Escape" });
    expect(within(rowOf("ntfy")).queryByTestId("plugins-install-card")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(inRow("ntfy", "plugins-update-review")));
    expired = false;
    fireEvent.click(inRow("ntfy", "plugins-update-review"));
    await within(rowOf("ntfy")).findAllByTestId("plugins-grant");
    fireEvent.click(inRow("ntfy", "plugins-update-cancel"));
    await waitFor(() => expect(said(calls, "DELETE", "/api/plugins/packages/pend_1")).toHaveLength(1));
    expect(within(rowOf("ntfy")).queryByTestId("plugins-update-review")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(inRow("ntfy", "plugins-update")));
  });

  it("an older version says so; a file for another plugin is refused and dropped; a refusal names the field or range, in either shape", async () => {
    act(() => setLocale(locale));
    const answers = [
      json(pkg({ update: { from: "1.2.0", moreGrants: false, newGrants: noGrants() } }, { version: "1.0.0" })),
      json(pkg({ pendingId: "pend_2" }, { id: "okta", name: "Okta sign-in" })),
      json({ code: "api_mismatch", range: "^3.0" }, 400),
      json({ code: "brand_new_code" }, 400),
      // The server's other refusal shape, `{error}`, as slice 2's install reads it (pluginRefusalOf).
      json({ error: "bad_tar" }, 400),
    ];
    const { calls } = await setup([ntfy()], (c) => (c.method === "POST" && c.url === "/api/plugins/packages" ? answers.shift() : undefined));
    fireEvent.click(inRow("ntfy", "plugins-update"));
    pickFile("ntfy");
    expect((await within(rowOf("ntfy")).findByTestId("plugins-update-downgrade")).textContent).toBe(t("plugins.update.downgrade"));
    fireEvent.click(inRow("ntfy", "plugins-update-cancel"));
    await waitFor(() => expect(said(calls, "DELETE", "/api/plugins/packages/pend_1")).toHaveLength(1));
    fireEvent.click(inRow("ntfy", "plugins-update"));
    pickFile("ntfy");
    const err = await within(rowOf("ntfy")).findByTestId("plugins-install-error");
    expect(err.textContent).toBe(t("plugins.update.otherPlugin", { id: "okta", name: "ntfy" }));
    await waitFor(() => expect(said(calls, "DELETE", "/api/plugins/packages/pend_2")).toHaveLength(1));
    expect(within(rowOf("ntfy")).queryByTestId("plugins-update-confirm")).toBeNull();
    pickFile("ntfy");
    await waitFor(() => expect(inRow("ntfy", "plugins-install-error").textContent).toBe(t("plugins.install.err.api_mismatch", { range: "^3.0" })));
    pickFile("ntfy");
    await waitFor(() => expect(inRow("ntfy", "plugins-install-error").textContent).toBe(t("plugins.install.err.other")));
    pickFile("ntfy");
    await waitFor(() => expect(inRow("ntfy", "plugins-install-error").textContent).toBe(t("plugins.install.err.bad_tar")));
  });

  it("says rolled back, as an alert, when the old version is running again after an update", async () => {
    act(() => setLocale(locale));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server } = await setup([ntfy()], (c) => {
      if (c.method === "POST" && c.url === "/api/plugins/packages") return json(pkg({ update: { from: "1.2.0", moreGrants: false, newGrants: noGrants() } }));
      if (c.method === "POST" && c.url === "/api/plugins/ntfy/approve") return json(ntfy({ version: "1.3.0", state: "starting" }));
      return undefined;
    });
    fireEvent.click(inRow("ntfy", "plugins-update"));
    pickFile("ntfy");
    fireEvent.click(await within(rowOf("ntfy")).findByTestId("plugins-update-confirm"));
    await waitFor(() => expect(within(rowOf("ntfy")).queryByTestId("plugins-install-card")).toBeNull());
    server.plugins = [ntfy({ state: "running" })];
    act(() => { vi.advanceTimersByTime(PLUGINS_POLL_MS); });
    await waitFor(() => expect(note().textContent).toBe(t("plugins.update.rolledBack", { name: "ntfy", version: "1.3.0" })));
    expect(note().getAttribute("role")).toBe("alert");
  });

  it("Remove asks first with Cancel focused and warns about sign-in-only people; removing focuses the heading", async () => {
    act(() => setLocale(locale));
    const { calls } = await setup([plugin("okta", { signInOnly: 3 }), ntfy()], (c) => (c.method === "DELETE" && c.url === "/api/plugins/okta" ? new Response(null, { status: 204 }) : undefined));
    fireEvent.click(inRow("okta", "plugins-remove"));
    const confirm = inRow("okta", "plugins-remove-confirm");
    expect(within(confirm).getByText(t("plugins.remove.lead", { name: "Okta sign-in" }))).toBeTruthy();
    expect(within(confirm).getByText(t("plugins.remove.warnSignIn", { count: 3, name: "Okta sign-in" }))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(confirm).getByTestId("plugins-remove-no")));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(within(rowOf("okta")).queryByTestId("plugins-remove-confirm")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(inRow("okta", "plugins-remove")));
    fireEvent.click(inRow("okta", "plugins-remove"));
    expect(inRow("okta", "plugins-remove-yes").textContent).toBe(t("plugins.remove.yes", { name: "Okta sign-in" }));
    fireEvent.click(inRow("okta", "plugins-remove-yes"));
    await waitFor(() => expect(screen.getAllByTestId("plugins-row").map((r) => r.getAttribute("data-plugin"))).toEqual(["ntfy"]));
    expect(said(calls, "DELETE", "/api/plugins/okta")).toHaveLength(1);
    expect(note().textContent).toBe(t("plugins.removed", { name: "Okta sign-in" }));
    expect(note().getAttribute("role")).toBe("status");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: t("plugins.heading") })));
  });

  it("a plugin already gone (404) reloads the list and says so; any other failure is an alert on Remove", async () => {
    act(() => setLocale(locale));
    const { calls, server } = await setup([plugin("okta"), ntfy()], (c) => {
      if (c.method === "DELETE" && c.url === "/api/plugins/okta") return json({ error: "not_found" }, 404);
      if (c.method === "DELETE" && c.url === "/api/plugins/ntfy") return json({ error: "boom" }, 500);
      return undefined;
    });
    const lists = said(calls, "GET", "/api/plugins").length;
    server.plugins = [ntfy()];
    fireEvent.click(inRow("okta", "plugins-remove"));
    fireEvent.click(inRow("okta", "plugins-remove-yes"));
    await waitFor(() => expect(screen.getAllByTestId("plugins-row").map((r) => r.getAttribute("data-plugin"))).toEqual(["ntfy"]));
    expect(said(calls, "GET", "/api/plugins").length).toBe(lists + 1);
    expect(note().textContent).toBe(t("plugins.removed.already", { name: "Okta sign-in" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: t("plugins.heading") })));
    fireEvent.click(inRow("ntfy", "plugins-remove"));
    fireEvent.click(inRow("ntfy", "plugins-remove-yes"));
    await waitFor(() => expect(note().getAttribute("role")).toBe("alert"));
    expect(note().textContent).toBe(t("plugins.remove.failed", { name: "ntfy" }));
    expect(within(rowOf("ntfy")).queryByTestId("plugins-remove-confirm")).toBeNull();
    expect(inRow("ntfy", "plugins-remove").getAttribute("aria-describedby")).toContain(note().id);
    await waitFor(() => expect(document.activeElement).toBe(inRow("ntfy", "plugins-remove")));
  });
});

describe("#1440 update helpers", () => {
  it("compares dotted versions part by part", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
    expect(compareVersions("2.0.0-beta", "2.0.1")).toBe(-1);
  });
  it("keeps every approved grant and adds only the ticked new ones, without doubles", () => {
    const a = { ports: { signin: [{ id: "s", label: "S" }] }, net: ["a.example"], secrets: ["K"], people: [] };
    const b = { ports: { signin: [{ id: "s", label: "S" }], hooks: [{ path: "in" }] }, net: ["a.example", "b.example"], secrets: ["L"], people: ["link" as const] };
    expect(unionGrants(a, b, (k) => k !== "secret:L")).toEqual({
      ports: { signin: [{ id: "s", label: "S" }], hooks: [{ path: "in" }] }, net: ["a.example", "b.example"], secrets: ["K"], people: ["link"] });
  });
});
