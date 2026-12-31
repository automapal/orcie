// #624 [automapal-orcie-fe-3] (#1659/#1660 web UI pass): what the screenshots showed was off, and the fix for each.
// 1. Room settings → Admins and members: on a phone the popover kept its desktop place and ran off the left edge; the names, the
//    creator badge and Remove sat in one squeezed line and the picker's label and select ran together. Now the popover is pinned
//    full width on a phone like Room controls (.room-admins .pop), each row is a wrapping list row (.pop-list) and each picker is
//    a label over a select + button (.pop-label). The creator badge no longer reads with a leading space.
// 2. Sharing panel: a row's see / talk / execute boxes wrapped one by one under a long name. Now each row is a grid of name,
//    cells and Remove (the name on its own line on a phone), and the peer rows' cells are grouped the same way (.sharing-cells).
// 3. Shared with me: the rooms of a room-only agent were buttons inside the sentence's <p>, run together. Now they are their own
//    list (testid shared-rooms) under the sentence, one room per line.
// 4. Devices: a long device name and the "This device" badge had no wrap or gap from the lines below (.device-head).
// 5. (lead #630) The owner's own row ("Created this room") offered Remove; every owner is an admin anyway, so it has none now.
//    (lead #633) The same holds for another owner who made the room, known from /api/people.
// 6. (lead #630) On a phone the popover was pinned at top: 64px over the sign-in banner; it now opens under the header itself.
// en + zh-CN. Fails on main: the classes, the shared-rooms list and the CSS rules don't exist there.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, type MySession } from "../../src/api";
import type { AgentSharing, ConversationView, SharedWithMe as SharedWithMeBody } from "../../src/contract";
import { DevicesSection } from "../../src/DevicesSection";
import { setLocale, t } from "../../src/i18n";
import { RoomAdminsPanel } from "../../src/RoomAdmins";
import { SharedWithMe } from "../../src/SharedWithMe";
import { SharingPanel } from "../../src/SharingPanel";

const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
afterEach(() => { cleanup(); act(() => setLocale("en")); localStorage.clear(); });

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ROOM = "r1";
const PEOPLE = [
  { id: "ann", displayName: "Annabelle Fitzgerald-Montgomery (Sales, Shanghai)", state: "approved", role: "member", grants: { rooms: [ROOM], agents: [] } },
  { id: "bo", displayName: "Bo", state: "approved", role: "member", grants: { rooms: [ROOM], agents: [] } },
  { id: "cy", displayName: "Cy", state: "approved", role: "member", grants: { rooms: [], agents: [] } },
];

