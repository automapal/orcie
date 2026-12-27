// #1440 slice 3b [automapal-orcie-frontend] (docs/design/plugin-host.md §2 "Owner-set URL slots", §7): a `url: true` secret slot
// takes a URL instead of naming hosts. The approve and update cards show a URL field and, once it passes the checks, the host it will
// send to (never the path or query); a failing URL blocks only that approval. After approval Settings shows the approved host; a PUT
// to a new host is held for approval. en + zh-CN. Fails on be/1440-s3b-impl: pluginUrlSlot and the URL strings don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api, ApiError, type PluginPending } from "../../src/api";
import { PluginApproveForm } from "../../src/PluginApproveForm";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";
import { urlSlotSyntax } from "../../src/pluginUrlSlot";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const SECRET_URL = "https://hooks.example.com/services/T000/B000/canary-path-secret?token=canary-query";
const HOOK = { name: "HOOK_URL", label: "Webhook" };
const noGrants = () => ({ ports: {}, net: [] as string[], secrets: [] as string[], people: [] as string[] });
const pending = (): PluginPending => ({
  pendingId: "p_1", badge: "verified",
  manifest: {
    id: "hook", name: "Hook", version: "1.0.0", author: "Ex", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
    ports: { notify: [{ id: "post", label: "Webhook" }] }, net: [], secrets: [{ ...HOOK, url: true }],
  },
} as unknown as PluginPending);
const row = (over: Record<string, unknown> = {}) => ({
  id: "hook", name: "Hook", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: { notify: [{ id: "post", label: "Webhook" }] }, net: [], secrets: ["HOOK_URL"], people: [] },
  slots: [{ ...HOOK, url: true, hosts: [], set: true, urlHost: "hooks.example.com" }], ...over,
});

type Call = { method: string; url: string; body?: unknown };
async function makeApi(answer: (c: Call) => Response | undefined, plugins: unknown[] = [row()]) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    const c: Call = { method, url: u, ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) };
    calls.push(c);
    const a = answer(c);
    if (a) return a;
    if (u === "/api/plugins" && method === "GET") return json({ docker: true, plugins });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}
const type = (el: HTMLElement, v: string) => { (el as HTMLInputElement).value = v; fireEvent.input(el); };
const rowOf = () => screen.getAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === "hook")!;

afterEach(() => { act(() => setLocale("en")); });

describe("#1440 urlSlotSyntax", () => {
  it.each([
    ["https://hooks.example.com/a?b=c", { ok: true, host: "hooks.example.com" }],
    ["https://Hooks.Example.COM", { ok: true, host: "hooks.example.com" }],
    ["", { ok: false, reason: "bad_url" }],
    ["not a url", { ok: false, reason: "bad_url" }],
    [`https://a.example/${"x".repeat(2048)}`, { ok: false, reason: "too_long" }],
    ["http://hooks.example.com/", { ok: false, reason: "not_https" }],
    ["https://hooks.example.com:8443/", { ok: false, reason: "bad_port" }],
    ["https://u:p@hooks.example.com/", { ok: false, reason: "userinfo" }],
    ["https://hooks.example.com/#x", { ok: false, reason: "fragment" }],
    ["https://hooks.example.com/#", { ok: false, reason: "fragment" }],
    ["https://10.0.0.1/", { ok: false, reason: "ip_literal" }],
    ["https://[::1]/", { ok: false, reason: "ip_literal" }],
    ["https://localhost/", { ok: false, reason: "host_invalid" }],
    ["https://a.localhost/", { ok: false, reason: "host_invalid" }],
    ["https://-bad.example/", { ok: false, reason: "host_invalid" }],
  ])("%s", (v, want) => { expect(urlSlotSyntax(v)).toEqual(want); });
});

describe("#1440 api: URL slots", () => {
  it("keeps url and urlHost on a row, a held PUT says held, and url_refused names the slot and reason", async () => {
    const { api, calls } = await makeApi((c) => {
      if (c.method === "PUT" && c.url.endsWith("/A")) return json({ held: true }, 202);
      if (c.method === "PUT" && c.url.endsWith("/B")) return json({ code: "url_refused", field: "HOOK_URL", reason: "private_address" }, 400);
      if (c.method === "PUT" && c.url.endsWith("/C")) return json({ code: "url_refused", field: "HOOK_URL", reason: "made_up" }, 400);
      return undefined;
    });
    const list = await api.plugins();
    expect(list.plugins[0]!.slots[0]).toMatchObject({ name: "HOOK_URL", url: true, urlHost: "hooks.example.com", set: true });
    expect(await api.setPluginSecret("hook", "A", SECRET_URL)).toEqual({ set: false, held: true });
    const e = await api.setPluginSecret("hook", "B", SECRET_URL).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).extra?.urlSlot).toEqual({ name: "HOOK_URL", reason: "private_address" });
    const odd = await api.setPluginSecret("hook", "C", SECRET_URL).catch((x: unknown) => x);
    expect((odd as ApiError).extra?.urlSlot).toBeUndefined();
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.body)).toEqual([{ value: SECRET_URL }, { value: SECRET_URL }, { value: SECRET_URL }]);
  });
});

