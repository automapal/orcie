// #1794 slice 5a [automapal-orcie-fe-2] (docs/design/d1794-channel-files.md §2, §4.2, §6.1, §9): a channel entry's `files` on the
// approval card (the files.in and files.out lines and the not-scanned note) and on the binding (Files from the group with its size cap
// and type list, Files to the group behind its warning; owner-only with two-step on the server). en + zh-CN in §9's words.
// Fails on base: channelFiles.ts, the Files panel, `files` on a manifest entry and a binding, and the plugins-channel-files* testids
// don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { ApiError, pluginPendingOf, pluginRowOf, type Api, type PluginPending, type PluginRow } from "../../src/api";
import type { ConversationView } from "../../src/contract";
import { PluginChannels } from "../../src/PluginChannels";
import { PluginApproveForm } from "../../src/PluginApproveForm";
import { channelBindingOf, type ChannelBinding, type PluginChannelsView } from "../../src/channelBindings";
import { bindingFilesOf, capMax, capOf, capText, entryFilesOf } from "../../src/channelFiles";

const MB = 1024 * 1024;
const B1 = "1".repeat(32);
const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const FILES = { in: true, out: true, maxBytes: 20 * MB };
const binding = (over: Partial<ChannelBinding> = {}): ChannelBinding => ({
  bindingId: B1, channelId: "team", groupLabel: "G1 sales", conversationId: "c_1", agentId: "ag_1", mode: "agent", grant: "discuss", senders: "all",
  state: "on", deliveredToday: 0, refusedToday: 0, rules: [], createdAt: "2026-12-01T00:00:00.000Z", ...over,
});
const view = (b: ChannelBinding = binding()): PluginChannelsView => ({ tenants: ["T1"], bindings: [b], audit: [], refusesGuests: [] });
const row = (files: unknown = FILES): PluginRow => pluginRowOf({
  id: "bridge", name: "Chat bridge", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0, slots: [],
  grants: { ports: { channels: [{ id: "team", label: "Team chat", ...(files ? { files } : {}) }] }, net: [], secrets: [], people: [] },
})!;
const CONVS = [{ id: "c_1", kind: "room", title: "Support", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["ag_1"], lastPreview: "" }] as unknown as ConversationView[];

function setup(opts: { b?: ChannelBinding; files?: unknown; edit?: (...a: unknown[]) => Promise<ChannelBinding> } = {}) {
  const edit = vi.fn(opts.edit ?? (async (_id: unknown, _b: unknown, patch: unknown) => {
    const p = (patch as { files?: { in?: boolean; out?: boolean; maxBytes?: number; letIn?: string[] } }).files ?? {};
    const was = opts.b?.files ?? { in: true, out: false, maxBytes: 10 * MB, letIn: [] };
    return binding({ files: { in: p.in ?? was.in, out: p.out ?? was.out, maxBytes: p.maxBytes ?? was.maxBytes, letIn: p.letIn ?? was.letIn } });
  }));
  const api = {
    pluginChannels: vi.fn(async () => view(opts.b)), agents: vi.fn(async () => []), editChannelBinding: edit,
    heldFiles: vi.fn(async () => []), // #1794 slice 5b [automapal-orcie-fe-3]: the held files list in the slot
  };
  const onNote = vi.fn(), fail2fa = vi.fn();
  render(<PluginChannels api={api as unknown as Api} row={row(opts.files)} rowId="p1" blocked={undefined} noteFor={() => undefined}
    onNote={onNote} signedOut={() => false} fail2fa={fail2fa} markBusy={() => true} isBusy={() => false} conversations={CONVS} now={() => NOW} />);
  return { edit, onNote, fail2fa, api };
}
const openFiles = async () => { fireEvent.click(await screen.findByTestId("plugins-channel-files-open")); return screen.getByTestId("plugins-channel-files-form"); };
const box = (id: string) => screen.getByTestId(id) as HTMLInputElement;
const typeRow = (t: string) => screen.getAllByTestId("plugins-channel-files-type").find((el) => el.getAttribute("data-type") === t)!;

afterEach(() => { act(() => setLocale("en")); });

