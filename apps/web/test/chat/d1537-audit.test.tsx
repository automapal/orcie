// #1537 acceptance audit [automapal-orcie-be-2]: one test per criterion of the issue, against main as it is. A plain `it` is a
// criterion main meets; an `it.fails` would mark a gap, with the reason on the line above it. Render checks, not source text.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Sidebar } from "../../src/Sidebar";
import { MirrorBar } from "../../src/MirrorBar";
import { rankItems } from "../../src/QuickSwitcher";
import { unarchived } from "../../src/archived";
import { setLocale } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

type End = "left" | "removed" | "room_ended" | "pairing_cut";
const mirror = (state: "active" | "ended", ended: End = "room_ended") =>
  ({ hostOrg: "Acme", state, agents: [], ...(state === "ended" ? { ended } : {}) });
const room = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...extra }) as never;
const ENDS: readonly End[] = ["left", "removed", "room_ended", "pairing_cut"];
const rooms = [
  room("r_live", "General", { unread: 2 }),
  room("r_shared", "Shared live", { mirror: mirror("active"), unread: 1 }),
  ...ENDS.map((e) => room(`r_${e}`, `Ended ${e}`, { mirror: mirror("ended", e), unread: 4 })),
];
const base = { selectedId: undefined as string | undefined, onSelect: () => undefined, onSignOut: () => undefined, conversations: rooms, agents: [] as never, agentsLoaded: true };
const ids = (el: HTMLElement) => within(el).queryAllByTestId("conversation-item").map((r) => r.getAttribute("data-id"));

describe("#1537 acceptance: ended rooms go under Archived", () => {
  it("1. every ended mirror (left, removed, room_ended, pairing_cut) is under Archived (N), not with the live rooms; an active one stays live", () => {
    render(<Sidebar {...base} />);
    const live = screen.getByTestId("section-rooms");
    expect(ids(live)).toEqual(expect.arrayContaining(["r_live", "r_shared"]));
    for (const e of ENDS) expect(ids(live)).not.toContain(`r_${e}`);
    const toggle = screen.getByTestId("archived-toggle");
    expect(toggle).toHaveTextContent("Archived (4)");
    fireEvent.click(toggle);
    expect(ids(screen.getByTestId("archived-list")).sort()).toEqual(ENDS.map((e) => `r_${e}`).sort());
  });

  it("2. opening one shows the read-only room: the Archived list opens on it, the ended line shows, and there is no composer", () => {
    render(<Sidebar {...base} selectedId="r_left" />);
    const row = within(screen.getByTestId("archived-list")).getAllByTestId("conversation-item").find((r) => r.getAttribute("data-id") === "r_left");
    expect(row).toBeDefined();
    for (const e of ENDS) {
      const { unmount } = render(<MirrorBar mirror={mirror("ended", e) as never} composer={<textarea data-testid="composer-input" />} />);
      expect(screen.getByTestId("mirror-line").textContent).toContain(en[`mirror.ended.${e}` as keyof typeof en]);
      expect(screen.queryByTestId("composer-input")).toBeNull();
      unmount();
    }
    render(<MirrorBar mirror={mirror("active") as never} composer={<textarea data-testid="composer-input" />} />);
    expect(screen.getByTestId("composer-input")).toBeInTheDocument();
  });

  it("3. search still finds them: the sidebar search opens the Archived list on the match, and the quick switcher lists them", () => {
    render(<Sidebar {...base} />);
    expect(screen.queryByTestId("archived-list")).toBeNull();
    fireEvent.change(screen.getByTestId("sidebar-search"), { target: { value: "pairing" } });
    expect(ids(screen.getByTestId("archived-list"))).toEqual(["r_pairing_cut"]);
    const items = unarchived(rooms).map((c) => ({ key: (c as { id: string }).id, label: (c as { title: string }).title, kind: "room" as const, run: () => undefined }));
    expect(rankItems(items, "Ended removed").map((i) => i.key)).toContain("r_removed");
  });

  it("4. an ended room's unread doesn't add to the live unread total", () => {
    render(<Sidebar {...base} />);
    expect(screen.getByTestId("unread-total")).toHaveTextContent("3");
  });

  it("5. (held for the lead) a plain room with no agents left is not archived: it stays with the live rooms", () => {
    render(<Sidebar {...base} conversations={[...rooms, room("r_empty", "Nobody here", { memberIds: [] })]} />);
    expect(ids(screen.getByTestId("section-rooms"))).toContain("r_empty");
    expect(screen.getByTestId("archived-toggle")).toHaveTextContent("Archived (4)");
  });

  it("6. the strings exist in en and zh-CN, and spec 08 §1.2 lists the testids", () => {
    for (const cat of [en, zh] as unknown as Record<string, string>[]) {
      expect(cat["side.archived"]).toContain("{count}");
      expect(cat["side.archivedTag"]).toBeTruthy();
      for (const e of ENDS) expect(cat[`mirror.ended.${e}`], e).toBeTruthy();
    }
    act(() => setLocale("zh-CN"));
    render(<Sidebar {...base} />);
    expect(screen.getByTestId("archived-toggle")).toHaveTextContent(zh["side.archived"].replace("{count}", "4"));
    const spec = readFileSync(resolve(__dirname, "../../../../docs/spec/08-clients-web-and-mobile.md"), "utf8");
    for (const id of ["archived-rooms", "archived-toggle", "archived-list"]) expect(spec).toContain(id);
  });

  it("7. an e2e covers desktop and phone (1280 and 390)", () => {
    const e2e = readFileSync(resolve(__dirname, "../../../../packages/e2e/tests/ended-rooms-archived.spec.ts"), "utf8");
    expect(e2e).toMatch(/\[1280, \d+\]/);
    expect(e2e).toMatch(/\[390, \d+\]/);
  });
});
