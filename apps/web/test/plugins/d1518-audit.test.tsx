// #1518 acceptance audit (Q48) [automapal-orcie-fe-3]: one test per criterion of the issue, against main as it is, in en and
// zh-CN. A plain `it` is a criterion main meets; an `it.fails` marks a gap, with the reason on the line above it.
// The issue: the Update card gives each newly granted secret a password field, read once at submit and sent in the approve
// body's `secrets`; unticking the secret's host unticks the secret too (`plugins-secret-why`), as on the install approve form;
// slots that already exist keep their value and get no field; with unit tests and the #1513 real-route e2e. Web only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const KEY = { name: "ACME_KEY", label: "API key", hosts: ["acme.example"] };
const SIGN = { name: "ACME_SIGNING", label: "Signing secret", hosts: ["acme.example"] };
const PUSH = { name: "ACME_PUSH", label: "Push token", hosts: ["push.acme.example"] };
const acme = (version = "1.0.0") => ({
  id: "acme", name: "Acme", version, author: "Example", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: { notify: [{ id: "ping", label: "Acme" }] }, net: ["acme.example"], secrets: ["ACME_KEY"], people: [] },
  slots: [{ ...KEY, set: true }],
});
// The update adds one host and two secrets; ACME_PUSH needs the new host. It also lists the existing ACME_KEY slot as new; that
// slot must still get no field and keep its value.
const newGrants = { ports: {}, net: ["push.acme.example"], secrets: ["ACME_KEY", "ACME_SIGNING", "ACME_PUSH"], people: [] };
const pkg = {
  pendingId: "pend_a", badge: "verified", update: { from: "1.0.0", moreGrants: true, newGrants },
  manifest: { id: "acme", name: "Acme", version: "2.0.0", net: ["acme.example", "push.acme.example"], secrets: [KEY, SIGN, PUSH] },
};

type Call = { method: string; url: string; body?: unknown };
async function setup() {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "olu", displayName: "Olu", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ method, url: u, ...(body !== undefined ? { body } : {}) });
    if (u === "/api/plugins" && method === "GET") return json({ docker: true, plugins: [acme()] });
    if (method === "POST" && u === "/api/plugins/packages") return json(pkg);
    if (method === "POST" && u === "/api/plugins/acme/approve") return json(acme("2.0.0"));
    if (method === "DELETE" && u.startsWith("/api/plugins/packages/")) return new Response(null, { status: 204 });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
  await screen.findAllByTestId("plugins-row");
  const approves = () => calls.filter((c) => c.method === "POST" && c.url === "/api/plugins/acme/approve");
  return { api, calls, approves };
}
const row = () => screen.getAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === "acme")!;
async function openCard() {
  fireEvent.click(within(row()).getByTestId("plugins-update"));
  const input = within(row()).getByTestId("plugins-install-file") as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "acme-2.0.0.orcieplugin")] });
  fireEvent.change(input);
  fireEvent.click(within(row()).getByTestId("plugins-install-check"));
  await within(row()).findAllByTestId("plugins-grant");
  return within(row()).getByTestId("plugins-install-card");
}
const fields = (card: HTMLElement) => within(card).queryAllByTestId("plugins-secret-input") as HTMLInputElement[];
const names = (card: HTMLElement) => fields(card).map((f) => f.getAttribute("data-secret"));
const box = (card: HTMLElement, key: string) =>
  within(card).getAllByTestId("plugins-grant").find((b) => b.getAttribute("data-grant") === key) as HTMLInputElement;
const field = (card: HTMLElement, name: string) => fields(card).find((f) => f.getAttribute("data-secret") === name)!;

afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1518 audit (%s)", (lang) => {
  it("#1518: each ticked new secret gets a labelled password field; the existing slot gets none", async () => {
    act(() => setLocale(lang));
    await setup();
    const card = await openCard();
    expect(names(card)).toEqual(["ACME_SIGNING", "ACME_PUSH"]);
    expect(within(card).queryByText(t("plugins.secret.value", { label: KEY.label }), { exact: false })).toBeNull();
    for (const s of [SIGN, PUSH]) {
      const f = within(card).getByLabelText(t("plugins.secret.value", { label: s.label }), { exact: false }) as HTMLInputElement;
      expect(f).toBe(field(card, s.name));
      expect(f.type).toBe("password");
      expect(f.getAttribute("autocomplete")).toBe("off");
      expect(f.value).toBe("");
    }
  });

  it("#1518: confirm sends the typed values in `secrets`, reads them once (fields cleared) and keeps them out of the DOM", async () => {
    act(() => setLocale(lang));
    const { approves } = await setup();
    const card = await openCard();
    fireEvent.change(field(card, "ACME_SIGNING"), { target: { value: "sig-canary-1" } });
    fireEvent.change(field(card, "ACME_PUSH"), { target: { value: "push-canary-2" } });
    expect(document.body.innerHTML).not.toContain("canary");
    const inputs = fields(card);
    fireEvent.click(within(card).getByTestId("plugins-update-confirm"));
    await waitFor(() => expect(approves()).toHaveLength(1));
    const body = approves()[0]!.body as { pendingId: string; secrets: unknown; grants: { secrets: string[]; net: string[] } };
    expect(body.secrets).toEqual({ ACME_SIGNING: "sig-canary-1", ACME_PUSH: "push-canary-2" });
    expect(body.grants.secrets).toEqual(["ACME_KEY", "ACME_SIGNING", "ACME_PUSH"]);
    for (const f of inputs) expect(f.value).toBe("");
    expect(document.body.innerHTML).not.toContain("canary");
  });

  it("#1518: an empty field sends no value, and the existing slot is never in `secrets` (it keeps its value)", async () => {
    act(() => setLocale(lang));
    const { approves } = await setup();
    const card = await openCard();
    fireEvent.change(field(card, "ACME_PUSH"), { target: { value: "p" } });
    fireEvent.click(within(card).getByTestId("plugins-update-confirm"));
    await waitFor(() => expect(approves()).toHaveLength(1));
    expect((approves()[0]!.body as { secrets: unknown }).secrets).toEqual({ ACME_PUSH: "p" });
  });

  it("#1518: unticking a new secret drops its field and its value; the value is not sent", async () => {
    act(() => setLocale(lang));
    const { approves } = await setup();
    const card = await openCard();
    fireEvent.change(field(card, "ACME_SIGNING"), { target: { value: "dropped" } });
    fireEvent.click(box(card, "secret:ACME_SIGNING"));
    expect(names(card)).toEqual(["ACME_PUSH"]);
    fireEvent.click(box(card, "secret:ACME_SIGNING"));
    expect(field(card, "ACME_SIGNING").value).toBe("");
    fireEvent.click(box(card, "secret:ACME_SIGNING"));
    fireEvent.click(within(card).getByTestId("plugins-update-confirm"));
    await waitFor(() => expect(approves()).toHaveLength(1));
    const body = approves()[0]!.body as { secrets: unknown; grants: { secrets: string[] } };
    expect(body.secrets).toEqual({});
    expect(body.grants.secrets).toEqual(["ACME_KEY", "ACME_PUSH"]);
  });

  // Gap: the Update card's grant boxes only toggle their own key (PluginManage.tsx, the new-grant checkbox onChange); it does
  // not use pluginGrants.setGrant, so unticking the new host push.acme.example leaves ACME_PUSH ticked with its field, and no
  // `plugins-secret-why` note shows. The install approve form (PluginApproveForm.tsx) does both.
  it.fails("#1518: unticking a new secret's host unticks the secret, drops its field and says why (plugins-secret-why)", async () => {
    act(() => setLocale(lang));
    await setup();
    const card = await openCard();
    fireEvent.click(box(card, "net:push.acme.example"));
    expect(box(card, "net:push.acme.example").checked).toBe(false);
    expect(box(card, "secret:ACME_PUSH").checked).toBe(false);
    expect(names(card)).toEqual(["ACME_SIGNING"]);
    expect(within(card).getByTestId("plugins-secret-why")).toBeInTheDocument();
  });
});

describe("#1518 audit: the wire and the tests", () => {
  it("#1518: approvePluginUpdate sends the values in the approve body's `secrets`", async () => {
    const { api, approves } = await setup();
    await api.approvePluginUpdate("acme", "pend_a", newGrants as never, { ACME_PUSH: "v" });
    expect(approves().at(-1)!.body).toMatchObject({ pendingId: "pend_a", secrets: { ACME_PUSH: "v" } });
  });

  it("#1518: a unit test checks the fields, the untick, the sent values and the clearing", () => {
    const src = readFileSync(resolve(__dirname, "fe4-1518-update-secret-values.test.tsx"), "utf8");
    expect(src).toContain('"plugins-secret-input"');
    expect(src).toContain("body.secrets).toEqual({ NTFY_HOOK_SECRET");
    expect(src).toContain('expect(hook.value).toBe("")');
    expect(src).toContain("newSecretValues");
  });

  it("#1518: the real-route e2e updates to a version with a new secret, types it and checks it is set", () => {
    const src = readFileSync(resolve(__dirname, "../../../../packages/e2e/tests/fe4-1440-update-secret-real.spec.ts"), "utf8");
    expect(src).toContain("plugins-update-confirm");
    expect(src).toContain("[data-secret=ACME_WEBHOOK_SECRET]");
    expect(src).toContain("[data-secret=ACME_TOKEN]\")).toHaveCount(0)");
    expect(src).toContain("plugins-secret-state");
  });
});