describe("#1794 files rules", () => {
  it("reads a manifest entry's files, clamping maxBytes to 1 KB … 25 MB", () => {
    expect(entryFilesOf({ in: true, out: false, maxBytes: 5 * MB })).toEqual({ in: true, out: false, maxBytes: 5 * MB });
    expect(entryFilesOf({ in: true, out: true, maxBytes: 99 * MB })?.maxBytes).toBe(25 * MB);
    expect(entryFilesOf({ in: true, out: true, maxBytes: 10 })?.maxBytes).toBe(1024);
    expect(entryFilesOf({ in: "yes", out: true, maxBytes: MB })).toBeUndefined();
    expect(entryFilesOf({ in: true, out: true, maxBytes: 1.5 })).toBeUndefined();
    expect(entryFilesOf({ in: false, out: false, maxBytes: MB })).toBeUndefined();
    expect(entryFilesOf(undefined)).toBeUndefined();
  });
  it("reads a binding's files: only held types can be let in", () => {
    expect(bindingFilesOf({ in: false, out: true, maxBytes: 2 * MB, letIn: ["application/zip", "application/octet-stream", "text/html", "application/zip"] }))
      .toEqual({ in: false, out: true, maxBytes: 2 * MB, letIn: ["application/zip"] });
    expect(bindingFilesOf({ in: true, out: false })).toBeUndefined();
    expect(channelBindingOf({ ...binding(), files: { in: true, out: false, maxBytes: MB, letIn: [] } })?.files).toEqual({ in: true, out: false, maxBytes: MB, letIn: [] });
    expect(channelBindingOf({ ...binding(), files: "x" })?.files).toBeUndefined();
  });
  it("caps at the smaller of the entry's maxBytes and 25 MB, and reads the cap in MB", () => {
    expect(capMax({ in: true, out: false, maxBytes: 4 * MB })).toBe(4 * MB);
    expect(capOf("2.5", 4 * MB)).toBe(2.5 * MB);
    expect(capOf(" 4 ", 4 * MB)).toBe(4 * MB);
    expect(capOf("4.1", 4 * MB)).toBeUndefined();
    expect(capOf("0", 4 * MB)).toBeUndefined();
    expect(capOf("0.0001", 4 * MB)).toBeUndefined();
    expect(capOf("1e3", 4 * MB)).toBeUndefined();
    expect(capOf("", 4 * MB)).toBeUndefined();
    expect(capText(10 * MB)).toBe("10");
    expect(capText(2.5 * MB)).toBe("2.5");
  });
  it("keeps a valid files on a manifest entry and drops a bad one", () => {
    const p = (files: unknown) => pluginPendingOf({ pendingId: "p_1", badge: "verified", manifest: {
      id: "bridge", name: "Bridge", version: "1.0.0", author: "Ex", orcieApi: "^1", entry: "dist/index.js", runtime: "node20", net: [], people: [],
      ports: { channels: [{ id: "team", label: "Team chat", files }] } } })!;
    expect(p({ in: true, out: true, maxBytes: 30 * MB }).manifest.ports.channels?.[0]?.files).toEqual({ in: true, out: true, maxBytes: 25 * MB });
    expect(p({ in: 1 }).manifest.ports.channels?.[0]).toEqual({ id: "team", label: "Team chat" });
  });
});

describe("#1794 approval card", () => {
  const pending = (files: unknown): PluginPending => pluginPendingOf({ pendingId: "p_1", badge: "verified", manifest: {
    id: "bridge", name: "Bridge", version: "1.0.0", author: "Ex", orcieApi: "^1", entry: "dist/index.js", runtime: "node20", net: [], people: [],
    ports: { channels: [{ id: "team", label: "Team chat", ...(files ? { files } : {}) }] } } })!;
  const form = (p: PluginPending) => render(<PluginApproveForm pending={p} busy={false} error={false} errorId="e" onApprove={vi.fn()} onCancel={vi.fn()}
    rooms={[]} agents={[]} loadThreads={vi.fn(async () => [])} />);
  it("says what files.in and files.out let the plugin do, and that only text is scanned", () => {
    form(pending({ in: true, out: true, maxBytes: MB }));
    expect(screen.getByTestId("plugins-channel-files-in").textContent).toBe("People in a connected group can send files. Orcie checks each one before it appears in the room.");
    expect(screen.getByTestId("plugins-channel-files-out").textContent).toBe("The agent can send files from the connected room back to the group. You turn this on per binding.");
    expect(screen.getByTestId("plugins-channel-files-noscan").textContent).toMatch(/not scanned for vault secrets/);
  });
  it("shows only the lines the entry has, and none without files", () => {
    const { unmount } = form(pending({ in: true, out: false, maxBytes: MB }));
    expect(screen.getByTestId("plugins-channel-files-in")).toBeTruthy();
    expect(screen.queryByTestId("plugins-channel-files-out")).toBeNull();
    expect(screen.queryByTestId("plugins-channel-files-noscan")).toBeNull();
    unmount();
    form(pending(undefined));
    expect(screen.queryByTestId("plugins-channel-files-in")).toBeNull();
  });
  it("reads in zh-CN", () => {
    act(() => setLocale("zh-CN"));
    form(pending({ in: true, out: true, maxBytes: MB }));
    expect(screen.getByTestId("plugins-channel-files-in").textContent).toBe("已连接群里的人可以发送文件。每个文件在出现在聊天室之前都会经过 Orcie 检查。");
    expect(screen.getByTestId("plugins-channel-files-out").textContent).toBe("智能体可以把已连接聊天室里的文件发回该群。你可以为每个连接单独开启。");
  });
});

