// #1639 [automapal-orcie-be]: the Ctrl/Cmd+K switcher finds archived and ended rooms (after the live ones, marked Archived)
// and the member DMs (people you share a DM with).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { QuickSwitcher, type SwitchItem } from "../../src/QuickSwitcher";
import { switcherRooms } from "../../src/archived";
import type { ConversationView } from "../../src/contract";

const room = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "", ...extra }) as never;
const list: ConversationView[] = [
  room("r_arch", "Launch old", { archived: true }),
  room("r_live", "Launch plan"),
  room("r_ended", "Launch shared", { mirror: { hostOrg: "Acme", state: "ended", agents: [], ended: "room_ended" } }),
  { id: "d1", kind: "owner-dm", title: "Ada" } as never,
  room("r_mirror", "Shared live", { mirror: { hostOrg: "Acme", state: "active", agents: [] } }),
];
const ids = (r: Array<{ room: ConversationView; archived: boolean }>) => r.map((x) => `${x.room.id}:${x.archived ? "archived" : "live"}`);

describe("quick switcher rooms (#1639)", () => {
  it("lists live rooms first, then archived and ended ones marked archived; nothing but rooms", () => {
    expect(ids(switcherRooms(list))).toEqual(["r_live:live", "r_mirror:live", "r_arch:archived", "r_ended:archived"]);
    expect(switcherRooms([])).toEqual([]);
  });
  it("shows an archived room's mark in the switcher and keeps it after a live match", () => {
    const items: SwitchItem[] = switcherRooms(list).map(({ room: c, archived }) => ({ key: c.id, kind: "room", label: c.title, sub: archived ? "Archived" : undefined, run: () => undefined }));
    render(<QuickSwitcher items={items} onClose={() => undefined} />);
    fireEvent.change(screen.getByTestId("quick-switch-input"), { target: { value: "launch" } });
    const opts = screen.getAllByTestId("quick-switch-option").map((o) => o.textContent ?? "");
    expect(opts).toHaveLength(3);
    expect(opts[0]).toContain("Launch plan");
    expect(opts[0]).not.toContain("Archived");
    expect(opts[1]).toContain("Launch old");
    expect(opts[1]).toContain("Archived");
    expect(opts[2]).toContain("Archived");
  });
  it("App builds the switcher from switcherRooms with the archived tag, and lists member DMs by the member's name", () => {
    const app = readFileSync(join(__dirname, "../../src/App.tsx"), "utf8");
    const items = app.slice(app.indexOf("const switchItems"), app.indexOf("function openPage"));
    expect(items).toMatch(/switcherRooms\(conversations\)[^\n]*side\.archivedTag/);
    expect(items).toMatch(/c\.kind === "member-dm"[^\n]*memberNameOf\(c\)/);
  });
});
