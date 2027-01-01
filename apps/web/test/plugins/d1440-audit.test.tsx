// #1440 acceptance audit (Q123), web half [automapal-orcie-fe], base 8b7cf1127: one test per criterion of the issue's web side,
// against main as it is, in en and zh-CN. A plain `it` is a criterion main meets; an `it.fails` marks a gap, with the reason on the
// line above it. The criteria: the install screen lists every permission the plugin asks for; a plugin can be turned off and
// uninstalled in Settings → Plugins; "write your first plugin" guides exist in en and zh-CN and are linked.
// Gaps: none (Q152 [automapal-orcie-fe-3] linked the guide from Settings → Plugins).
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { PluginInstall } from "../../src/PluginInstall";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";
import { netKey, PEOPLE_LINK, portKey, secretKey } from "../../src/pluginGrants";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const manifest = {
  id: "acme-chat", name: "Acme Chat", version: "1.2.0", author: "Acme Ltd", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
  ports: { signin: [{ id: "sso", label: "Acme SSO" }], notify: [{ id: "dm", label: "Acme DM", link: true }], hooks: [{ path: "events" }] },
  net: ["api.acme.example", "files.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "API token", hosts: ["api.acme.example"] }],
  people: ["link"],
};
const row = (over: Record<string, unknown> = {}) => ({
  id: "acme-chat", name: "Acme Chat", version: "1.2.0", author: "Acme Ltd", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: { notify: [{ id: "dm", label: "Acme DM" }] }, net: ["api.acme.example"], secrets: [], people: [] }, slots: [], ...over,
});

type Call = { method: string; url: string };
async function setup(list: Record<string, unknown>[] = [row()]) {
  const calls: Call[] = [];
  let rows = list;
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    calls.push({ method, url: u });
    if (u === "/api/plugins" && method === "GET") return json({ docker: true, plugins: rows });
    if (u === "/api/plugins/packages" && method === "POST") return json({ pendingId: "p_1", badge: "verified", manifest });
    if (u === "/api/plugins/acme-chat/disable" && method === "POST") return json(row({ state: "off" }));
    if (u === "/api/plugins/acme-chat" && method === "DELETE") { rows = []; return new Response(null, { status: 204 }); }
    if (method === "DELETE" && u.startsWith("/api/plugins/packages/")) return new Response(null, { status: 204 });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}
const rowEl = () => screen.queryAllByTestId("plugins-row").find((r) => r.getAttribute("data-plugin") === "acme-chat");