describe("#1794 binding files", () => {
  it("has no Files button when the entry has no files", async () => {
    setup({ files: null });
    await screen.findByTestId("plugins-channel-binding");
    expect(screen.queryByTestId("plugins-channel-files-open")).toBeNull();
  });
  it("starts with Files from the group on, a 10 MB cap, the default type list, and Files to the group off", async () => {
    setup();
    const f = await openFiles();
    expect(box("plugins-channel-files-in-switch").checked).toBe(true);
    expect(box("plugins-channel-files-out-switch").checked).toBe(false);
    expect(box("plugins-channel-files-cap").value).toBe("10");
    expect(document.activeElement).toBe(box("plugins-channel-files-in-switch"));
    expect(typeRow("image/png").getAttribute("data-class")).toBe("in");
    expect(typeRow("application/zip").getAttribute("data-class")).toBe("held");
    expect(typeRow("application/octet-stream").getAttribute("data-class")).toBe("blocked");
    expect(within(typeRow("image/png")).queryByRole("radio")).toBeNull();
    expect(within(typeRow("application/octet-stream")).queryByRole("radio")).toBeNull();
    expect(within(f).getByTestId("plugins-channel-files-held-slot")).toBeTruthy();
  });
  it("hides the cap and type list while Files from the group is off", async () => {
    setup();
    await openFiles();
    fireEvent.click(box("plugins-channel-files-in-switch"));
    expect(screen.queryByTestId("plugins-channel-files-cap")).toBeNull();
    expect(screen.queryByTestId("plugins-channel-files-types")).toBeNull();
  });
  it("saves Files from the group turned off alone as files.in", async () => {
    const { edit } = setup();
    await openFiles();
    fireEvent.click(box("plugins-channel-files-in-switch"));
    fireEvent.click(screen.getByTestId("plugins-channel-files-save"));
    await waitFor(() => expect(edit).toHaveBeenCalledWith("bridge", B1, { files: { in: false } }));
  });
  it("saves Files from the group turned on alone as files.in", async () => {
    const { edit } = setup({ b: binding({ files: { in: false, out: false, maxBytes: 10 * MB, letIn: [] } }) });
    await openFiles();
    expect(box("plugins-channel-files-in-switch").checked).toBe(false);
    fireEvent.click(box("plugins-channel-files-in-switch"));
    fireEvent.click(screen.getByTestId("plugins-channel-files-save"));
    await waitFor(() => expect(edit).toHaveBeenCalledWith("bridge", B1, { files: { in: true } }));
  });
  it("refuses a cap over the entry's maxBytes and doesn't save", async () => {
    const { edit } = setup({ files: { in: true, out: true, maxBytes: 4 * MB } });
    await openFiles();
    expect(box("plugins-channel-files-cap").value).toBe("4");
    fireEvent.change(box("plugins-channel-files-cap"), { target: { value: "5" } });
    expect(box("plugins-channel-files-cap").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByTestId("plugins-channel-files-cap-hint").textContent).toMatch(/4 MB/);
    fireEvent.click(screen.getByTestId("plugins-channel-files-save"));
    expect(edit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(box("plugins-channel-files-cap"));
  });
  it("saves only what changed: the cap and a held type let in, and notes Saved", async () => {
    const { edit, onNote } = setup();
    await openFiles();
    fireEvent.change(box("plugins-channel-files-cap"), { target: { value: "2.5" } });
    fireEvent.click(within(typeRow("application/zip")).getByTestId("plugins-channel-files-letin"));
    expect(screen.getByTestId("plugins-channel-files-types-noscan")).toBeTruthy();
    fireEvent.click(screen.getByTestId("plugins-channel-files-save"));
    await waitFor(() => expect(edit).toHaveBeenCalledWith("bridge", B1, { files: { maxBytes: 2.5 * MB, letIn: ["application/zip"] } }));
    await waitFor(() => expect(onNote).toHaveBeenCalledWith(expect.objectContaining({ text: "Saved G1 sales.", alert: false })));
    await waitFor(() => expect(screen.queryByTestId("plugins-channel-files-form")).toBeNull());
  });
  it("asks before Files to the group goes on: the warning and the not-scanned note, then Cancel keeps it off", async () => {
    setup();
    await openFiles();
    fireEvent.click(box("plugins-channel-files-out-switch"));
    const warn = screen.getByTestId("plugins-channel-files-out-warn");
    expect(warn.textContent).toMatch(/Files the agent attaches in this room are sent to everyone in the group\./);
    expect(warn.textContent).toMatch(/not scanned for vault secrets/);
    expect(document.activeElement).toBe(screen.getByTestId("plugins-channel-files-out-yes"));
    fireEvent.click(screen.getByTestId("plugins-channel-files-out-no"));
    expect(screen.queryByTestId("plugins-channel-files-out-warn")).toBeNull();
    expect(box("plugins-channel-files-out-switch").checked).toBe(false);
    expect(document.activeElement).toBe(box("plugins-channel-files-out-switch"));
  });
  it("turns Files to the group on after Yes and saves files.out", async () => {
    const { edit } = setup();
    await openFiles();
    fireEvent.click(box("plugins-channel-files-out-switch"));
    fireEvent.click(screen.getByTestId("plugins-channel-files-out-yes"));
    expect(box("plugins-channel-files-out-switch").checked).toBe(true);
    fireEvent.click(screen.getByTestId("plugins-channel-files-save"));
    await waitFor(() => expect(edit).toHaveBeenCalledWith("bridge", B1, { files: { out: true } }));
  });
  it("turns Files to the group off without asking", async () => {
    const { edit } = setup({ b: binding({ files: { in: true, out: true, maxBytes: 10 * MB, letIn: [] } }) });
    await openFiles();
    fireEvent.click(box("plugins-channel-files-out-switch"));
    expect(screen.queryByTestId("plugins-channel-files-out-warn")).toBeNull();
    fireEvent.click(screen.getByTestId("plugins-channel-files-save"));
    await waitFor(() => expect(edit).toHaveBeenCalledWith("bridge", B1, { files: { out: false } }));
  });
  it("hands a two-step refusal to fail2fa and says owner-only refusals", async () => {
    const { fail2fa, onNote } = setup({ edit: async () => { throw new ApiError(403, "owner_only"); } });
    await openFiles();
    fireEvent.click(box("plugins-channel-files-out-switch"));
    fireEvent.click(screen.getByTestId("plugins-channel-files-out-yes"));
    fireEvent.click(screen.getByTestId("plugins-channel-files-save"));
    await waitFor(() => expect(fail2fa).toHaveBeenCalled());
    await waitFor(() => expect(onNote).toHaveBeenCalledWith(expect.objectContaining({ text: "Only the owner can send files to the group.", alert: true })));
  });
  it("only shows the switches the entry has", async () => {
    setup({ files: { in: false, out: true, maxBytes: MB } });
    await openFiles();
    expect(screen.queryByTestId("plugins-channel-files-in-switch")).toBeNull();
    expect(screen.getByTestId("plugins-channel-files-out-switch")).toBeTruthy();
  });
  it("reads in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    setup();
    const f = await openFiles();
    expect(f.textContent).toMatch(/接收群里的文件/);
    expect(f.textContent).toMatch(/向群发送文件/);
    fireEvent.click(box("plugins-channel-files-out-switch"));
    expect(screen.getByTestId("plugins-channel-files-out-warn").textContent).toMatch(/智能体在此聊天室中附加的文件会发送给群里的所有人。/);
  });
  it("shows this binding's held files list in the held slot [automapal-orcie-fe-3]", async () => {
    const { api } = setup();
    await openFiles();
    const slot = screen.getByTestId("plugins-channel-files-held-slot");
    expect(within(slot).getByTestId("held-files")).toBeTruthy();
    expect(api.heldFiles).toHaveBeenCalledWith(B1);
  });
});
