// Owner request (2026-12-16): the sidebar's Agents section follows the org chart, with a collapse toggle per manager.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { Sidebar } from "../../src/Sidebar";
import { sidebarTree } from "../../src/sidebarTree";

type A = { id: string; name: string; dmId: string; status: string; kind?: string; org?: { manager?: string } };
const ag = (id: string, name: string, manager = "", extra: Partial<A> = {}): A => ({ id, name, dmId: `dm_${id}`, status: "idle", org: { manager }, ...extra });
const conv = (a: A, unread = 0) => ({ id: a.dmId, kind: "owner-dm", title: a.name, unread, lastSeq: 1, lastMessageAt: null, memberIds: [a.id], lastPreview: "" }) as never;
const order = (agents: A[], first?: string) => sidebarTree(agents, first).map((r) => `${"  ".repeat(r.depth)}${r.agent.name}`);

describe("sidebarTree", () => {
  it("owner's reports first, each agent's reports under it, by name within a level, HR leading the top", () => {
    const list = [ag("w", "Writer", "e"), ag("hr", "HR"), ag("e", "Editor"), ag("a", "Analyst"), ag("c", "copy", "e"), ag("x", "Ext", "", { kind: "external" })];
    expect(order(list, "hr")).toEqual(["HR", "Analyst", "Editor", "  copy", "  Writer", "Ext"]);
    expect(sidebarTree(list, "hr").find((r) => r.agent.id === "e")!.under).toBe(2);
  });
  it("HR and external agents sit where their manager puts them", () => {
    expect(order([ag("hr", "HR", "boss"), ag("boss", "Boss"), ag("x", "Ext", "boss", { kind: "external" })], "hr")).toEqual(["Boss", "  Ext", "  HR"]);
  });
  it("a missing manager or a loop falls back to the top level; nothing is lost or repeated", () => {
    const list = [ag("a", "A", "b"), ag("b", "B", "a"), ag("c", "C", "gone"), ag("d", "D", "d"), ag("e", "E", "a")];
    const rows = order(list);
    expect(rows).toEqual(["A", "  E", "B", "C", "D"]);
    expect(rows).toHaveLength(list.length);
  });
});

describe("Sidebar: Agents as the org tree", () => {
  beforeEach(() => window.localStorage.clear());
  const agents = [ag("hr", "HR"), ag("lead", "Lead"), ag("dev", "Dev", "lead"), ag("qa", "QA", "dev"), ag("solo", "Solo")];
  const draw = (unread: Record<string, number> = {}, selectedId?: string) => render(<Sidebar agentsLoaded agents={agents as never} hrDmId="dm_hr" selectedId={selectedId} onSelect={() => undefined} onSignOut={() => undefined}
    conversations={agents.map((a) => conv(a, unread[a.id] ?? 0))} />);
  const names = () => within(screen.getByTestId("section-direct")).getAllByTestId("conversation-item").map((b) => b.querySelector(".title")!.textContent);

  it("lists them in tree order with each level indented", () => {
    draw();
    expect(names()).toEqual(["HR", "Lead", "Dev", "QA", "Solo"]);
    const depth = (n: string) => within(screen.getByTestId("section-direct")).getByText(n, { selector: ".title" }).closest("li")!.getAttribute("data-depth");
    expect([depth("Lead"), depth("Dev"), depth("QA"), depth("Solo")]).toEqual(["0", "1", "2", "0"]);
  });

  it("a manager's toggle hides everyone under it, says how many, and is remembered in this browser", () => {
    const { unmount } = draw();
    const toggles = screen.getAllByTestId("org-toggle");
    expect(toggles.map((t) => t.getAttribute("data-agent"))).toEqual(["lead", "dev"]);
    expect(toggles[0]).toHaveAttribute("aria-label", "Hide the 2 agents under Lead");
    fireEvent.click(toggles[0]!);
    expect(names()).toEqual(["HR", "Lead", "Solo"]);
    expect(screen.getAllByTestId("org-toggle")[0]).toHaveAttribute("aria-expanded", "false");
    unmount();
    draw();
    expect(names()).toEqual(["HR", "Lead", "Solo"]);
    fireEvent.click(screen.getAllByTestId("org-toggle")[0]!);
    expect(names()).toEqual(["HR", "Lead", "Dev", "QA", "Solo"]);
  });

  it("a folded manager shows a dot when someone under it has unread messages", () => {
    draw({ qa: 2 });
    expect(screen.queryByTestId("org-hidden-unread")).toBeNull();
    fireEvent.click(screen.getAllByTestId("org-toggle")[0]!);
    expect(screen.getByTestId("org-hidden-unread")).toBeTruthy();
    // The dot is aria-hidden, so the toggle's name says it too (a11y pass #232); open again, it no longer does.
    expect(screen.getAllByTestId("org-toggle")[0]).toHaveAttribute("aria-label", "Show the 2 agents under Lead, 2 unread under it");
    fireEvent.click(screen.getAllByTestId("org-toggle")[0]!);
    expect(screen.getAllByTestId("org-toggle")[0]).toHaveAttribute("aria-label", "Hide the 2 agents under Lead");
  });

  it("search still finds an agent under a folded manager, at the top of the narrowed list", () => {
    draw();
    fireEvent.click(screen.getAllByTestId("org-toggle")[0]!);
    fireEvent.change(screen.getByTestId("sidebar-search"), { target: { value: "qa" } });
    expect(names()).toEqual(["QA"]);
  });

  it("while searching, a fold hides no match (QA's nit)", () => {
    draw();
    fireEvent.click(screen.getAllByTestId("org-toggle")[0]!);
    fireEvent.change(screen.getByTestId("sidebar-search"), { target: { value: "d" } });
    expect(names()).toEqual(["Lead", "Dev"]); // Dev sits under the folded Lead
  });

  it("the open conversation and the managers above it show through a fold; the rest stays folded", () => {
    window.localStorage.setItem("orcie.sidebar.collapsed", JSON.stringify({ "org:lead": true, "org:dev": true }));
    draw({}, "dm_qa");
    expect(names()).toEqual(["HR", "Lead", "Dev", "QA", "Solo"]);
    expect(screen.getAllByTestId("org-toggle").map((t) => t.getAttribute("aria-expanded"))).toEqual(["false", "false"]);
  });

  it("the toggle takes the row's left edge, indent included", () => {
    draw();
    const li = within(screen.getByTestId("section-direct")).getByText("Dev", { selector: ".title" }).closest("li")!;
    expect(li.style.getPropertyValue("--tree-indent")).toBe("14px");
    expect(li.style.paddingLeft).toBe("");
    expect(li.firstElementChild).toHaveAttribute("data-testid", "org-toggle");
  });
});
