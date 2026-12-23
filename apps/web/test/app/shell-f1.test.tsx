import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Avatar, hueOf, initialsOf } from "../../src/Avatar";
import { ChatHeader } from "../../src/ChatHeader";
import { Sidebar, type SidebarAgent } from "../../src/Sidebar";
import { footerStatus, pageTitle, uiStatus } from "../../src/status";
import type { ConversationView } from "../../src/contract";

const conv = (id: string, kind: ConversationView["kind"], unread: number, title = id): ConversationView => ({ id, kind, title, unread, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" });
const agent = (id: string, name: string, status: SidebarAgent["status"], dmId = `dm-${id}`): SidebarAgent => ({ id, name, status, dmId, model: "sonnet", role: "worker" });

beforeEach(() => { try { window.localStorage.clear(); } catch { /* */ } });

describe("status helpers", () => {
  it("maps server statuses to the design's dots", () => {
    expect(uiStatus("idle")).toBe("idle");
    expect(uiStatus("working")).toBe("working");
    expect(uiStatus("browsing")).toBe("browsing");
    expect(uiStatus("stopped")).toBe("stopped");
    expect(uiStatus("unhealthy")).toBe("unhealthy");
    expect(uiStatus("queued" as never)).toBe("queued");
    expect(uiStatus("nonsense" as never)).toBe("unhealthy");
  });
  it("summarises the agents in the footer", () => {
    expect(footerStatus([agent("a", "A", "idle"), agent("b", "B", "working")], true)).toBe("2 agents · 1 working");
    expect(footerStatus([agent("a", "A", "idle")], true)).toBe("1 agent · all idle");
    expect(footerStatus([], true)).toBe("No agents yet");
    expect(footerStatus([agent("a", "A", "idle")], false)).toBe("Reconnecting…");
  });
  it("puts the unread total and the open conversation in the page title", () => {
    expect(pageTitle(3, { kind: "room", title: "design" })).toBe("(3) #design · Orcie");
    expect(pageTitle(0, { kind: "owner-dm", title: "ada" })).toBe("ada · Orcie");
    expect(pageTitle(0, undefined)).toBe("Orcie");
  });
});

describe("Avatar", () => {
  it("shows the initial(s) and keeps one colour per name", () => {
    expect(hueOf("ada")).toBe(hueOf("ada"));
    render(<Avatar name="ada" status="working" />);
    const a = screen.getByTestId("avatar");
    expect(a).toHaveTextContent(/^A$/);
    expect(a.className).not.toMatch(/avatar-2/);
    expect(a.className).toMatch(/hue-\d+/);
    expect(within(a).getByTestId("status-dot")).toHaveAttribute("data-status", "working");
  });
  it("two initials tell similar names apart (owner: all one letter)", () => {
    expect(initialsOf("automapal-orcie-lead")).toBe("AL");
    expect(initialsOf("test-agent-2")).toBe("T2");
    expect(initialsOf("test-agent-3")).toBe("T3");
    expect(initialsOf("open1")).toBe("O1");
    expect(initialsOf("HR")).toBe("HR");
    expect(initialsOf("Ada Lovelace")).toBe("AL");
    expect(initialsOf("x")).toBe("X");
    expect(initialsOf("  ")).toBe("?");
    expect(initialsOf("--")).toBe("-");
    expect(initialsOf("émile")).toBe("É");
    // One word: one letter ("Ow" for "Owner", "Ec" for "echo" read like typos).
    expect(initialsOf("Owner")).toBe("O");
    expect(initialsOf("echo")).toBe("E");
  });
  it("similar names get different colours (owner: everything was green)", () => {
    // The five agents in the owner's screenshot. Twelve colours means some names will share one; these must not.
    const names = ["HR", "automapal-orcie-lead", "open1", "test-agent-2", "test-agent-3"];
    expect(new Set(names.map(hueOf)).size).toBe(names.length);
    expect(hueOf("test-agent-2")).not.toBe(hueOf("test-agent-3"));
    for (const n of names) expect(hueOf(n)).toBeGreaterThanOrEqual(0), expect(hueOf(n)).toBeLessThan(12);
  });
  it("renders the name as text and copes with an empty name", () => {
    render(<Avatar name="" />);
    expect(screen.getByTestId("avatar")).toHaveTextContent("?");
  });
});

describe("Sidebar (Slack-style)", () => {
  const convs = [conv("dm-ada", "owner-dm", 2, "ada"), conv("dm-hr", "owner-dm", 0, "HR"), conv("design", "room", 1, "design"), conv("pair", "agent-pair", 5, "ada and bo")];
  const agents = [agent("ada", "ada", "working"), agent("hr", "HR", "idle", "dm-hr")];
  const base = { conversations: convs, selectedId: undefined, onSelect: () => undefined, agents, workingIn: new Set<string>(), live: true };

  it("marks a busy agent's row with the moving dots, even while it works elsewhere, and leaves idle rows plain", () => {
    render(<Sidebar {...base} workingIn={new Set(["design"])} />);
    const row = (id: string) => screen.getAllByTestId("conversation-item").find((r) => r.getAttribute("data-id") === id)!;
    expect(within(row("dm-ada")).getByTestId("row-busy")).toHaveAccessibleName("working");
    expect(row("dm-ada")).toHaveAttribute("data-working", "true");
    expect(within(row("design")).getByTestId("row-busy")).toBeInTheDocument();
    expect(within(row("dm-hr")).queryByTestId("row-busy")).toBeNull();
    expect(row("dm-hr")).not.toHaveAttribute("data-working");
  });
  it("shows a status dot on each DM from the agent's status", () => {
    render(<Sidebar {...base} />);
    const row = screen.getAllByTestId("conversation-item").find((r) => r.getAttribute("data-id") === "dm-ada")!;
    expect(within(row).getByTestId("status-dot")).toHaveAttribute("data-status", "working");
  });
  it("marks a room row live when an agent is working in it", () => {
    render(<Sidebar {...base} workingIn={new Set(["design"])} />);
    const row = screen.getAllByTestId("conversation-item").find((r) => r.getAttribute("data-id") === "design")!;
    expect(row).toHaveAttribute("data-working", "true");
  });
  it("makes unread rows bold and shows the count", () => {
    render(<Sidebar {...base} />);
    const row = screen.getAllByTestId("conversation-item").find((r) => r.getAttribute("data-id") === "dm-ada")!;
    expect(row).toHaveAttribute("data-unread", "true");
    expect(row).toHaveTextContent("2");
  });
  it("collapses a section and remembers it", () => {
    const { unmount } = render(<Sidebar {...base} />);
    fireEvent.click(screen.getByTestId("toggle-section-rooms"));
    expect(within(screen.getByTestId("section-rooms")).queryAllByTestId("conversation-item")).toHaveLength(0);
    unmount();
    render(<Sidebar {...base} />);
    expect(within(screen.getByTestId("section-rooms")).queryAllByTestId("conversation-item")).toHaveLength(0);
    expect(screen.getByTestId("toggle-section-rooms")).toHaveAttribute("aria-expanded", "false");
  });
  it("filters rows with the search box and focuses it on Ctrl+K", () => {
    render(<Sidebar {...base} />);
    const box = screen.getByTestId("sidebar-search");
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "des" } });
    expect(screen.getAllByTestId("conversation-item").map((r) => r.getAttribute("data-id"))).toEqual(["design"]);
  });
  it("shows the footer status line", () => {
    render(<Sidebar {...base} />);
    expect(screen.getByTestId("sidebar-footer")).toHaveTextContent("2 agents · 1 working");
  });
  it("puts a + on the Rooms and Agents headings, labelled for screen readers", () => {
    const onNewAgent = vi.fn(); const onNewRoom = vi.fn();
    render(<Sidebar {...base} onNewAgent={onNewAgent} onNewRoom={onNewRoom} />);
    expect(within(screen.getByTestId("section-rooms")).getByTestId("new-room")).toHaveAttribute("aria-label", "Create a room");
    expect(within(screen.getByTestId("section-direct")).getByTestId("new-agent")).toHaveAttribute("aria-label", "Hire an agent");
    fireEvent.click(screen.getByTestId("new-agent")); fireEvent.click(screen.getByTestId("new-room"));
    expect(onNewAgent).toHaveBeenCalled(); expect(onNewRoom).toHaveBeenCalled();
  });
  it("picks a sidebar theme under Account and keeps it in this browser", () => {
    render(<Sidebar {...base} />);
    fireEvent.click(screen.getByTestId("tools-more"));
    const opts = screen.getAllByTestId("more-theme-option");
    expect(opts).toHaveLength(8);
    fireEvent.click(screen.getByLabelText("Ocean"));
    expect(document.documentElement.dataset.theme).toBe("ocean");
    expect(window.localStorage.getItem("orcie.theme")).toBe("ocean");
    fireEvent.click(screen.getByLabelText("Aubergine"));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
  it("uses a preview as the row's tooltip when the server sends one", () => {
    const withPreview = [{ ...conv("design", "room", 0, "design"), lastPreview: "the last thing said" } as ConversationView];
    render(<Sidebar {...base} conversations={withPreview} />);
    expect(screen.getByTestId("conversation-item")).toHaveAttribute("title", "the last thing said");
  });
});

describe("ChatHeader", () => {
  it("room with no agents: says so, with no green dot (nothing there to answer)", () => {
    render(<ChatHeader conversation={conv("design", "room", 0, "design")} members={[]} working={false} isOwner />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("No agents yet");
    expect(screen.getByTestId("conversation-status").querySelector('[data-testid="status-dot"]')).toBeNull();
  });
  it("room with agents: counts its members, with the dot", () => {
    render(<ChatHeader conversation={conv("design", "room", 0, "design")} members={[{ name: "ada", status: "idle" }, { name: "bo", status: "idle" }]} working={false} />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("2 members");
    expect(screen.getByTestId("conversation-status").querySelector('[data-testid="status-dot"]')).not.toBeNull();
  });
  it("DM: shows Working… while the agent works", () => {
    render(<ChatHeader conversation={conv("dm-ada", "owner-dm", 0, "ada")} agent={agent("ada", "ada", "idle")} working />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Working…");
  });
  it("DM: shows Idle and the model otherwise", () => {
    render(<ChatHeader conversation={conv("dm-ada", "owner-dm", 0, "ada")} agent={agent("ada", "ada", "idle")} working={false} />);
    // The status has its own line; the model is on the line under it (owner's report on HR's DM).
    expect(screen.getByTestId("conversation-status")).toHaveTextContent(/^Idle$/);
    expect(screen.getByTestId("agent-meta")).toHaveTextContent("sonnet");
  });
  it("DM: shows Stopped and Unavailable", () => {
    const { rerender } = render(<ChatHeader conversation={conv("dm-ada", "owner-dm", 0, "ada")} agent={agent("ada", "ada", "stopped")} working={false} />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Stopped");
    rerender(<ChatHeader conversation={conv("dm-ada", "owner-dm", 0, "ada")} agent={agent("ada", "ada", "unhealthy")} working={false} />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Unavailable");
  });
  it("room: shows # and who is working", () => {
    render(<ChatHeader conversation={conv("design", "room", 0, "design")} working workingNames={["ada", "bo"]} />);
    expect(screen.getByTestId("chat-title")).toHaveTextContent("#design");
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("ada, bo working");
  });
  it("has a back button for the phone layout", () => {
    const onBack = vi.fn();
    render(<ChatHeader conversation={conv("design", "room", 0, "design")} working={false} onBack={onBack} />);
    fireEvent.click(screen.getByTestId("back"));
    expect(onBack).toHaveBeenCalled();
  });
});

describe("audit detail words", () => {
  it("says profile fields the way the forms do", async () => {
    const { detailWords } = await import("../../src/AuditPage");
    expect(detailWords("agent.profile_changed", "fields: role, org.team, org.manager, instructions")).toBe("Changed: role, team, manager, standing instructions");
    expect(detailWords("agent.profile_changed", "fields: none")).toBe("Nothing changed");
    expect(detailWords("agent.profile_changed", "fields: web=true, browser=false")).toBe("Changed: web access on, browser off");
    expect(detailWords("agent.hired", "fields: role")).toBe("fields: role");
  });
});
