// #617 [automapal-orcie-fe-3] (d1794 web UI pass): what the screenshots showed was cramped, and the fix for each.
// 1. The held files table was wider than the 560 px binding form: Let in and Delete went off the edge and the cap hint was clipped
//    on a phone. Now the slot never stretches the form (min-width 0), and in a narrow box the rows stack as cards with a visible
//    label per cell; the table keeps its roles in markup, since a display change can drop them.
// 2. In a thread, a file's marks (from a chat guest, not sent, Let in / Delete) sat beside the card, so on a phone they were squeezed
//    and the held file's buttons looked as if they belonged to the next card. Now they are one block under their own card.
// en + zh-CN. Fails on main: the held-file-label / attachment-marks testids, the roles and the CSS rules don't exist there.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { HeldFilesList } from "../../src/HeldFilesList";
import { MessageItem } from "../../src/MessageItem";
import { ChannelFilesForm } from "../../src/ChannelFilesForm";
import type { Api, PluginRow } from "../../src/api";
import { pluginRowOf } from "../../src/api";
import type { ChannelBinding } from "../../src/channelBindings";
import type { ChannelHeldFile, MessageView } from "../../src/contract";

const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
const MB = 1024 * 1024;
const B = "c".repeat(32);
const S = "b".repeat(32);
const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const held = (over: Partial<ChannelHeldFile> = {}): ChannelHeldFile => ({
  id: "f_" + "1".repeat(22), bindingId: B, conversationId: "c_1", seq: 7, name: "quarterly-report-final-version-2026-really-final.zip",
  contentType: "application/zip", size: 3 * MB, senderLabel: "Wei", heldAt: "2026-12-13T09:00:00.000Z", expiresAt: "2026-12-20T09:00:00.000Z", ...over,
});
const heldApi = () => ({ heldFiles: vi.fn(async () => [held()]), letInHeldFile: vi.fn(async () => {}), deleteHeldFile: vi.fn(async () => {}) });

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

describe("#617 held files list fits a narrow form", () => {
  it("keeps table roles in markup and gives each stacked cell a visible label hidden from screen readers", async () => {
    render(<HeldFilesList api={heldApi()} bindingId={B} now={NOW} />);
    const row = await screen.findByTestId("held-file");
    const table = row.closest("table")!;
    expect(table).toHaveAttribute("role", "table");
    expect(table.querySelector("thead")).toHaveAttribute("role", "rowgroup");
    expect(row).toHaveAttribute("role", "row");
    expect(screen.getAllByRole("columnheader")).toHaveLength(6);
    expect(within(row).getByRole("rowheader")).toHaveTextContent("quarterly-report-final-version-2026-really-final.zip");
    expect(within(row).getAllByRole("cell")).toHaveLength(5);
    // getByRole also finds a td's implicit role, so check the attribute itself: a display change drops implicit roles (#617 review).
    const tds = Array.from(row.querySelectorAll("td"));
    expect(tds).toHaveLength(5);
    for (const td of tds) expect(td).toHaveAttribute("role", "cell");
    const labels = within(row).getAllByTestId("held-file-label");
    expect(labels.map((l) => l.textContent)).toEqual(["Size", "Type", "Sent by", "Waiting"]);
    for (const l of labels) expect(l).toHaveAttribute("aria-hidden", "true");
    // The cell's name for a screen reader stays its column header; the label adds nothing to read twice.
    expect(within(row).getByTestId("held-file-sender")).toHaveTextContent("Sent byWei");
    // The actions are still inside the row, after the cells.
    expect(within(row).getByTestId("held-file-let-in").closest("td")).toHaveClass("held-file-actions");
  });
  it("labels the stacked cells in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    render(<HeldFilesList api={heldApi()} bindingId={B} now={NOW} />);
    const row = await screen.findByTestId("held-file");
    expect(within(row).getAllByTestId("held-file-label").map((l) => l.textContent)).toEqual(["大小", "类型", "发送者", "已等待"]);
  });
  it("the held slot has a class that lets it shrink, and the CSS stacks the rows in a narrow box", async () => {
    const row = pluginRowOf({ id: "bridge", name: "Chat bridge", version: "1.0.0", author: "Ex", badge: "verified", state: "running",
      signInOnly: 0, slots: [], grants: { ports: { channels: [{ id: "team", label: "Team chat", files: { in: true, out: false, maxBytes: 20 * MB } }] },
        net: [], secrets: [], people: [] } }) as PluginRow;
    const b = { bindingId: B, channelId: "team", groupLabel: "G1", conversationId: "c_1", agentId: "ag_1", mode: "agent", grant: "discuss", senders: "all", state: "on",
      deliveredToday: 0, refusedToday: 0, rules: [], createdAt: "2026-12-01T00:00:00.000Z" } as ChannelBinding;
    const api = { ...heldApi(), editChannelBinding: vi.fn() } as unknown as Api;
    render(<ChannelFilesForm api={api} row={row} b={b} files={{ in: true, out: false, maxBytes: 20 * MB }} first={{ current: null }}
      close={() => {}} run={async () => {}} put={() => {}} onNote={() => {}} busy={false} />);
    expect(screen.getByTestId("plugins-channel-files-held-slot")).toHaveClass("plugins-channel-files-held");
    await waitFor(() => expect(screen.getByTestId("held-file")).toBeTruthy());
    expect(css).toMatch(/\.plugins-channel-files-held, \.held-files \{ min-width: 0; \}/);
    expect(css).toMatch(/\.held-files \{ container-type: inline-size; \}/);
    const narrow = css.slice(css.indexOf("@container (max-width: 639px)"));
    expect(narrow).toMatch(/\.held-files-table tr, \.held-files-table th, \.held-files-table td \{ display: block; \}/);
    expect(narrow).toMatch(/\.held-file-label \{ display: inline;/);
    expect(css).toMatch(/\.held-file-label \{ display: none; \}/);
    // The list sits in a .plugins-channel-table cell (nowrap, keep-all): its own cells undo that so a long name wraps.
    expect(css).toMatch(/\.held-files-table th, \.held-files-table td \{[^}]*white-space: normal;[^}]*word-break: normal;/);
    expect(css).toMatch(/\.held-files-table \.held-file-name \{ overflow-wrap: anywhere;/);
    expect(css).toMatch(/\.held-file-actions button \{ min-height: 44px; \}/);
  });
});

