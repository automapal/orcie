// Owner request (2026-12-16, widened): every list of agents shows the org chart's hierarchy, through one component (OrgTreeList).
// Author: automapal-frontend-dev
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { GrantsPicker, grantableAgents, type GrantsState } from "../../src/GrantsPicker";
import { OrgTreeList, withPeople } from "../../src/OrgTreeList";
import { PasswordsPage, type VaultAgent, type VaultRow } from "../../src/PasswordsPage";

type A = { id: string; name: string; org?: { manager?: string; managerPerson?: string } };
const ag = (id: string, name: string, manager = "", managerPerson?: string): A => ({ id, name, org: { manager, ...(managerPerson ? { managerPerson } : {}) } });
const team = [ag("w", "Writer", "e"), ag("e", "Editor"), ag("a", "Analyst"), ag("c", "copy", "e"), ag("d", "Deep", "c")];
const lines = (root: HTMLElement = document.body) => [...root.querySelectorAll<HTMLElement>(".org-tree-list li")].map((li) => `${"  ".repeat(Number(li.dataset["depth"]))}${li.querySelector(".tree-item")!.textContent!.trim()}`);

beforeEach(() => window.localStorage.clear());

describe("OrgTreeList", () => {
  const draw = (props: Partial<Parameters<typeof OrgTreeList<A>>[0]> = {}) =>
    render(<OrgTreeList items={withPeople(team)} scope="t" renderItem={(it) => <span>{it.name}</span>} {...props} />);
  it("indents by manager, names sorted within a level; a missing or looping manager goes to the top", () => {
    draw();
    expect(lines()).toEqual(["Analyst", "Editor", "  copy", "    Deep", "  Writer"]);
    const { container } = render(<OrgTreeList items={withPeople([ag("x", "X", "y"), ag("y", "Y", "x"), ag("z", "Z", "gone")])} scope="u" renderItem={(it) => <span>{it.name}</span>} />);
    expect(lines(container)).toEqual(["X", "Y", "Z"]);
  });
  it("a fold per manager hides everyone under it and is kept in this browser, per list", () => {
    const { unmount } = draw();
    fireEvent.click(screen.getByRole("button", { name: "Hide the 3 agents under Editor" }));
    expect(lines()).toEqual(["Analyst", "Editor"]);
    unmount();
    draw();
    expect(lines()).toEqual(["Analyst", "Editor"]);
    const other = render(<OrgTreeList items={withPeople(team)} scope="other" renderItem={(it) => <span>{it.name}</span>} />);
    expect(lines(other.container)).toHaveLength(5); // another list keeps its own folds
  });
  it("a fold hides nothing while filtering, nor a kept-open item and the managers above it", () => {
    window.localStorage.setItem("orcie.orgtree.folds", JSON.stringify({ "t:e": true, "t:c": true }));
    const a = draw({ filtering: true });
    expect(lines()).toHaveLength(5);
    a.unmount();
    draw({ keepOpen: new Set(["d"]) });
    expect(lines()).toEqual(["Analyst", "Editor", "  copy", "    Deep"]); // Writer stays folded
  });
  it("takes people as managers (D125): an agent with managerPerson hangs under that person", () => {
    render(<OrgTreeList items={withPeople([ag("e", "Editor", "", "p1"), ag("c", "copy", "e"), ag("a", "Analyst", "", "nobody")], [{ id: "p1", name: "Pat" }, { id: "p2", name: "Unused" }])}
      scope="p" renderItem={(it) => <span>{it.kind === "person" ? `${it.name} (person)` : it.name}</span>} />);
    expect(lines()).toEqual(["Analyst", "Pat (person)", "  Editor", "    copy"]);
  });
});

describe("GrantsPicker: agents they can message, as the org tree", () => {
  it("indents each agent under its manager; HR is left out, so its reports sit at the top; a ticked agent shows through a fold", () => {
    const agents = grantableAgents([{ id: "hr", name: "HR", role: "hr", org: { manager: "" } }, { id: "l", name: "Lead", org: { manager: "hr" } }, { id: "r", name: "Rae", org: { manager: "l" } }, { id: "b", name: "Bo", org: { manager: "l" } }]);
    let state: GrantsState = { choice: "member", rooms: new Set(), agents: new Set(["r"]) };
    const onChange = vi.fn((s: GrantsState) => { state = s; });
    const { rerender } = render(<GrantsPicker name="x" rooms={[]} agents={agents} state={state} onChange={onChange} />);
    expect(lines()).toEqual(["Lead", "  Bo", "  Rae"]);
    fireEvent.click(screen.getByRole("button", { name: "Hide the 2 agents under Lead" }));
    expect(lines()).toEqual(["Lead", "  Rae"]); // Rae is ticked, so it stays in sight
    fireEvent.click(within(screen.getAllByRole("listitem")[1]!).getByTestId("access-agent"));
    expect([...state.agents]).toEqual([]);
    rerender(<GrantsPicker name="x" rooms={[]} agents={agents} state={state} onChange={onChange} />);
    expect(lines()).toEqual(["Lead"]);
  });
});

describe("Passwords: the agent switches as the org tree", () => {
  const AT = "2026-12-05T10:00:00.000Z";
  const row = { id: "v_mail00000000", service: "mail", account: "mail@example.com", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [] } as unknown as VaultRow;
  const AGENTS: VaultAgent[] = [{ id: "a_lead", name: "Lead", external: false }, { id: "a_ada", name: "Ada", external: false, org: { manager: "a_lead" } }, { id: "a_con", name: "Con", external: false, connected: true, org: { manager: "a_lead" } }, { id: "a_bob", name: "Bob", external: false }];
  it("lists the agents under their manager, sorted by name, connected agents left out (Q156: external ones are offered)", async () => {
    const api = { vaultList: vi.fn(async () => [row]), vaultSetGrants: vi.fn(async () => row), vaultRemove: vi.fn() } as unknown as Api;
    render(<PasswordsPage api={api} agents={AGENTS} agentsUse onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("vault-open-mail"));
    const grants = await screen.findByTestId("vault-grants-mail");
    expect(lines(grants)).toEqual(["Bob", "Lead", "  Ada"]);
    expect(within(grants).getByTestId("vault-grant-mail-Ada")).toBeTruthy();
  });
});
