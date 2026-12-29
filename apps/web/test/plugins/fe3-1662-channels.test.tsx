// #1662 slice 5 [automapal-orcie-fe-3] (docs/design/d1662-chat-channels.md §3, §9, §11): Settings → Plugins → plugin → Channels. The
// pure rules (pairing code, tenant and group ids, the group label, guest ids, the state word, Pair again) and the page: each granted
// entry's bindings with their state, "Add a binding" (focus on the room, the first problem, the pairing code, secrets cleared, Done
// puts focus back), and Revoke asking in place. en + zh-CN.
// Fails on main: channelBindings.ts, PluginChannels.tsx, pluginRowOf's `ports.channels`, the plugins-channel* testids and the
// plugins.channels.* strings don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { pluginRowOf, type Api, type PluginRow } from "../../src/api";
import type { AgentView, ConversationView } from "../../src/contract";
import { PluginChannels } from "../../src/PluginChannels";
import {
  bindingStateWord, canPairAgain, cutText, groupLabelOk, guestIdOf, isPairCode, parseTenants, pluginChannelsOf, vendorIdOk,
  type ChannelBinding, type PluginChannelsView,
} from "../../src/channelBindings";

const B1 = "1".repeat(32);
const B2 = "2".repeat(32);
const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const binding = (over: Partial<ChannelBinding> = {}): ChannelBinding => ({
  bindingId: B1, channelId: "team", groupLabel: "G1 sales", conversationId: "c_1", agentId: "ag_1", grant: "discuss", senders: "all",
  state: "on", deliveredToday: 3, refusedToday: 1, rules: [], createdAt: "2026-12-01T00:00:00.000Z", ...over,
});
const view = (over: Partial<PluginChannelsView> = {}): PluginChannelsView =>
  ({ tenants: ["T1"], bindings: [binding()], audit: [], refusesGuests: [], ...over });
const row = (state = "running"): PluginRow => pluginRowOf({
  id: "bridge", name: "Chat bridge", version: "1.0.0", author: "Ex", badge: "verified", state, signInOnly: 0, slots: [],
  grants: { ports: { channels: [{ id: "team", label: "Team chat", secrets: [{ name: "BOT", label: "Bot token", hosts: ["chat.example"] }] }] },
    net: ["chat.example"], secrets: [], people: [] },
})!;
const room = (id: string, title: string, memberIds: string[]) =>
  ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds, lastPreview: "" }) as unknown as ConversationView;
const CONVS = [room("c_1", "Support", ["ag_1", "p-owner"]), room("c_2", "Sales", ["p-owner"])];
const AGENTS = [{ id: "ag_1", name: "Helper" }] as unknown as AgentView[];

function setup(opts: { view?: PluginChannelsView; state?: string; api?: Record<string, unknown> } = {}) {
  const api = {
    pluginChannels: vi.fn(async () => opts.view ?? view()),
    agents: vi.fn(async () => AGENTS),
    addChannelBinding: vi.fn(async () => ({ binding: binding({ bindingId: B2, groupLabel: "G2", state: "pairing" }), code: "orcie-ABCDEFGH",
      expiresAt: "2026-12-13T12:10:00.000Z" })),
    revokeChannelBinding: vi.fn(async () => {}),
    ...opts.api,
  };
  const onNote = vi.fn();
  render(<PluginChannels api={api as unknown as Api} row={row(opts.state)} rowId="p1" blocked={undefined} noteFor={() => undefined}
    onNote={onNote} signedOut={() => false} fail2fa={vi.fn()} markBusy={() => true} isBusy={() => false} conversations={CONVS} now={() => NOW} />);
  return { api, onNote };
}

afterEach(() => { act(() => setLocale("en")); });

