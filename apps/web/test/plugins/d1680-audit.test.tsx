// #1680 acceptance audit, web: a plugin target whose `messages` entry an update dropped shows an entry-specific message, not
// "This plugin is no longer installed"; an uninstalled plugin still shows that. One test per acceptance criterion; a met criterion
// is a plain `it`, a gap would be `it.fails` with its reason. Test only. Strings are literal so a changed text fails here.
// Author: [automapal-orcie-fe]
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import type { ConversationView } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const CONVS = [{ id: "c_1", kind: "room", title: "Support", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" }] as ConversationView[];
const ENTRIES = { tickets: { id: "tickets", label: "New tickets", as: ["self"] }, alerts: { id: "alerts", label: "Alerts", as: ["self"] } };
type Entry = keyof typeof ENTRIES;
const plugin = (entries: Entry[]) => ({
  id: "desk", name: "Desk", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: { messages: entries.map((e) => ENTRIES[e]) }, net: [], secrets: [], people: [] }, slots: [],
  targets: entries.map((e) => ({ entry: e, conversationId: "c_1", asMember: false })),
});

/** Change the "New tickets" target; the server answers 404 not_found, as it does for both cases. `after` is the installed list
 *  GET /api/plugins then gives: the plugin's remaining entries, or null when it was uninstalled. */
async function refusedSave(after: Entry[] | null) {
  let refused = false;
  const puts: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/plugins" && method === "GET") {
      if (!refused) return json({ docker: true, plugins: [plugin(["tickets", "alerts"])] });
      return json({ docker: true, plugins: after === null ? [] : [plugin(after)] });
    }
    if (u === "/api/conversations") return json({ conversations: CONVS });
    if (u.startsWith("/api/conversations/")) return json({ messages: [] });
    if (method === "PUT" && u.startsWith("/api/plugins/desk/messages/")) { puts.push(u); refused = true; return json({ code: "not_found", error: "not_found" }, 404); }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
  fireEvent.click(await screen.findByTestId("plugins-settings"));
  const group = (entry: string) => screen.queryAllByTestId("plugins-target").find((g) => g.getAttribute("data-entry") === entry);
  await waitFor(() => expect(group("tickets")).toBeTruthy());
  fireEvent.click(within(group("tickets")!).getByTestId("plugins-target-change"));
  fireEvent.click(within(group("tickets")!).getByTestId("plugins-target-save"));
  const note = async () => { await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).not.toBe("")); return screen.getByTestId("plugins-note"); };
  return { group, note, puts };
}

afterEach(() => { act(() => setLocale("en")); });

describe("#1680 acceptance audit (web): dropped plugin entry vs uninstalled plugin", () => {
  it("criterion 1: a target whose entry an update dropped shows an entry-specific message, not 'no longer installed'", async () => {
    const { group, note, puts } = await refusedSave(["alerts"]);
    expect(puts).toEqual(["/api/plugins/desk/messages/tickets/target"]);
    const n = await note();
    expect(n).toHaveTextContent("New tickets is no longer in this plugin: its update dropped it, so it has no target to change.");
    expect(n).not.toHaveTextContent("This plugin is no longer installed.");
    expect(n).toHaveAttribute("role", "alert");
    await waitFor(() => expect(group("tickets")).toBeUndefined()); // the row now shows the plugin as it is
    expect(group("alerts")).toBeTruthy();
  });

  it("criterion 2: an uninstalled plugin still shows 'This plugin is no longer installed'", async () => {
    const { note } = await refusedSave(null);
    const n = await note();
    expect(n.textContent).toBe("This plugin is no longer installed.");
    expect(n).toHaveAttribute("role", "alert");
  });

  it("criterion 3: both cases are told apart in 简体中文 too, each with its own text", async () => {
    act(() => setLocale("zh-CN"));
    const dropped = await refusedSave(["alerts"]);
    expect((await dropped.note()).textContent).toBe("“New tickets”已不在此插件中：插件更新时去掉了它，没有可更改的目标。");
    cleanup();
    const gone = await refusedSave(null);
    expect((await gone.note()).textContent).toBe("此插件已不再安装。");
  });
});
