// #1601 §3.1 [automapal-orcie-frontend] (docs/design/plugin-agent-ports.md §3.1): Settings → Plugins → Installed lets the owner change where a
// granted `messages` entry posts, through PUT /api/plugins/:id/messages/:entry/target. The row names the room or thread; a deleted room
// reads as no target; DMs and rooms shared from a peer Orcie are not offered; two-step blocks it; refusals say why. en + zh-CN.
// Fails on main: `plugins-target*`, `PluginRow.targets`, `Api.setPluginTarget` and the `plugins.target.*` strings don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api, pluginRowOf } from "../../src/api";
import type { ConversationView } from "../../src/contract";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const room = (id: string, title: string, over: Partial<ConversationView> = {}) =>
  ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...over }) as ConversationView;
const CONVS = [
  room("c_1", "Support"), room("c_2", "Sales"), room("c_3", "Old", { archived: true }),
  room("c_4", "Shared in", { mirror: {} as never }), room("c_5", "Ada", { kind: "owner-dm" }), room("c_6", "Bo's chat", { kind: "member-dm" }),
];
const plugin = (targets: unknown[] = [{ entry: "tickets", conversationId: "c_1", asMember: false }]) => ({
  id: "desk", name: "Desk", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: { messages: [{ id: "tickets", label: "New tickets", as: ["self"] }] }, net: [], secrets: [], people: [] }, slots: [], targets,
});
type Call = { method: string; url: string; body?: unknown };

async function setup(opts: { targets?: unknown[]; twoFactor?: boolean; put?: (body: unknown) => Response } = {}) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, url: u, body });
    if (u === "/api/plugins" && method === "GET") return json({ docker: true, plugins: [plugin(opts.targets)] });
    if (u === "/api/conversations") return json({ conversations: CONVS });
    if (u.startsWith("/api/conversations/c_1/messages")) return json({ messages: [{ conversationId: "c_1", seq: 7, text: "Printer   on fire" }] });
    if (u.startsWith("/api/conversations/c_2/messages")) return json({ messages: [] });
    if (u === "/api/plugins/desk/messages/tickets/target" && method === "PUT") {
      return opts.put ? opts.put(body) : json({ ...plugin([{ entry: "tickets", ...(body as { target: object }).target, asMember: false }]) });
    }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} twoFactor={opts.twoFactor} />);
  fireEvent.click(await screen.findByTestId("plugins-settings"));
  await waitFor(() => expect(calls.some((c) => c.url === "/api/conversations")).toBe(true));
  const group = () => screen.getByTestId("plugins-target");
  const state = () => within(group()).getByTestId("plugins-target-state");
  return { calls, group, state };
}
const puts = (calls: Call[]) => calls.filter((c) => c.method === "PUT");

afterEach(() => { act(() => setLocale("en")); });

describe("#1601 PluginRow.targets", () => {
  it("keeps well-formed targets only", () => {
    const r = pluginRowOf({ ...plugin([
      { entry: "tickets", conversationId: "c_1", parentSeq: 7, asMember: true }, { entry: "x", conversationId: "c_2", asMember: false },
      { entry: "bad", conversationId: 4 }, { entry: "bad2", conversationId: "c_1", parentSeq: 0 },
    ]) });
    expect(r?.targets).toEqual([
      { entry: "tickets", conversationId: "c_1", parentSeq: 7, asMember: true }, { entry: "x", conversationId: "c_2", asMember: false },
    ]);
  });
});