describe("#1662 channel rules", () => {
  it("knows a pairing code", () => {
    expect(isPairCode("orcie-ABCDEFGH")).toBe(true);
    expect(isPairCode("orcie-abc")).toBe(false);
    expect(isPairCode("ABCDEFGH")).toBe(false);
  });
  it("checks tenant ids and group labels", () => {
    expect(vendorIdOk("T01ABC")).toBe(true);
    expect(vendorIdOk("has space")).toBe(false);
    expect(vendorIdOk("")).toBe(false);
    expect(vendorIdOk("x".repeat(256))).toBe(false);
    expect(groupLabelOk("  G1  ")).toBe(true);
    expect(groupLabelOk("   ")).toBe(false);
    expect(groupLabelOk("字".repeat(40))).toBe(true);
    expect(groupLabelOk("字".repeat(41))).toBe(false);
  });
  it("parses the tenant list: trims, drops empties and repeats, and keeps the bad lines apart", () => {
    expect(parseTenants(" T1 \n\nT1\r\nT2\nbad one\n")).toEqual({ tenants: ["T1", "T2"], bad: ["bad one"] });
  });
  it("reads a guest id, and nothing else", () => {
    expect(guestIdOf(`guest:${B1}:${B2}`)).toEqual({ bindingId: B1, sender: B2 });
    expect(guestIdOf("p-ann")).toBeUndefined();
    expect(guestIdOf(`guest:${B1}:short`)).toBeUndefined();
  });
  it("gives the state word: revoked and broken first, then a disabled plugin, then an expired code", () => {
    expect(bindingStateWord(binding({ state: "revoked" }), false, NOW)).toBe("revoked");
    expect(bindingStateWord(binding({ state: "broken", broken: "no_room" }), true, NOW)).toBe("no_room");
    expect(bindingStateWord(binding(), false, NOW)).toBe("disabled");
    expect(bindingStateWord(binding({ state: "pairing", pairExpiresAt: "2026-12-13T11:00:00.000Z" }), true, NOW)).toBe("expired");
    expect(bindingStateWord(binding({ state: "pairing", pairExpiresAt: "2026-12-13T13:00:00.000Z" }), true, NOW)).toBe("pairing");
    expect(bindingStateWord(binding(), true, NOW)).toBe("on");
  });
  it("offers Pair again only for a pairing row whose code expired", () => {
    expect(canPairAgain(binding({ state: "pairing", pairExpiresAt: "2026-12-13T11:00:00.000Z" }), NOW)).toBe(true);
    expect(canPairAgain(binding({ state: "pairing", pairExpiresAt: "2026-12-13T13:00:00.000Z" }), NOW)).toBe(false);
    expect(canPairAgain(binding(), NOW)).toBe(false);
  });
  it("cuts text by code point and strips control and direction marks", () => {
    expect(cutText("a\u202eb\n  c", 10)).toBe("ab c");
    expect(cutText("😀".repeat(5), 3)).toBe("😀😀…");
  });
  it("drops a binding it can't read", () => {
    const v = pluginChannelsOf({ tenants: ["T1", 4], bindings: [binding(), { ...binding(), bindingId: "nope" }], audit: [{ at: "x", kind: "other", detail: "" }] });
    expect(v?.tenants).toEqual(["T1"]);
    expect(v?.bindings).toHaveLength(1);
    expect(v?.audit).toEqual([]);
  });
});

