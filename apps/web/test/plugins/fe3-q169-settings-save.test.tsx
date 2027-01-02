// Q169 / #2038 §6.2 [automapal-orcie-fe-3]: the install card's settings answers are saved through PUT /api/plugins/:id/settings
// once approve has installed the plugin. 409 confirm_needed {count} opens a confirm ("Spaces paired the other way stop working")
// that sends it again with confirm:true; 409 not_registered links to Settings → Connections; a 202 held answer says so. The
// manage panel shows the saved mode from GET. en + zh-CN. Fails on base: the save, its strings and the plugin-settings-confirm /
// plugin-settings-saved testids don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api, ApiError, pluginPendingOf, pluginSettingsViewOf, type PluginPending } from "../../src/api";
import { PluginApproveForm } from "../../src/PluginApproveForm";
import { PluginInstall } from "../../src/PluginInstall";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const MODE = { id: "mode", type: "choice", label: "How it connects", options: [
  { value: "shared", label: "Shared app", needs: "cloud", notice: "Messages pass through the Orcie cloud." },
  { value: "own", label: "Your own app", notice: "You set up the app yourself." },
] };
const AUD = { id: "aud", type: "audience", label: "Project number", when: { mode: "own" } };
const KEY = { id: "key", type: "secret", label: "App key", slot: "TOKEN", when: { mode: "own" } };
const manifest = (over: Record<string, unknown> = {}) => ({
  id: "bridge", name: "Bridge", version: "1.0.0", author: "Ex", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
  net: ["api.example.com"], ports: {}, secrets: [{ name: "TOKEN", label: "Token", hosts: ["api.example.com"] }],
  settings: [MODE, AUD, KEY], ...over,
});
const pending = (over: Record<string, unknown> = {}): PluginPending =>
  pluginPendingOf({ pendingId: "p_1", badge: "verified", manifest: manifest(over) })!;
