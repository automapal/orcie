// #1518 [automapal-orcie-fe-4]: the Update card asks for a value for each newly granted secret, the way the approve card does
// (docs/design/plugins-settings-ui.md §4, §5): one password field per ticked new secret, none for a slot that already exists,
// unticking drops the field and its value, and confirm sends the typed values in `secrets` and clears the fields. en + zh-CN.
// Fails on main: the Update card has no value field and approvePluginUpdate always sends `secrets: {}`.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { newSecretValues } from "../../src/PluginManage";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
type Row = Record<string, unknown>;
const TOKEN = { name: "NTFY_TOKEN", label: "ntfy token", hosts: ["ntfy.sh"] };
const HOOK = { name: "NTFY_HOOK_SECRET", label: "Webhook signing secret", hosts: ["ntfy.sh"] };
const PUSH = { name: "NTFY_PUSH_KEY", label: "Push key", hosts: ["api.ntfy.sh"] };
const ntfy = (over: Row = {}): Row => ({
  id: "ntfy", name: "ntfy", version: "1.2.0", author: "Example", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: { notify: [{ id: "push", label: "ntfy" }] }, net: ["ntfy.sh"], secrets: ["NTFY_TOKEN"], people: [] },
  slots: [{ ...TOKEN, set: true }], ...over,
});
// The update asks for two new secrets, and (wrongly, but a field must still not show) lists the existing NTFY_TOKEN slot as new too.
const extra = { ports: {}, net: ["api.ntfy.sh"], secrets: ["NTFY_HOOK_SECRET", "NTFY_PUSH_KEY", "NTFY_TOKEN"], people: [] };
const pkg = () => ({
  pendingId: "pend_1", badge: "verified", update: { from: "1.2.0", moreGrants: true, newGrants: extra },
  manifest: { id: "ntfy", name: "ntfy", version: "2.0.0", secrets: [TOKEN, HOOK, PUSH] },
});

type Call = { method: string; url: string; body?: unknown };
async function setup() {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ method, url: u, ...(body !== undefined ? { body } : {}) });
    if (u === "/api/plugins" && method === "GET") return json({ docker: true, plugins: [ntfy()] });
    if (method === "POST" && u === "/api/plugins/packages") return json(pkg());
    if (method === "POST" && u === "/api/plugins/ntfy/approve") return json(ntfy({ version: "2.0.0" }));
    if (method === "DELETE" && u.startsWith("/api/plugins/packages/")) return new Response(null, { status: 204 });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
  await screen.findAllByTestId("plugins-row");
  return { calls };
}
const row = () => screen.getAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === "ntfy")!;
const openCard = async () => {
  fireEvent.click(within(row()).getByTestId("plugins-update"));
  const input = within(row()).getByTestId("plugins-install-file") as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "ntfy-2.0.0.orcieplugin")] });
  fireEvent.change(input);
  fireEvent.click(within(row()).getByTestId("plugins-install-check"));
  await within(row()).findAllByTestId("plugins-grant");
  return within(row()).getByTestId("plugins-install-card");
};
const fields = (card: HTMLElement) => within(card).queryAllByTestId("plugins-secret-input") as HTMLInputElement[];
const box = (card: HTMLElement, key: string) => within(card).getAllByTestId("plugins-grant").find((b) => b.getAttribute("data-grant") === key)!;

afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1518 Update card secret values (%s)", (locale) => {
  it("shows one labelled password field per ticked new secret, none for an existing slot, and sends the typed values", async () => {
    act(() => setLocale(locale));
    const { calls } = await setup();
    const card = await openCard();
    expect(fields(card).map((f) => f.getAttribute("data-secret"))).toEqual(["NTFY_HOOK_SECRET", "NTFY_PUSH_KEY"]);
    const hook = within(card).getByLabelText(t("plugins.secret.value", { label: HOOK.label }), { exact: false }) as HTMLInputElement;
    expect(hook.type).toBe("password");
    expect(hook.getAttribute("autocomplete")).toBe("off");
    expect(document.getElementById(hook.getAttribute("aria-describedby")!)!.textContent).toBe(t("plugins.update.secretLater"));
    // Unticking a secret drops its field; ticking it again brings back an empty one.
    fireEvent.change(fields(card)[1]!, { target: { value: "typed-then-dropped" } });
    fireEvent.click(box(card, "secret:NTFY_PUSH_KEY"));
    expect(fields(card).map((f) => f.getAttribute("data-secret"))).toEqual(["NTFY_HOOK_SECRET"]);
    fireEvent.click(box(card, "secret:NTFY_PUSH_KEY"));
    expect(fields(card)[1]!.value).toBe("");
    fireEvent.click(box(card, "secret:NTFY_PUSH_KEY"));
    fireEvent.change(hook, { target: { value: "whsec_123" } });
    fireEvent.click(within(card).getByTestId("plugins-update-confirm"));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.url === "/api/plugins/ntfy/approve")).toHaveLength(1));
    const body = calls.find((c) => c.url === "/api/plugins/ntfy/approve")!.body as { secrets: unknown; grants: { secrets: string[] } };
    expect(body.secrets).toEqual({ NTFY_HOOK_SECRET: "whsec_123" });
    expect(body.grants.secrets).toEqual(["NTFY_TOKEN", "NTFY_HOOK_SECRET"]);
    // Read once: the field is cleared as soon as confirm is pressed and the value is in no attribute.
    expect(hook.value).toBe("");
    expect(document.body.innerHTML).not.toContain("whsec_123");
  });

  it("an empty field sends no value, so the slot can be set later in Settings", async () => {
    act(() => setLocale(locale));
    const { calls } = await setup();
    const card = await openCard();
    fireEvent.click(within(card).getByTestId("plugins-update-confirm"));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.url === "/api/plugins/ntfy/approve")).toHaveLength(1));
    expect((calls.find((c) => c.url === "/api/plugins/ntfy/approve")!.body as { secrets: unknown }).secrets).toEqual({});
  });
});

describe("#1518 newSecretValues", () => {
  it("keeps ticked, new, non-empty values only", () => {
    const vals: Record<string, string> = { A: "a", B: "b", C: "", D: "d" };
    const ticked = new Set(["secret:A", "secret:C", "secret:D"]);
    expect(newSecretValues(["A", "B", "C", "D"], [{ name: "D" }], ticked, (n) => vals[n] ?? "")).toEqual({ A: "a" });
  });
});