describe("#1662 the Channels page", () => {
  it("lists each binding with its room, agent, state and today's counts", async () => {
    setup();
    const tr = await screen.findByTestId("plugins-channel-binding");
    expect(tr).toHaveTextContent("G1 sales");
    expect(tr).toHaveTextContent("Support");
    await waitFor(() => expect(tr).toHaveTextContent("Helper"));
    expect(within(tr).getByTestId("plugins-channel-state")).toHaveAttribute("data-state", "on");
    expect(within(tr).getByTestId("plugins-channel-state")).toHaveTextContent("Connected");
    expect(within(tr).getByTestId("plugins-channel-today")).toHaveTextContent("3 delivered, 1 refused");
  });
  it("a disabled plugin's binding says so", async () => {
    setup({ state: "off" });
    expect(await screen.findByTestId("plugins-channel-state")).toHaveAttribute("data-state", "disabled");
  });
  it("says none when every binding is revoked", async () => {
    setup({ view: view({ bindings: [binding({ state: "revoked" })] }) });
    expect(await screen.findByTestId("plugins-channel-none")).toHaveTextContent("No group is connected yet.");
  });
  it("a failed load is an alert", async () => {
    setup({ api: { pluginChannels: vi.fn(async () => { throw new Error("no"); }) } });
    expect(await screen.findByTestId("plugins-channels-error")).toHaveAttribute("role", "alert");
  });
  it("Add a binding focuses the room, says the first problem, then shows the code once; Done puts focus back", async () => {
    const { api } = setup();
    fireEvent.click(await screen.findByTestId("plugins-channel-add"));
    const roomSel = screen.getByTestId("plugins-channel-room");
    expect(roomSel).toHaveFocus();
    // Both plain rooms are offered, after the placeholder.
    expect(within(roomSel).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose a room", "Support", "Sales"]);
    fireEvent.click(screen.getByTestId("plugins-channel-add-submit"));
    expect(screen.getByTestId("plugins-channel-add-problem")).toHaveTextContent("Choose a room.");
    expect(roomSel).toHaveAttribute("aria-invalid", "true");
    expect(api.addChannelBinding).not.toHaveBeenCalled();
    // Sales has no agent in it, so its agent list is empty.
    fireEvent.change(roomSel, { target: { value: "c_2" } });
    expect(within(screen.getByTestId("plugins-channel-agent")).getAllByRole("option")).toHaveLength(1);
    fireEvent.change(roomSel, { target: { value: "c_1" } });
    await waitFor(() => expect(within(screen.getByTestId("plugins-channel-agent")).getAllByRole("option")).toHaveLength(2));
    fireEvent.change(screen.getByTestId("plugins-channel-agent"), { target: { value: "ag_1" } });
    fireEvent.change(screen.getByTestId("plugins-channel-label"), { target: { value: "  G2 " } });
    const secret = screen.getByTestId("plugins-channel-secret") as HTMLInputElement;
    expect(secret).toHaveAttribute("type", "password");
    fireEvent.change(secret, { target: { value: "s3cret" } });
    fireEvent.click(screen.getByTestId("plugins-channel-add-submit"));
    expect(secret.value).toBe("");
    expect(await screen.findByTestId("plugins-channel-code")).toHaveTextContent("orcie-ABCDEFGH");
    expect(api.addChannelBinding).toHaveBeenCalledTimes(1);
    expect(api.addChannelBinding).toHaveBeenCalledWith("bridge", {
      channelId: "team", conversationId: "c_1", agentId: "ag_1", grant: "discuss", senders: "all", groupLabel: "G2", secrets: { BOT: "s3cret" },
    });
    expect(screen.getByTestId("plugins-channel-code-box")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("plugins-channel-code-box")).toHaveTextContent("Send this code to the bot in the group. It works once.");
    expect(screen.getAllByTestId("plugins-channel-binding")).toHaveLength(2);
    const done = screen.getByTestId("plugins-channel-made-done");
    expect(done).toHaveFocus();
    fireEvent.click(done);
    expect(screen.queryByTestId("plugins-channel-made")).toBeNull();
    expect(screen.getByTestId("plugins-channel-add")).toHaveFocus();
  });
  it("Revoke asks in place; No puts focus back; Yes revokes once and drops the row", async () => {
    const { api, onNote } = setup();
    const revoke = await screen.findByTestId("plugins-channel-revoke");
    fireEvent.click(revoke);
    const ask = screen.getByTestId("plugins-channel-revoke-confirm");
    await waitFor(() => expect(screen.getByTestId("plugins-channel-revoke-no")).toHaveFocus());
    expect(ask).toHaveTextContent("Disconnect G1 sales from Support");
    // QA-1 #7684: the confirm sits in a full-width row under its binding, not in the nowrap actions cell.
    const panel = ask.closest('[data-testid="plugins-channel-panel"]')!;
    expect(panel).toHaveAttribute("data-binding", B1);
    expect(panel.querySelector("td")).toHaveAttribute("colspan", "9");
    expect(within(screen.getByTestId("plugins-channel-binding")).queryByTestId("plugins-channel-revoke-confirm")).toBeNull();
    fireEvent.click(screen.getByTestId("plugins-channel-revoke-no"));
    expect(screen.queryByTestId("plugins-channel-revoke-confirm")).toBeNull();
    expect(screen.getByTestId("plugins-channel-revoke")).toHaveFocus();
    fireEvent.click(screen.getByTestId("plugins-channel-revoke"));
    fireEvent.keyDown(screen.getByTestId("plugins-channel-revoke-confirm"), { key: "Escape" });
    expect(screen.queryByTestId("plugins-channel-revoke-confirm")).toBeNull();
    fireEvent.click(screen.getByTestId("plugins-channel-revoke"));
    const yes = screen.getByTestId("plugins-channel-revoke-yes");
    expect(yes).toHaveTextContent("Revoke G1 sales");
    fireEvent.click(yes);
    await waitFor(() => expect(screen.getByTestId("plugins-channel-none")).toBeInTheDocument());
    expect(api.revokeChannelBinding).toHaveBeenCalledTimes(1);
    expect(api.revokeChannelBinding).toHaveBeenCalledWith("bridge", B1);
    expect(onNote).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Revoked G1 sales.", alert: false }));
  });
  it("speaks Chinese", async () => {
    act(() => setLocale("zh-CN"));
    setup();
    expect(await screen.findByTestId("plugins-channel-state")).toHaveTextContent("已连接");
    expect(screen.getByTestId("plugins-channel-add")).toHaveTextContent("添加连接");
  });
});