describe.each(["en", "zh-CN"] as const)("#1440 URL slots (%s)", (locale) => {
  it("approve: a URL field instead of hosts; a bad URL says why and blocks; a good one shows only its host and is sent", () => {
    act(() => setLocale(locale));
    const onApprove = vi.fn();
    render(<PluginApproveForm pending={pending()} busy={false} error={false} errorId="e" onApprove={onApprove} onCancel={() => undefined} />);
    const form = screen.getByTestId("plugins-approve");
    const input = within(form).getByTestId("plugins-secret-input") as HTMLInputElement;
    expect(input.getAttribute("data-url")).toBe("true");
    expect(input.type).toBe("password");
    expect(input).toBe(within(form).getByLabelText(t("plugins.secret.url", { label: "Webhook" })));
    expect(form).toHaveTextContent(t("plugins.grant.urlEmpty"));
    type(input, "http://hooks.example.com/x");
    const reason = within(form).getByTestId("plugins-url-reason");
    expect(reason.textContent).toBe(t("plugins.url.reason.not_https"));
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(within(form).getByTestId("plugins-url-blocks").textContent).toBe(t("plugins.grant.urlBlocks", { label: "Webhook" }));
    const submit = within(form).getByTestId("plugins-approve-submit");
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(submit);
    expect(onApprove).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    type(input, SECRET_URL);
    const host = within(form).getByTestId("plugins-url-host");
    expect(host.getAttribute("data-host")).toBe("hooks.example.com");
    expect(host.textContent).toBe(t("plugins.grant.urlHost", { host: "hooks.example.com" }));
    expect(document.body.innerHTML).not.toContain("canary");
    expect(within(form).queryByTestId("plugins-url-blocks")).toBeNull();
    fireEvent.click(submit);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove.mock.calls[0]![0]).toMatchObject({ pendingId: "p_1", secrets: { HOOK_URL: SECRET_URL }, grants: { secrets: ["HOOK_URL"], net: [] } });
    expect(input.value).toBe("");
  });

  it("approve: unticking a slot with a bad URL unblocks Approve and drops it; an empty URL grants the slot to set later", () => {
    act(() => setLocale(locale));
    const onApprove = vi.fn();
    render(<PluginApproveForm pending={pending()} busy={false} error={false} errorId="e" onApprove={onApprove} onCancel={() => undefined} />);
    type(screen.getByTestId("plugins-secret-input"), "https://10.0.0.1/");
    const box = screen.getAllByTestId("plugins-grant").find((b) => b.getAttribute("data-grant") === "secret:HOOK_URL")!;
    fireEvent.click(box);
    expect(screen.queryByTestId("plugins-url-blocks")).toBeNull();
    fireEvent.click(screen.getByTestId("plugins-approve-submit"));
    expect(onApprove.mock.calls[0]![0]).toMatchObject({ secrets: {}, grants: { secrets: [] } });
    fireEvent.click(box);
    fireEvent.click(screen.getByTestId("plugins-approve-submit"));
    expect(onApprove.mock.calls[1]![0]).toMatchObject({ secrets: {}, grants: { secrets: ["HOOK_URL"] } });
  });

  it("Settings shows the approved host; a bad URL isn't sent; a new host is held; a refusal says why", async () => {
    act(() => setLocale(locale));
    let answer: Response | undefined;
    const { api, calls } = await makeApi((c) => (c.method === "PUT" ? answer : undefined));
    render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
    await screen.findAllByTestId("plugins-row");
    const r = rowOf();
    fireEvent.click(within(r).getByTestId("plugins-settings"));
    const line = r.querySelector("[data-grant='secret:HOOK_URL']")!;
    expect(line.textContent).toBe(t("plugins.grant.secretUrlHost", { label: "Webhook", secret: "HOOK_URL", host: "hooks.example.com" }));
    const shown = within(r).getByTestId("plugins-secret-url-host");
    expect(shown.getAttribute("data-host")).toBe("hooks.example.com");
    expect(shown.textContent).toBe(t("plugins.secret.urlHost", { host: "hooks.example.com" }));
    const input = within(r).getByTestId("plugins-secret-input") as HTMLInputElement;
    expect(input).toBe(within(r).getByLabelText(t("plugins.secret.url", { label: "Webhook" })));
    const save = within(r).getByTestId("plugins-secret-save");
    input.value = "https://hooks.example.com:444/x";
    fireEvent.click(save);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    expect(screen.getByTestId("plugins-note").textContent).toBe(t("plugins.url.refused", { label: "Webhook", reason: t("plugins.url.reason.bad_port") }));
    answer = json({ held: true }, 202);
    input.value = "https://new.example.org/x";
    fireEvent.click(save);
    expect(input.value).toBe("");
    await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).toBe(t("plugins.secret.held", { host: "new.example.org" })));
    expect(within(r).getByTestId("plugins-secret-url-host").getAttribute("data-host")).toBe("hooks.example.com");
    answer = json({ code: "url_refused", field: "HOOK_URL", reason: "unreachable" }, 400);
    input.value = "https://hooks.example.com/y";
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByTestId("plugins-note").getAttribute("role")).toBe("alert"));
    expect(screen.getByTestId("plugins-note").textContent).toBe(t("plugins.url.refused", { label: "Webhook", reason: t("plugins.url.reason.unreachable") }));
    answer = json({ name: "HOOK_URL", set: true, setAt: new Date().toISOString() });
    input.value = "https://other.example.net/z";
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).toBe(t("plugins.secret.saved", { label: "Webhook" })));
    expect(within(r).getByTestId("plugins-secret-url-host").getAttribute("data-host")).toBe("other.example.net");
    expect(document.body.innerHTML).not.toContain("/z");
  });

  it("Settings on a URL slot not set yet says so", async () => {
    act(() => setLocale(locale));
    const { api } = await makeApi(() => undefined, [row({ slots: [{ ...HOOK, url: true, hosts: [], set: false }] })]);
    render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
    await screen.findAllByTestId("plugins-row");
    fireEvent.click(within(rowOf()).getByTestId("plugins-settings"));
    expect(rowOf().querySelector("[data-grant='secret:HOOK_URL']")!.textContent).toBe(t("plugins.grant.secretUrlNotSet", { label: "Webhook", secret: "HOOK_URL" }));
    expect(within(rowOf()).getByTestId("plugins-secret-url-host").textContent).toBe(t("plugins.secret.urlNone"));
  });

  it("update: a new URL slot is a new grant with a URL field; a bad URL blocks; the URL goes with the approve", async () => {
    act(() => setLocale(locale));
    const base = row({ grants: noGrants(), slots: [] });
    const pkg = { pendingId: "pend_1", badge: "verified", manifest: { id: "hook", name: "Hook", version: "1.1.0", secrets: [{ ...HOOK, url: true }] },
      update: { from: "1.0.0", moreGrants: true, newGrants: { ...noGrants(), secrets: ["HOOK_URL"] } } };
    const { api, calls } = await makeApi((c) => {
      if (c.method === "POST" && c.url === "/api/plugins/packages") return json(pkg);
      if (c.method === "POST" && c.url === "/api/plugins/hook/approve") return json(row({ version: "1.1.0" }));
      return undefined;
    }, [base]);
    render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
    await screen.findAllByTestId("plugins-row");
    fireEvent.click(within(rowOf()).getByTestId("plugins-update"));
    const file = within(rowOf()).getByTestId("plugins-install-file") as HTMLInputElement;
    Object.defineProperty(file, "files", { configurable: true, value: [new File(["x"], "hook-1.1.0.orcieplugin")] });
    fireEvent.change(file);
    fireEvent.click(within(rowOf()).getByTestId("plugins-install-check"));
    const card = within(rowOf()).getByTestId("plugins-install-card");
    await within(card).findAllByTestId("plugins-grant");
    const input = within(card).getByTestId("plugins-secret-input");
    expect(input.getAttribute("data-url")).toBe("true");
    type(input, "https://u@hooks.example.com/");
    expect(within(card).getByTestId("plugins-url-reason").getAttribute("data-reason")).toBe("userinfo");
    const confirm = within(card).getByTestId("plugins-update-confirm");
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(confirm);
    expect(calls.filter((c) => c.url === "/api/plugins/hook/approve")).toHaveLength(0);
    expect(input).toHaveFocus();
    type(input, SECRET_URL);
    expect(within(card).getByTestId("plugins-url-host").getAttribute("data-host")).toBe("hooks.example.com");
    fireEvent.click(confirm);
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/plugins/hook/approve")).toHaveLength(1));
    expect(calls.find((c) => c.url === "/api/plugins/hook/approve")!.body).toMatchObject({ pendingId: "pend_1", secrets: { HOOK_URL: SECRET_URL }, grants: { secrets: ["HOOK_URL"] } });
    expect(document.body.innerHTML).not.toContain("canary");
  });
});
