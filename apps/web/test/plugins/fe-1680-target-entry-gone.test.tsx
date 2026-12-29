// #1680 [automapal-orcie-frontend]: PUT /api/plugins/:id/messages/:entry/target answers 404 not_found both when the plugin was removed and
// when an update dropped only that `messages` entry. The page reads the installed list to tell them apart: a removed plugin says it is
// no longer installed; a dropped entry says so by name and its target group goes away; a list that still has the entry, or can't be
// read, says only that the change failed. en + zh-CN.
// Fails before #1680: every not_found said "This plugin is no longer installed", and `plugins.target.entryGone` didn't exist.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import type { ConversationView } from "../../src/contract";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const CONVS = [{ id: "c_1", kind: "room", title: "Support", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" }] as ConversationView[];
const ENTRIES = { tickets: { id: "tickets", label: "New tickets", as: ["self"] }, alerts: { id: "alerts", label: "Alerts", as: ["self"] } };
const plugin = (entries: (keyof typeof ENTRIES)[]) => ({
  id: "desk", name: "Desk", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: { messages: entries.map((e) => ENTRIES[e]) }, net: [], secrets: [], people: [] }, slots: [],
  targets: entries.map((e) => ({ entry: e, conversationId: "c_1", asMember: false })),
});

/** `after`: what GET /api/plugins answers once the PUT was refused: the plugin's entries, `null` for not installed, or a status. */
async function setup(after: (keyof typeof ENTRIES)[] | null | number) {
  let refused = false;
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/plugins" && method === "GET") {
      if (!refused) return json({ docker: true, plugins: [plugin(["tickets", "alerts"])] });
      if (typeof after === "number") return json({ error: "x" }, after);
      return json({ docker: true, plugins: after === null ? [] : [plugin(after)] });
    }
    if (u === "/api/conversations") return json({ conversations: CONVS });
    if (u.startsWith("/api/conversations/")) return json({ messages: [] });
    if (u === "/api/plugins/desk/messages/tickets/target" && method === "PUT") { refused = true; return json({ code: "not_found", error: "not_found" }, 404); }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
  fireEvent.click(await screen.findByTestId("plugins-settings"));
  const group = (entry: string) => screen.queryAllByTestId("plugins-target").find((g) => g.getAttribute("data-entry") === entry);
  await waitFor(() => expect(group("tickets")).toBeTruthy());
  fireEvent.click(within(group("tickets")!).getByTestId("plugins-target-change"));
  fireEvent.click(within(group("tickets")!).getByTestId("plugins-target-save"));
  return { group };
}

afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#1680 a not_found target change (%s)", (locale) => {
  it("says the entry is gone, by name, when an update dropped only it, and drops its group", async () => {
    act(() => setLocale(locale));
    const { group } = await setup(["alerts"]);
    await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).toBe(t("plugins.target.entryGone", { label: "New tickets" })));
    expect(screen.getByTestId("plugins-note").textContent).not.toBe(t("plugins.target.gone"));
    expect(screen.getByTestId("plugins-note").getAttribute("role")).toBe("alert");
    expect(group("tickets")).toBeUndefined();
    expect(group("alerts")).toBeTruthy();
  });

  it("says the plugin is no longer installed when it was removed", async () => {
    act(() => setLocale(locale));
    await setup(null);
    await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).toBe(t("plugins.target.gone")));
    expect(screen.getByTestId("plugins-note").getAttribute("role")).toBe("alert");
  });

  it.each([["still lists the entry", ["tickets", "alerts"] as (keyof typeof ENTRIES)[]], ["can't be read", 500]] as const)(
    "says only that it failed when the list %s", async (_, after) => {
      act(() => setLocale(locale));
      const { group } = await setup(after);
      await waitFor(() => expect(screen.getByTestId("plugins-note").textContent).toBe(t("plugins.target.failed", { label: "New tickets" })));
      expect(group("tickets")).toBeTruthy();
    });
});
