// Q160 / #2038 §6.2 [automapal-orcie-fe-3]: the install card's `settings`. pluginPendingOf keeps only well-formed entries; a choice
// is a radio group whose cloud option is disabled until this Orcie is linked (with a link to Settings → Connections) and the first
// usable option is chosen; the chosen option's notice shows; `when` fields are drawn and required only for their choice; an empty
// one blocks Approve. en + zh-CN. Fails on base: pluginPendingOf drops `settings` and the plugin-settings-* testids don't exist.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api, pluginPendingOf, type PluginApproval, type PluginPending } from "../../src/api";
import { PluginApproveForm } from "../../src/PluginApproveForm";
import { PluginInstall } from "../../src/PluginInstall";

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
const form = (p: PluginPending, cloudLinked: boolean | undefined, onApprove = vi.fn()) => {
  const r = render(<PluginApproveForm pending={p} busy={false} error={false} errorId="e" onApprove={onApprove} onCancel={vi.fn()} cloudLinked={cloudLinked} />);
  return { ...r, onApprove };
};
const radio = (v: string) => document.querySelector<HTMLInputElement>(`[data-testid=plugin-settings-mode] input[data-value=${v}]`)!;
const submit = () => fireEvent.click(screen.getByTestId("plugins-approve-submit"));
const keyInput = () => document.querySelector<HTMLInputElement>("[data-testid=plugins-secret-input][data-secret=TOKEN]");

afterEach(() => { act(() => setLocale("en")); });

describe("Q160 settings parse", () => {
  it("keeps well-formed settings", () => {
    expect(pending().manifest.settings).toEqual([MODE, AUD, KEY]);
  });
  it("drops a bad choice, and the fields whose when names it", () => {
    const bad = [
      { ...MODE, options: [MODE.options[0]] },
      { ...MODE, options: MODE.options.map((o) => ({ ...o, needs: "cloud" })) },
      { ...MODE, options: [MODE.options[1], { ...MODE.options[1], label: "Again" }] },
      { ...MODE, options: [MODE.options[1], { ...MODE.options[0], needs: "moon" }] },
      { ...MODE, options: [MODE.options[1], { ...MODE.options[0], value: "Has Space" }] },
      { ...MODE, options: [MODE.options[1], { ...MODE.options[0], notice: "" }] },
      { ...MODE, id: "x".repeat(33) },
      { ...MODE, label: "" },
    ];
    for (const m of bad) expect(pending({ settings: [m, AUD, KEY] }).manifest.settings ?? [], JSON.stringify(m)).toEqual([]);
  });
  it("drops a field with a bad when, slot or id", () => {
    const only = (x: unknown) => pending({ settings: [MODE, x] }).manifest.settings?.slice(1) ?? [];
    expect(only({ ...AUD, when: {} })).toEqual([]);
    expect(only({ ...AUD, when: { mode: "other" } })).toEqual([]);
    expect(only({ ...AUD, when: { nope: "own" } })).toEqual([]);
    expect(only({ ...KEY, slot: "MISSING" })).toEqual([]);
    expect(only({ ...AUD, id: "mode" })).toEqual([]);
    expect(only({ ...AUD, type: "colour" })).toEqual([]);
    expect(only({ id: "aud", type: "audience", label: "Plain" })).toEqual([{ id: "aud", type: "audience", label: "Plain" }]);
    expect(pending({ settings: [MODE, KEY, { ...KEY, id: "key2" }] }).manifest.settings?.map((x) => x.id)).toEqual(["mode", "key"]);
    expect(pending({ settings: [AUD, MODE] }).manifest.settings?.map((x) => x.id)).toEqual(["mode"]);
    expect(pending({ settings: undefined }).manifest.settings).toBeUndefined();
  });
  it("cuts long text and keeps at most 8 entries", () => {
    const long = pending({ settings: [{ ...MODE, label: "L".repeat(80), options: [MODE.options[1], { value: "b", label: "B", notice: "n".repeat(250) }] }] });
    const c = long.manifest.settings?.[0];
    expect(c?.label.length).toBe(64);
    expect(c?.type === "choice" && c.options[1]?.notice?.length).toBe(200);
    const many = Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, type: "audience", label: `A${i}` }));
    expect(pending({ settings: many }).manifest.settings).toHaveLength(8);
  });
});