const F = "f_" + "A".repeat(22);
const file = (over: Record<string, unknown> = {}) => ({ id: F, url: `/api/files/${F}`, contentType: "application/zip", name: "archive.zip", size: 2048,
  origin: { senderRole: "guest", bindingId: B }, tainted: true, ...over });
const guestMsg = (att: Record<string, unknown>[]): MessageView => ({
  seq: 3, conversationId: "r1", senderId: `guest:${B}:${S}`, senderName: "Wei", senderRole: "guest", viaPlugin: "chat-bridge",
  viaPluginName: "Chat bridge", text: "see file", createdAt: "2026-12-13T10:00:00.000Z", attachments: att, tainted: true,
  channel: { bindingId: B, groupLabel: "G1 sales", entryLabel: "Team chat" },
} as unknown as MessageView);

describe("#617 a file's marks sit under its own card", () => {
  it("puts the origin mark and the held actions in one block after the card, inside that file's item", () => {
    render(<MessageItem message={guestMsg([file({ state: "held" }), file({ id: "f_" + "B".repeat(22), name: "b.pdf", state: "ready" })])}
      showHeader isOwner focused={false} onHeldFile={vi.fn(async () => {})} />);
    const [first, second] = screen.getAllByTestId("attachment");
    const marks = within(first!).getByTestId("attachment-marks");
    expect(marks).toHaveClass("post-file-marks");
    expect(marks.previousElementSibling).toHaveClass("file-card");
    expect(within(marks).getByTestId("attachment-origin")).toBeTruthy();
    expect(within(marks).getByTestId("attachment-let-in")).toBeTruthy();
    expect(within(marks).getByTestId("attachment-delete")).toBeTruthy();
    expect(within(second!).queryByTestId("attachment-let-in")).toBeNull();
    expect(css).toMatch(/\.post-files li\.post-file \{ flex-direction: column;/);
  });
  it("puts the not-sent note in the block under the agent's card, in zh-CN too", () => {
    act(() => setLocale("zh-CN"));
    const msg = { seq: 4, conversationId: "r1", senderId: "ag_1", senderName: "Helper", senderRole: "agent", text: "here", createdAt: "2026-12-13T10:01:00.000Z",
      attachments: [{ id: F, url: `/api/files/${F}`, contentType: "text/plain", name: "summary.txt", size: 512, state: "ready",
        notSent: { bindingId: B, code: "holds_secret", groupLabel: "G1 sales" } }] } as unknown as MessageView;
    render(<MessageItem message={msg} showHeader isOwner focused={false} />);
    const marks = screen.getByTestId("attachment-marks");
    expect(within(marks).getByTestId("attachment-not-sent")).toHaveTextContent(/未发送到 G1 sales/);
  });
  it("a plain file with no marks has no empty block", () => {
    const msg = { seq: 5, conversationId: "r1", senderId: "ag_1", senderName: "Helper", senderRole: "agent", text: "x", createdAt: "2026-12-13T10:01:00.000Z",
      attachments: [{ id: F, url: `/api/files/${F}`, contentType: "text/plain", name: "a.txt", size: 5, state: "ready" }] } as unknown as MessageView;
    render(<MessageItem message={msg} showHeader isOwner focused={false} />);
    expect(screen.queryByTestId("attachment-marks")).toBeNull();
  });
});