async function openAdmins(creator = "zed", extraPeople: readonly unknown[] = []) {
  const api = new Api({ fetch: (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/people") return json({ people: [...PEOPLE, ...extraPeople] });
    if (u === `/api/rooms/${ROOM}/admins`) return json({ admins: [{ personId: creator, name: creator === "owner" ? "Owner" : creator === "dee" ? "Dee" : "Zed", creator: true }, { personId: "ann", name: PEOPLE[0]!.displayName, creator: false }], canManage: true });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  const { container } = render(<RoomAdminsPanel api={api} roomId={ROOM} title="Launch" isOwner agents={[{ id: "a1", name: "Scout", status: "idle" }]} memberIds={[]} />);
  fireEvent.click(screen.getByTestId("room-admins"));
  const panel = await screen.findByTestId("room-admins-panel");
  await within(panel).findByTestId("room-admins-list");
  return { container, panel };
}

const G = (see: boolean, talk: boolean, execute: boolean) => ({ see, talk, execute });
const SHARING: AgentSharing = {
  people: [{ id: "p-ann", name: "Annabelle Fitzgerald-Montgomery (Sales, Shanghai)", ...G(true, true, true) }],
  rooms: [], workspace: null, peers: [{ peerId: "peer-1", name: "Orcie at Contoso Research Labs (Beijing)" }], canEdit: true,
};

describe.each(["en", "zh-CN"] as const)("#624 web UI pass (%s)", (locale) => {
  it("Admins and members: the popover is pinned on a phone, rows are list rows, pickers are a label over a select + button", async () => {
    act(() => setLocale(locale));
    const { container, panel } = await openAdmins();
    expect(container.firstElementChild).toHaveClass("hdr-pop", "room-admins");
    for (const id of ["room-admins-list", "room-people-list", "room-agent-list"]) expect(within(panel).getByTestId(id)).toHaveClass("pop-list");
    const [zed] = within(panel).getAllByTestId("room-admin");
    expect(zed!.firstElementChild).toHaveClass("pop-list-name");
    expect(zed!.firstElementChild).toHaveTextContent("Zed");
    // The badge's own text, with no leading space for a screen reader to read as a pause.
    expect(within(zed!).getByTestId("room-admin-creator").textContent).toBe(t("roomAdmins.creator"));
    for (const [pick, add] of [["room-admin-pick", "room-admin-add"], ["room-person-pick", "room-person-add"]] as const) {
      const select = within(panel).getByTestId(pick);
      const wrap = select.closest(".pop-label");
      expect(wrap).not.toBeNull();
      expect(wrap!.querySelector(`label[for="${select.id}"]`)).not.toBeNull();
      expect(select.parentElement).toHaveClass("pop-inline");
      expect(select.parentElement).toContainElement(within(panel).getByTestId(add));
    }
    expect(css).toMatch(/\.room-controls \.pop, \.room-admins \.pop \{ position: absolute; left: 8px; right: 8px; top: calc\(100% \+ 4px\);/);
    expect(css).toMatch(/\.pop-list li \{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.pop-list-name \{[^}]*overflow-wrap: anywhere/);
  });

  it("Admins and members: the owner's own row has no Remove; another creator's row and an appointed admin's do", async () => {
    act(() => setLocale(locale));
    const mine = await openAdmins("owner");
    const [own, ann] = within(mine.panel).getAllByTestId("room-admin");
    expect(own).toHaveTextContent(t("roomAdmins.creator"));
    expect(within(own!).queryByTestId("room-admin-remove")).toBeNull();
    expect(within(ann!).getByTestId("room-admin-remove")).toBeInTheDocument();
    cleanup();
    const other = await openAdmins();
    expect(within(other.panel).getAllByTestId("room-admin-remove")).toHaveLength(2);   // an owner may still remove Zed (d1659 §6)
  });

  // #633 [automapal-orcie-fe-3]: another owner (known only from /api/people) who made the room has no Remove either.
  it("Admins and members: another owner's creator row, known from /api/people, has no Remove", async () => {
    act(() => setLocale(locale));
    const { panel } = await openAdmins("dee", [{ id: "dee", displayName: "Dee", state: "approved", role: "owner", grants: { rooms: [], agents: [] } }]);
    const [dee, ann] = within(panel).getAllByTestId("room-admin");
    expect(dee).toHaveTextContent("Dee");
    expect(within(dee!).queryByTestId("room-admin-remove")).toBeNull();
    expect(within(ann!).getByTestId("room-admin-remove")).toBeInTheDocument();
    // An owner isn't offered as an admin candidate (they are an admin of every room already).
    expect(within(panel).queryByText("Dee", { selector: "option" })).toBeNull();
  });

  it("Admins and members: on a phone the popovers open under the header, not over the banner above it", () => {
    expect(css).not.toMatch(/\.room-admins \.pop \{ position: fixed/);
    expect(css).toMatch(/\.chat-header:has\(> \.room-controls, > \.room-admins\) \{ position: relative; \}/);
    expect(css).toMatch(/\.chat-header \.room-controls \.hdr-pop, \.chat-header > \.room-admins \{ position: static; \}/);
  });

  it("Sharing panel: person and peer rows group their cells, and the rows are a grid", async () => {
    act(() => setLocale(locale));
    const api = { agentSharing: vi.fn().mockResolvedValue(SHARING), putAgentSharing: vi.fn() } as unknown as Api;
    render(<SharingPanel api={api} agentId="a1" name="Echo" external people={[]} rooms={[]} />);
    const row = await screen.findByTestId("sharing-person-row");
    expect(within(row).getByTestId("sharing-person-p-ann-execute").closest(".sharing-cells")).not.toBeNull();
    const peer = screen.getByTestId("sharing-peer-row");
    const cells = peer.querySelector(".sharing-cells");
    expect(cells).not.toBeNull();
    expect(cells).toContainElement(within(peer).getByTestId("sharing-peer-peer-1-talk"));
    expect(cells).toContainElement(within(peer).getByTestId("sharing-peer-peer-1-execute"));
    expect([...peer.children].map((c) => c.className)).toEqual(["sharing-name", "sharing-cells"]);
    expect(css).toMatch(/\.sharing-rows li, \.sharing-peers li \{ display: grid;/);
    expect(css).toMatch(/\.sharing-name \{[^}]*overflow-wrap: anywhere/);
  });

  it("Shared with me: a room-only agent's rooms are their own list under the sentence", async () => {
    act(() => setLocale(locale));
    const conv = (id: string, title: string): ConversationView => ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["a-3"], lastPreview: "" });
    const body: SharedWithMeBody = { agents: [{ id: "a-3", name: "Cy", role: "", grants: G(true, true, false), via: "room", rooms: ["r-ops", "r-design"] }] };
    const convs = [conv("r-ops", "Ops"), conv("r-design", "Design")];
    const onSelect = vi.fn();
    render(<SharedWithMe api={{ sharedWithMe: vi.fn().mockResolvedValue(body) } as unknown as Api} conversations={convs} onSelect={onSelect} />);
    const sentence = await screen.findByTestId("shared-rooms-only");
    expect(sentence).toHaveTextContent(t("sharing.roomsOnly", { agent: "Cy" }));
    expect(within(sentence).queryByTestId("shared-room")).toBeNull();
    const list = screen.getByTestId("shared-rooms");
    expect(list.tagName).toBe("UL");
    expect(sentence.nextElementSibling).toBe(list);
    const links = within(list).getAllByRole("button");
    expect(links.map((b) => [b.dataset.id, b.textContent])).toEqual([["r-ops", "#Ops"], ["r-design", "#Design"]]);
    expect(links.map((b) => b.parentElement?.tagName)).toEqual(["LI", "LI"]);
    expect(links).toEqual(within(list).getAllByTestId("shared-room"));
    // The # is decoration: the button is named by the room's title alone.
    expect(links[0]).toHaveAccessibleName("Ops");
    fireEvent.click(links[1]!);
    expect(onSelect).toHaveBeenCalledWith(convs[1]);
    expect(css).toMatch(/\.sidebar \.shared-rooms \{[^}]*list-style: none/);
  });

  it("Devices: the name and the This device badge are one head line that wraps", async () => {
    act(() => setLocale(locale));
    const rows: MySession[] = [{ id: "sess_this_device_0001", device: "Chrome 131 on macOS Sonoma (MacBook Pro 16-inch, work laptop)", source: "password",
      createdAt: new Date().toISOString(), lastUsedAt: new Date().toISOString(), ip: "203.0.113.42", current: true }];
    render(<DevicesSection api={{ mySessions: vi.fn(async () => rows), signOutDevice: vi.fn() } as unknown as Api} onSignedOut={() => undefined} />);
    const name = await screen.findByTestId("device-name");
    const head = name.parentElement!;
    expect(head).toHaveClass("device-head");
    expect(head).toContainElement(screen.getByTestId("device-current"));
    expect(css).toMatch(/\.provider-row > \.device-head \{[^}]*overflow-wrap: anywhere/);
  });
});