describe("Q160 settings form", () => {
  it("not linked: the cloud option is disabled with the link, the first usable one is chosen and its fields are required", () => {
    form(pending(), false);
    expect(radio("shared").disabled).toBe(true);
    expect(radio("own").checked).toBe(true);
    const link = screen.getByTestId("plugin-settings-cloud-link");
    expect(link.getAttribute("href")).toBe("/settings/connections");
    expect(link.parentElement?.textContent).toContain("Link this Orcie first");
    expect(screen.getByTestId("plugin-settings-notice").textContent).toBe("You set up the app yourself.");
    expect(radio("own").getAttribute("aria-describedby")).toContain(screen.getByTestId("plugin-settings-notice").id);
    expect(screen.getByTestId("plugin-settings-field").getAttribute("data-setting")).toBe("aud");
    expect(keyInput()?.getAttribute("data-setting")).toBe("key");
    expect(screen.getByTestId("plugins-approve-submit").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("plugin-settings-blocks").textContent).toBe("Fill in Project number to approve.");
  });

  it("an empty field blocks Approve and takes focus; filled, it approves with the secret", () => {
    const { onApprove } = form(pending(), false);
    const aud = screen.getByTestId("plugin-settings-field") as HTMLInputElement;
    submit();
    expect(onApprove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(aud);
    fireEvent.change(aud, { target: { value: "  " } });
    expect(screen.getByTestId("plugin-settings-blocks")).toBeTruthy();
    fireEvent.change(aud, { target: { value: "123" } });
    expect(screen.getByTestId("plugin-settings-blocks").textContent).toBe("Fill in App key to approve.");
    const submitEl = screen.getByTestId("plugins-approve-submit");
    expect(submitEl.getAttribute("aria-describedby")).toContain(screen.getByTestId("plugin-settings-blocks").id);
    submit();
    expect(document.activeElement).toBe(keyInput());
    const k = keyInput()!;
    k.value = "s3cret"; fireEvent.input(k);
    expect(screen.queryByTestId("plugin-settings-blocks")).toBeNull();
    expect(submitEl.getAttribute("aria-disabled")).toBe("false");
    submit();
    expect(onApprove).toHaveBeenCalledTimes(1);
    const a = onApprove.mock.calls[0]![0] as PluginApproval;
    expect(a.secrets).toEqual({ TOKEN: "s3cret" });
  });

  it("unticking the slot drops its field from the blocks", () => {
    form(pending({ settings: [MODE, KEY] }), false);
    expect(screen.getByTestId("plugin-settings-blocks")).toBeTruthy();
    const box = screen.getAllByTestId("plugins-grant").find((el) => el.getAttribute("data-grant")?.includes("TOKEN")) as HTMLInputElement;
    fireEvent.click(box);
    expect(screen.queryByTestId("plugin-settings-blocks")).toBeNull();
  });

  it("linked: the cloud option can be chosen; the own-app fields are gone and nothing is sent for the slot", () => {
    const { onApprove } = form(pending(), true);
    expect(radio("shared").disabled).toBe(false);
    expect(screen.queryByTestId("plugin-settings-cloud-link")).toBeNull();
    // The first usable option is the cloud one.
    expect(radio("shared").checked).toBe(true);
    expect(screen.getByTestId("plugin-settings-notice").textContent).toBe("Messages pass through the Orcie cloud.");
    expect(screen.queryByTestId("plugin-settings-field")).toBeNull();
    expect(keyInput()).toBeNull();
    expect(screen.queryByTestId("plugin-settings-blocks")).toBeNull();
    fireEvent.click(radio("own"));
    expect(radio("own").checked).toBe(true);
    expect(screen.getByTestId("plugin-settings-field")).toBeTruthy();
    fireEvent.click(radio("shared"));
    expect(screen.queryByTestId("plugin-settings-field")).toBeNull();
    submit();
    expect((onApprove.mock.calls[0]![0] as PluginApproval).secrets ?? {}).toEqual({});
  });

  it("while the link is unread, the cloud option is disabled and no link shows yet", () => {
    form(pending(), undefined);
    expect(radio("shared").disabled).toBe(true);
    expect(radio("own").checked).toBe(true);
    expect(screen.queryByTestId("plugin-settings-cloud-link")).toBeNull();
  });

  it("a radio group is named by its label, in a Settings group", () => {
    form(pending(), false);
    expect(screen.getByRole("group", { name: "How it connects" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Your own app" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Project number" }).getAttribute("aria-required")).toBe("true");
  });

  it("zh-CN", () => {
    act(() => setLocale("zh-CN"));
    form(pending(), false);
    expect(screen.getByRole("group", { name: "设置" })).toBeTruthy();
    expect(screen.getByTestId("plugin-settings-cloud-link").textContent).toBe("设置 → 连接");
    expect(screen.getByTestId("plugin-settings-cloud-link").parentElement?.textContent).toContain("请先关联此 Orcie");
    expect(screen.getByTestId("plugin-settings-blocks").textContent).toBe("请填写“Project number”，才能批准。");
  });
});

describe("Q160 a hidden secret drawn again is empty", () => {
  it("blocks again after its choice goes and comes back", () => {
    form(pending({ settings: [MODE, KEY] }), true);
    fireEvent.click(radio("own"));
    const k = keyInput()!;
    k.value = "s3cret"; fireEvent.input(k);
    expect(screen.queryByTestId("plugin-settings-blocks")).toBeNull();
    fireEvent.click(radio("shared"));
    expect(keyInput()).toBeNull();
    expect(screen.getByText("Not needed for this choice.")).toBeTruthy();
    fireEvent.click(radio("own"));
    expect(keyInput()?.value).toBe("");
    expect(screen.getByTestId("plugin-settings-blocks").textContent).toBe("Fill in App key to approve.");
  });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
async function makeApi(cloud: () => Response) {
  const urls: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    urls.push(u);
    if (u === "/api/plugins") return json({ docker: true, plugins: [] });
    if (u === "/api/cloud") return cloud();
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  return { api, urls };
}

describe("Q160 install card reads the cloud link", () => {
  it("registered: the cloud option can be picked", async () => {
    const { api } = await makeApi(() => json({ offered: true, registered: true }));
    render(<PluginInstall api={api} onSignedOut={vi.fn()} opened={{ pending: pending(), seq: 1 }} />);
    await waitFor(() => expect(radio("shared").disabled).toBe(false));
    expect(screen.queryByTestId("plugin-settings-cloud-link")).toBeNull();
  });
  it("not registered, or the read fails: disabled with the link", async () => {
    for (const cloud of [() => json({ offered: true, registered: false }), () => json({ error: "boom" }, 500)]) {
      const { api } = await makeApi(cloud);
      const r = render(<PluginInstall api={api} onSignedOut={vi.fn()} opened={{ pending: pending(), seq: 1 }} />);
      await screen.findByTestId("plugin-settings-cloud-link");
      expect(radio("shared").disabled).toBe(true);
      r.unmount();
    }
  });
  it("is not read for a card with no cloud option", async () => {
    const { api, urls } = await makeApi(() => json({ registered: true }));
    render(<PluginInstall api={api} onSignedOut={vi.fn()} opened={{ pending: pending({ settings: [{ ...MODE, options: [MODE.options[1], { value: "b", label: "B" }] }] }), seq: 1 }} />);
    await screen.findByTestId("plugins-approve");
    expect(urls).not.toContain("/api/cloud");
  });
});