const ROOT = resolve(__dirname, "../../../..");
const GUIDE = { en: "docs/guide/first-plugin.md", "zh-CN": "docs/guide/first-plugin.zh-CN.md" } as const;
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1440 audit, web half (%s)", (lang) => {
  it("#1440: the install screen lists each permission the plugin asks for, ticked, in the reader's language", async () => {
    act(() => setLocale(lang));
    const { api, calls } = await setup();
    render(<PluginInstall api={api} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("plugins-install"));
    const input = await screen.findByTestId("plugins-install-file") as HTMLInputElement;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "acme-chat-1.2.0.orcieplugin")] });
    fireEvent.change(input);
    fireEvent.click(screen.getByTestId("plugins-install-check"));
    const form = await screen.findByTestId("plugins-approve");
    expect(calls).toContainEqual({ method: "POST", url: "/api/plugins/packages" });
    const boxes = within(form).getAllByTestId("plugins-grant") as HTMLInputElement[];
    const keys = boxes.map((b) => b.getAttribute("data-grant"));
    for (const k of [portKey("signin", "sso"), portKey("notify", "dm"), portKey("hooks", "events"), netKey("api.acme.example"),
      netKey("files.acme.example"), secretKey("ACME_TOKEN"), PEOPLE_LINK]) expect(keys).toContain(k);
    expect(boxes.every((b) => b.checked)).toBe(true);
    const text = form.textContent ?? "";
    for (const s of ["Acme SSO", "Acme DM", "/plugins/acme-chat/hook/events", "api.acme.example", "files.acme.example", "ACME_TOKEN"]) expect(text).toContain(s);
    expect(text).toContain(t("plugins.approve.ports"));
    expect(within(form).getByTestId("plugins-approve-submit")).toBeTruthy();
  });

  it("#1440: Settings → Plugins turns a plugin off with its switch (a sign-in plugin warns first)", async () => {
    act(() => setLocale(lang));
    const { api, calls } = await setup([row({ signInOnly: 2 })]);
    render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
    await screen.findAllByTestId("plugins-row");
    fireEvent.click(within(rowEl()!).getByTestId("plugins-switch"));
    const confirm = within(rowEl()!).getByTestId("plugins-disable-confirm");
    expect(confirm.textContent).toContain(t("plugins.disable.warnSignIn", { count: 2, name: "Acme Chat" }));
    expect(calls.some((c) => c.url.endsWith("/disable"))).toBe(false);
    fireEvent.click(within(confirm).getByTestId("plugins-disable-yes"));
    await waitFor(() => expect(within(rowEl()!).getByTestId("plugins-state").getAttribute("data-state")).toBe("off"));
    expect(calls).toContainEqual({ method: "POST", url: "/api/plugins/acme-chat/disable" });
  });

  it("#1440: Settings → Plugins uninstalls a plugin after a confirm, and says so", async () => {
    act(() => setLocale(lang));
    const { api, calls } = await setup();
    render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
    await screen.findAllByTestId("plugins-row");
    fireEvent.click(within(rowEl()!).getByTestId("plugins-remove"));
    const confirm = within(rowEl()!).getByTestId("plugins-remove-confirm");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(within(confirm).getByTestId("plugins-remove-yes"));
    await waitFor(() => expect(rowEl()).toBeUndefined());
    expect(calls).toContainEqual({ method: "DELETE", url: "/api/plugins/acme-chat" });
    expect(await screen.findByText(t("plugins.removed", { name: "Acme Chat" }))).toBeTruthy();
  });

  it("#1440: the guide exists in this language, names itself, and links the other language", () => {
    const other = lang === "en" ? GUIDE["zh-CN"] : GUIDE.en;
    expect(existsSync(join(ROOT, GUIDE[lang]))).toBe(true);
    const md = read(GUIDE[lang]);
    expect(md.split("\n")[0]).toBe(lang === "en" ? "# Write your first plugin" : "# 编写你的第一个插件");
    expect(md).toContain(`](${other.split("/").pop()})`);
    // Linked from the install and publish guides in the same language.
    const suffix = lang === "en" ? ".md" : ".zh-CN.md";
    for (const g of ["install-plugin", "publish-plugin"]) expect(read(`docs/guide/${g}${suffix}`)).toContain(`](${GUIDE[lang].split("/").pop()})`);
  });

  // Closed by Q152 [automapal-orcie-fe-3]: Install a plugin links the guide in the reader's language, opening in a new tab.
  it("#1440: Settings → Plugins links the \"write your first plugin\" guide", async () => {
    act(() => setLocale(lang));
    const { api } = await setup();
    render(<PluginInstall api={api} onSignedOut={vi.fn()} />);
    const link = await screen.findByTestId("plugins-guide-link") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(`https://github.com/automapal/orcie/blob/main/${GUIDE[lang]}`);
    expect(existsSync(join(ROOT, GUIDE[lang]))).toBe(true);
    expect([link.target, link.rel]).toEqual(["_blank", "noopener noreferrer"]);
    expect(link.textContent).toBe(`${t("plugins.guide.link")} ${t("plugins.guide.newTab")}`);
    expect(t("plugins.guide.link")).toBe(lang === "en" ? "Write your first plugin" : "编写你的第一个插件"); // the guide's own title
  });
});
