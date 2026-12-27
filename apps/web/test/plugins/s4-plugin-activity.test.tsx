// #1440 slice 4 [automapal-orcie-frontend]: a plugin's Activity disclosure (plugins-settings-ui.md §6, §7, §9): loads on first
// open only, newest first as the server sends, kinds in words with the raw kind kept, details as plain text, empty and failed
// states, Refresh, a stale answer never wins; and the api's audit reader drops bad lines and keeps at most 100.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api, pluginAuditOf, type PluginAuditLine } from "../../src/api";
import { PluginActivity, pluginKindWords } from "../../src/PluginActivity";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";
const EN = en as unknown as Record<string, string>, ZH = zh as unknown as Record<string, string>;

const now = Date.now();
const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
const LINES: PluginAuditLine[] = [
  { at: iso(2), kind: "plugin.fetch", detail: "GET https://api.example.com/v1/items?page=2" },
  { at: iso(90), kind: "plugin.weird_new_kind", detail: "<b>not bold</b> <a href='https://x.example'>x</a>" },
  { at: iso(60 * 30), kind: "plugin.installed", detail: "" },
];
const fakeApi = (impl: (id: string) => Promise<readonly PluginAuditLine[]>) => ({ pluginAudit: vi.fn(impl) });
const deferred = <T,>() => { let resolve!: (v: T) => void, reject!: (e: unknown) => void; const p = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1440 s4 plugin Activity (%s)", (locale) => {
  it("is a closed disclosure that loads the audit once, on first open", async () => {
    act(() => setLocale(locale));
    const api = fakeApi(async () => LINES);
    render(<PluginActivity api={api} pluginId="weather" />);
    const btn = screen.getByTestId("plugins-activity");
    expect(btn.textContent).toBe(t("plugins.activity"));
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(api.pluginAudit).not.toHaveBeenCalled();
    const panel = document.getElementById(btn.getAttribute("aria-controls")!)!;
    expect(panel.hidden).toBe(true);
    fireEvent.click(btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    await screen.findByTestId("plugins-activity-list");
    expect(api.pluginAudit).toHaveBeenCalledTimes(1);
    expect(api.pluginAudit).toHaveBeenCalledWith("weather");
    expect(within(panel).getByText(t("plugins.activity.lead"))).toBeTruthy();
    fireEvent.click(btn); fireEvent.click(btn); // close and open again: no new load
    expect(api.pluginAudit).toHaveBeenCalledTimes(1);
  });

  it("shows lines newest first: time in words with the full time, kind in words with the raw kind, detail as plain text", async () => {
    act(() => setLocale(locale));
    render(<PluginActivity api={fakeApi(async () => LINES)} pluginId="weather" />);
    fireEvent.click(screen.getByTestId("plugins-activity"));
    const list = await screen.findByTestId("plugins-activity-list");
    expect(list.tagName).toBe("OL");
    const items = within(list).getAllByTestId("plugins-activity-line");
    expect(items).toHaveLength(3);
    expect(items.every((li) => li.tagName === "LI")).toBe(true);
    const time = items[0]!.querySelector("time")!;
    expect(time.getAttribute("datetime")).toBe(LINES[0]!.at);
    expect(time.textContent).toBe(t("time.minAgo", { count: 2 }));
    expect(time.getAttribute("title")).toMatch(/\d/);
    const kinds = items.map((li) => li.querySelector("[data-kind]")!);
    expect(kinds.map((k) => k.getAttribute("data-kind"))).toEqual(["plugin.fetch", "plugin.weird_new_kind", "plugin.installed"]);
    expect(kinds[0]!.textContent).toBe(t("plugins.kind.fetch"));
    expect(kinds[1]!.textContent).toBe("plugin.weird_new_kind"); // unknown kind: the raw kind
    expect(kinds[2]!.textContent).toBe(t("plugins.kind.installed"));
    // Details are never HTML and never links.
    expect(items[1]!.querySelector("b, a")).toBeNull();
    expect(items[1]!.querySelector("code")!.textContent).toBe(LINES[1]!.detail);
    expect(list.querySelector("a")).toBeNull();
    expect(items[2]!.querySelector("code")).toBeNull(); // an empty detail adds nothing
  });

  it("no lines reads No activity yet.", async () => {
    act(() => setLocale(locale));
    render(<PluginActivity api={fakeApi(async () => [])} pluginId="weather" />);
    fireEvent.click(screen.getByTestId("plugins-activity"));
    expect((await screen.findByTestId("plugins-activity-none")).textContent).toBe(t("plugins.activity.none"));
    expect(screen.queryByTestId("plugins-activity-list")).toBeNull();
  });

  it("a failed load is an alert; Refresh loads again and keeps focus", async () => {
    act(() => setLocale(locale));
    let fail = true;
    const api = fakeApi(async () => { if (fail) throw new Error("500"); return LINES; });
    render(<PluginActivity api={api} pluginId="weather" />);
    fireEvent.click(screen.getByTestId("plugins-activity"));
    const err = await screen.findByTestId("plugins-activity-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toBe(t("plugins.activity.loadFailed"));
    fail = false;
    const refresh = screen.getByTestId("plugins-activity-refresh");
    expect(refresh.textContent).toBe(t("plugins.activity.refresh"));
    act(() => refresh.focus());
    fireEvent.click(refresh);
    await screen.findByTestId("plugins-activity-list");
    expect(screen.queryByTestId("plugins-activity-error")).toBeNull();
    expect(api.pluginAudit).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(refresh);
  });
});

describe("#1440 s4 plugin Activity, loads", () => {
  it("Refresh while loading does not start a second load; the shown lines stay while a refresh loads", async () => {
    const calls: ReturnType<typeof deferred<readonly PluginAuditLine[]>>[] = [];
    const api = fakeApi(() => { const d = deferred<readonly PluginAuditLine[]>(); calls.push(d); return d.p; });
    render(<PluginActivity api={api} pluginId="weather" />);
    fireEvent.click(screen.getByTestId("plugins-activity"));
    const refresh = screen.getByTestId("plugins-activity-refresh");
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(refresh);
    expect(calls).toHaveLength(1);
    await act(async () => calls[0]!.resolve([LINES[2]!]));
    expect(screen.getAllByTestId("plugins-activity-line")).toHaveLength(1);
    fireEvent.click(refresh);
    expect(screen.getAllByTestId("plugins-activity-line")).toHaveLength(1);
    await act(async () => calls[1]!.resolve(LINES));
    await waitFor(() => expect(screen.getAllByTestId("plugins-activity-line")).toHaveLength(3));
  });

  it("reads GET /api/plugins/:id/audit through the api, id encoded", async () => {
    const seen: string[] = [];
    const api = new Api({ fetch: (async (url: string | URL | Request) => {
      seen.push(String(url));
      return new Response(JSON.stringify({ lines: LINES }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch });
    expect(await api.pluginAudit("we/ather")).toEqual(LINES);
    expect(seen).toEqual(["/api/plugins/we%2Father/audit"]);
  });
});

describe("#1440 s4 pluginAuditOf", () => {
  it("drops lines that are not {at, kind, detail} strings and keeps at most 100", () => {
    expect(pluginAuditOf(null)).toEqual([]);
    expect(pluginAuditOf({ lines: "x" })).toEqual([]);
    const good = { at: iso(1), kind: "plugin.fetch", detail: "d" };
    expect(pluginAuditOf({ lines: [good, null, { ...good, at: "not a time" }, { ...good, kind: "" }, { ...good, kind: 3 }, { at: good.at, kind: good.kind }, { ...good, extra: 1 }] }))
      .toEqual([good, good]);
    expect(pluginAuditOf({ lines: Array.from({ length: 140 }, () => good) })).toHaveLength(100);
  });
});

describe("#1440 s4 strings", () => {
  const KINDS = ["plugin.installed", "plugin.updated", "plugin.removed", "plugin.approved", "plugin.enabled", "plugin.disabled", "plugin.started",
    "plugin.crashed", "plugin.failing", "plugin.fetch", "plugin.refused", "plugin.secret.set", "plugin.secret.held", "plugin.hook", "plugin.signin", "plugin.link",
    "plugin.forget", "notify.sent", "notify.failed", "notify.limited", "plugin.store.auto_update"];
  it("every §7 kind has words in en and zh-CN, keyed without the plugin. prefix", () => {
    for (const k of KINDS) {
      const key = `plugins.kind.${k.replace(/^plugin\./, "")}`;
      expect(EN[key], key).toBeTruthy();
      expect(ZH[key], key).toBeTruthy();
      expect(pluginKindWords(k, (x) => t(x, undefined, "zh-CN"))).toBe(ZH[key]);
    }
    expect(pluginKindWords("toString", (x) => t(x))).toBe("toString");
  });
  it("#1550 item 7 [automapal-orcie-fe-4]: plugin.secret.held reads in words, not as the raw kind", () => {
    expect(pluginKindWords("plugin.secret.held", (x) => t(x))).toBe("New host held for approval");
    expect(pluginKindWords("plugin.secret.held", (x) => t(x, undefined, "zh-CN"))).toBe("新主机待批准");
  });
  it("match §7 and never say connector", () => {
    expect(t("plugins.activity.loadFailed", undefined, "zh-CN")).toBe("无法加载活动记录。请重试。");
    expect(t("plugins.activity.lead")).toBe("The last 100 things this plugin did.");
    for (const cat of [EN, ZH]) {
      for (const [k, v] of Object.entries(cat)) if (k.startsWith("plugins.activity") || k.startsWith("plugins.kind.")) expect(v).not.toMatch(/connector|连接器|連接器/i);
    }
  });
});