describe.each(["en", "zh-CN"] as const)("#1601 §3.1 changing a messages target (%s)", (locale) => {
  it("names the room, or the thread, it posts to", async () => {
    act(() => setLocale(locale));
    const { state, group } = await setup({ targets: [{ entry: "tickets", conversationId: "c_1", parentSeq: 7, asMember: false }] });
    await waitFor(() => expect(state().textContent).toBe(t("plugins.target.thread", { room: "Support", seq: 7 })));
    expect(state().getAttribute("data-has")).toBe("true");
    expect(group().getAttribute("data-entry")).toBe("tickets");
  });

  it("says there is no target when there is none, or its room was deleted", async () => {
    act(() => setLocale(locale));
    const { state } = await setup({ targets: [{ entry: "tickets", conversationId: "c_gone", asMember: false }] });
    await waitFor(() => expect(state().textContent).toBe(t("plugins.target.none")));
    expect(state().getAttribute("data-has")).toBe("false");
  });

  it("offers only rooms it can post into and saves the room and thread chosen", async () => {
    act(() => setLocale(locale));
    const { calls, state, group } = await setup();
    await waitFor(() => expect(state().textContent).toBe(t("plugins.target.room", { room: "Support" })));
    fireEvent.click(within(group()).getByTestId("plugins-target-change"));
    const sel = within(group()).getByTestId("plugins-messages-target") as HTMLSelectElement;
    expect(document.activeElement).toBe(sel);
    expect([...sel.options].map((o) => o.value)).toEqual(["", "c_1", "c_2"]);
    expect(sel.value).toBe("c_1");
    const thread = within(group()).getByTestId("plugins-messages-thread") as HTMLSelectElement;
    await waitFor(() => expect([...thread.options].map((o) => o.value)).toEqual(["", "7"]));
    fireEvent.change(thread, { target: { value: "7" } });
    fireEvent.click(within(group()).getByTestId("plugins-target-save"));
    await waitFor(() => expect(state().textContent).toBe(t("plugins.target.thread", { room: "Support", seq: 7 })));
    expect(puts(calls)).toEqual([{ method: "PUT", url: "/api/plugins/desk/messages/tickets/target", body: { target: { conversationId: "c_1", parentSeq: 7 }, asMember: false } }]);
    expect(screen.getByTestId("plugins-note").textContent).toBe(t("plugins.target.saved", { label: "New tickets" }));
    expect(document.activeElement).toBe(within(group()).getByTestId("plugins-target-change"));
  });

  it("sets a target for an entry that has none, and Save waits for a room", async () => {
    act(() => setLocale(locale));
    const { calls, state, group } = await setup({ targets: [] });
    fireEvent.click(within(group()).getByTestId("plugins-target-change"));
    const save = within(group()).getByTestId("plugins-target-save");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(save);
    expect(puts(calls)).toEqual([]);
    fireEvent.change(within(group()).getByTestId("plugins-messages-target"), { target: { value: "c_2" } });
    fireEvent.click(within(group()).getByTestId("plugins-target-save"));
    await waitFor(() => expect(state().textContent).toBe(t("plugins.target.room", { room: "Sales" })));
    expect(puts(calls)[0]?.body).toEqual({ target: { conversationId: "c_2" } });
  });

  it("Cancel and Escape close it without saving", async () => {
    act(() => setLocale(locale));
    const { calls, group } = await setup();
    fireEvent.click(within(group()).getByTestId("plugins-target-change"));
    fireEvent.click(within(group()).getByTestId("plugins-target-cancel"));
    expect(within(group()).queryByTestId("plugins-messages-target")).toBeNull();
    fireEvent.click(within(group()).getByTestId("plugins-target-change"));
    fireEvent.keyDown(within(group()).getByTestId("plugins-messages-target"), { key: "Escape" });
    expect(within(group()).queryByTestId("plugins-messages-target")).toBeNull();
    expect(document.activeElement).toBe(within(group()).getByTestId("plugins-target-change"));
    expect(puts(calls)).toEqual([]);
  });

  it("needs two-step sign-in", async () => {
    act(() => setLocale(locale));
    const { calls, group } = await setup({ twoFactor: false });
    const change = within(group()).getByTestId("plugins-target-change");
    expect(change.getAttribute("aria-disabled")).toBe("true");
    expect(change.getAttribute("aria-describedby")).toContain(screen.getByTestId("plugins-needs2fa").id);
    fireEvent.click(change);
    expect(within(group()).queryByTestId("plugins-messages-target")).toBeNull();
    expect(puts(calls)).toEqual([]);
  });

  it.each([
    ["bad_target", 400, "plugins.target.badTarget"], ["grant_not_requested", 400, "plugins.target.notGranted"],
    ["not_found", 404, "plugins.target.gone"], ["boom", 500, "plugins.target.failed"],
  ] as const)("says why a %s refusal failed", async (code, status, key) => {
    act(() => setLocale(locale));
    const { group } = await setup({ put: () => json({ code, error: code }, status) });
    fireEvent.click(within(group()).getByTestId("plugins-target-change"));
    fireEvent.click(within(group()).getByTestId("plugins-target-save"));
    const note = await screen.findByTestId("plugins-note");
    await waitFor(() => expect(note.textContent).toBe(t(key, { label: "New tickets" })));
    expect(note.getAttribute("role")).toBe("alert");
    expect(within(group()).getByTestId("plugins-messages-target")).toBeTruthy();
  });

  it("goes read-only when the server asks for two-step sign-in", async () => {
    act(() => setLocale(locale));
    const { group } = await setup({ put: () => json({ code: "needs_2fa", error: "Two-step sign-in is needed" }, 403) });
    fireEvent.click(within(group()).getByTestId("plugins-target-change"));
    fireEvent.click(within(group()).getByTestId("plugins-target-save"));
    await screen.findByTestId("plugins-needs2fa");
    expect(within(group()).getByTestId("plugins-target-save").getAttribute("aria-disabled")).toBe("true");
  });
});