const VIEW = { choices: { mode: "shared" }, audiences: {}, reach: "cloud", secrets: [] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Call = { method: string; url: string; body?: unknown };
async function makeApi(answer: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const c: Call = { method, url: u, ...(body !== undefined ? { body } : {}) };
    calls.push(c);
    const a = answer(c);
    if (a) return a;
    if (u === "/api/plugins") return json({ docker: true, plugins: [] });
    if (u === "/api/cloud") return json({ offered: true, registered: true });
    if (u === "/api/plugins/bridge/approve") return json({});
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}
const puts = (calls: Call[]) => calls.filter((c) => c.method === "PUT" && c.url === "/api/plugins/bridge/settings").map((c) => c.body);
const radio = (v: string) => document.querySelector<HTMLInputElement>(`[data-testid=plugin-settings-mode] input[data-value=${v}]`)!;

/** Opens the card (linked, so `shared` is chosen), approves it, and waits for the approve call. */
async function install(answer: (c: Call) => Response | undefined, over: Record<string, unknown> = {}) {
  const m = await makeApi(answer);
  const onChanged = vi.fn();
  render(<PluginInstall api={m.api} onSignedOut={vi.fn()} onChanged={onChanged} opened={{ pending: pending(over), seq: 1 }} />);
  if (!("settings" in over)) await waitFor(() => expect(radio("shared").disabled).toBe(false));
  else await screen.findByTestId("plugins-approve-submit");
  fireEvent.click(screen.getByTestId("plugins-approve-submit"));
  await waitFor(() => expect(m.calls.some((c) => c.url === "/api/plugins/bridge/approve")).toBe(true));
  return { ...m, onChanged };
}

afterEach(() => { act(() => setLocale("en")); });

describe("Q169 api", () => {
  it("PUTs {values} and adds confirm:true only when asked; reads the view, held and the refusal extras", async () => {
    let next: Response = json(VIEW);
    const { api, calls } = await makeApi((c) => (c.method === "PUT" ? next : undefined));
    await expect(api.savePluginSettings("bridge", { mode: "own" })).resolves.toEqual(VIEW);
    next = json({ ...VIEW, revoked: 2 });
    await expect(api.savePluginSettings("bridge", { mode: "own" }, true)).resolves.toEqual({ ...VIEW, revoked: 2 });
    expect(puts(calls)).toEqual([{ values: { mode: "own" } }, { values: { mode: "own" }, confirm: true }]);
    next = json({ held: true }, 202);
    await expect(api.savePluginSettings("bridge", {})).resolves.toEqual({ held: true });
    next = json({ code: "confirm_needed", count: 3 }, 409);
    const e1 = await api.savePluginSettings("bridge", {}).catch((e: unknown) => e) as ApiError;
    expect([e1.code, e1.extra?.count]).toEqual(["confirm_needed", 3]);
    next = json({ code: "not_registered", field: "mode" }, 409);
    const e2 = await api.savePluginSettings("bridge", {}).catch((e: unknown) => e) as ApiError;
    expect([e2.code, e2.extra?.settingField]).toEqual(["not_registered", "mode"]);
    next = json({ code: "confirm_needed", count: -1 }, 409);
    expect((await api.savePluginSettings("bridge", {}).catch((e: unknown) => e) as ApiError).extra?.count).toBeUndefined();
    next = json({ reach: "moon" });
    expect((await api.savePluginSettings("bridge", {}).catch((e: unknown) => e) as ApiError).code).toBe("bad_answer");
  });
  it("pluginSettingsViewOf keeps only a well-formed view", () => {
    expect(pluginSettingsViewOf(VIEW)).toEqual(VIEW);
    expect(pluginSettingsViewOf({ ...VIEW, reach: "moon" })).toBeUndefined();
    expect(pluginSettingsViewOf({ ...VIEW, choices: { "Bad Key": "x" } })?.choices ?? {}).toEqual({});
    expect(pluginSettingsViewOf({ ...VIEW, revoked: 0 })?.revoked).toBeUndefined();
  });
});

describe("Q169 the form hands over its answers", () => {
  it("the choice and the shown audiences, trimmed; never a secret", () => {
    const onApprove = vi.fn();
    render(<PluginApproveForm pending={pending()} busy={false} error={false} errorId="e" onApprove={onApprove} onCancel={vi.fn()} cloudLinked={false} />);
    fireEvent.change(screen.getByTestId("plugin-settings-field"), { target: { value: " 123 " } });
    const k = document.querySelector<HTMLInputElement>("[data-testid=plugins-secret-input][data-secret=TOKEN]")!;
    k.value = "s3cret"; fireEvent.input(k);
    fireEvent.click(screen.getByTestId("plugins-approve-submit"));
    expect(onApprove.mock.calls[0]![1]).toEqual({ mode: "own", aud: "123" });
  });
  it("a card with no settings hands over none", () => {
    const onApprove = vi.fn();
    render(<PluginApproveForm pending={pending({ settings: undefined })} busy={false} error={false} errorId="e" onApprove={onApprove} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByTestId("plugins-approve-submit"));
    expect(onApprove.mock.calls[0]).toHaveLength(1);
  });
});

describe("Q169 install saves the settings after approve", () => {
  it("saved: the installed note, after the approve call", async () => {
    const { calls } = await install((c) => (c.method === "PUT" ? json(VIEW) : undefined));
    await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).toBe("Bridge is installed and starting."));
    const i = calls.findIndex((c) => c.url === "/api/plugins/bridge/approve");
    expect(calls.findIndex((c) => c.method === "PUT")).toBeGreaterThan(i);
    expect(puts(calls)).toEqual([{ values: { mode: "shared" } }]);
    expect(document.activeElement).toBe(screen.getByTestId("plugins-note"));
  });

  it("confirm_needed: a confirm with the count, focused on Cancel; Save anyway sends confirm:true", async () => {
    let n = 0;
    const { calls } = await install((c) => (c.method === "PUT" ? (n++ ? json({ ...VIEW, revoked: 3 }) : json({ code: "confirm_needed", count: 3 }, 409)) : undefined));
    const box = await screen.findByTestId("plugin-settings-confirm");
    expect(box.getAttribute("role")).toBe("alertdialog");
    expect(box.getAttribute("data-count")).toBe("3");
    expect(screen.getByRole("alertdialog", { name: "Spaces paired the other way stop working" })).toBe(box);
    expect(document.getElementById(box.getAttribute("aria-describedby")!)?.textContent).toContain("Spaces paired the other way: 3.");
    expect(document.activeElement).toBe(screen.getByTestId("plugin-settings-confirm-cancel"));
    expect(screen.queryByTestId("plugins-note")).toBeNull();
    fireEvent.click(screen.getByTestId("plugin-settings-confirm-ok"));
    await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).toBe("Bridge is installed and starting."));
    expect(puts(calls)).toEqual([{ values: { mode: "shared" } }, { values: { mode: "shared" }, confirm: true }]);
    expect(screen.queryByTestId("plugin-settings-confirm")).toBeNull();
  });

  it("confirm_needed, Escape: the old settings stay, nothing more is sent", async () => {
    const { calls } = await install((c) => (c.method === "PUT" ? json({ code: "confirm_needed", count: 1 }, 409) : undefined));
    fireEvent.keyDown(await screen.findByTestId("plugin-settings-confirm-cancel"), { key: "Escape" });
    expect(screen.queryByTestId("plugin-settings-confirm")).toBeNull();
    expect(screen.getByTestId("plugins-note").textContent).toBe("Bridge is installed. Its settings weren’t changed.");
    expect(document.activeElement).toBe(screen.getByTestId("plugins-note"));
    expect(puts(calls)).toHaveLength(1);
  });

  it("not_registered: installed, not saved, with the link to Settings → Connections", async () => {
    await install((c) => (c.method === "PUT" ? json({ code: "not_registered", field: "mode" }, 409) : undefined));
    const err = await screen.findByTestId("plugins-install-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toContain("Bridge is installed, but its settings weren’t saved. Link this Orcie first:");
    expect(within(err).getByTestId("plugin-settings-save-cloud-link").getAttribute("href")).toBe("/settings/connections");
    expect(document.activeElement).toBe(err);
    expect(screen.getByTestId("plugins-install")).toBeTruthy();
  });

  it("held (202): says the new host waits for approval", async () => {
    await install((c) => (c.method === "PUT" ? json({ held: true }, 202) : undefined));
    await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).toContain("needs your approval"));
  });

  it("needs a second step: installed, not saved, with the 2fa line", async () => {
    await install((c) => (c.method === "PUT" ? json({ code: "needs_2fa" }, 403) : undefined));
    expect((await screen.findByTestId("plugins-install-error")).textContent).toBe("Bridge is installed, but its settings weren’t saved.");
    expect(screen.getByTestId("plugins-needs2fa")).toBeTruthy();
  });

  it("a card with no settings sends no PUT", async () => {
    const { calls } = await install(() => undefined, { settings: undefined });
    await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).toBe("Bridge is installed and starting."));
    expect(puts(calls)).toEqual([]);
  });

  it("zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    await install((c) => (c.method === "PUT" ? json({ code: "confirm_needed", count: 2 }, 409) : undefined));
    expect(screen.getByRole("alertdialog", { name: "按另一种方式配对的空间将停止工作" })).toBeTruthy();
    expect(screen.getByTestId("plugin-settings-confirm-ok").textContent).toBe("仍然保存");
  });
});

describe("Q169 the manage panel shows the saved mode", () => {
  const row = { id: "bridge", name: "Bridge", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0,
    grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [] };
  const open = async (settings: () => Response) => {
    const { api } = await makeApi((c) => c.url === "/api/plugins" ? json({ docker: true, plugins: [row] })
      : c.url === "/api/plugins/bridge/settings" ? settings() : undefined);
    render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("plugins-settings"));
  };
  it("reads it as the panel opens", async () => {
    await open(() => json(VIEW));
    const saved = await screen.findByTestId("plugin-settings-saved");
    expect([saved.getAttribute("data-reach"), saved.textContent]).toEqual(["cloud", "Connects through: the Orcie cloud"]);
  });
  it("own, in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    await open(() => json({ ...VIEW, reach: "own" }));
    expect((await screen.findByTestId("plugin-settings-saved")).textContent).toBe("连接方式：你自己的应用");
  });
  it("no settings (404): nothing", async () => {
    await open(() => json({ error: "not_found" }, 404));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("plugin-settings-saved")).toBeNull();
  });
});
