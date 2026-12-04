import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { buildOrgTree, type OrgAgent } from "../src/orgTree";
import { OrgChart, type OrgChartAgent } from "../src/OrgChart";
import { formatLocation, parseLocation } from "../src/routes";

const ag = (id: string, manager?: unknown, team?: unknown, over: Partial<OrgChartAgent> = {}): OrgChartAgent => ({
  id, name: id.toUpperCase(), status: "idle", dmId: `dm-${id}`, role: "worker",
  profile: { role: `${id} role`, manager, team }, ...over,
});
const shape = (agents: readonly OrgAgent[]) => {
  const walk = (n: ReturnType<typeof buildOrgTree>[number]): unknown => (n.children.length ? { [n.agent.id]: n.children.map(walk) } : n.agent.id);
  return buildOrgTree(agents).map(walk);
};

describe("org tree", () => {
  it("puts everyone under You when no manager is set (today's contract)", () => {
    expect(shape([ag("a"), ag("b"), ag("c")])).toEqual(["a", "b", "c"]);
  });
  it("puts each agent under its manager, by id or by name", () => {
    expect(shape([ag("lead"), ag("dev", "lead"), ag("qa", "LEAD"), ag("intern", "dev")])).toEqual([{ lead: [{ dev: ["intern"] }, "qa"] }]);
  });
  it("ignores a manager that is unknown, the agent itself, or not text", () => {
    expect(shape([ag("a", "ghost"), ag("b", "b"), ag("c", 42), ag("d", "  ")])).toEqual(["a", "b", "c", "d"]);
  });
  it("breaks a manager loop safely: the agents in the loop go to the top, and those under them stay put", () => {
    expect(shape([ag("a", "b"), ag("b", "a"), ag("c", "a")])).toEqual([{ a: ["c"] }, "b"]);
    expect(shape([ag("x", "y"), ag("y", "z"), ag("z", "x")])).toEqual(["x", "y", "z"]);
  });
  it("finishes on a long chain and never shows an agent twice", () => {
    const many = Array.from({ length: 500 }, (_, i) => ag(`n${i}`, i === 0 ? undefined : `n${i - 1}`));
    const ids: string[] = [];
    const walk = (n: ReturnType<typeof buildOrgTree>[number]) => { ids.push(n.agent.id); n.children.forEach(walk); };
    buildOrgTree(many).forEach(walk);
    expect(ids).toHaveLength(500);
    expect(new Set(ids).size).toBe(500);
  });
  it("reads the team as trimmed text only", () => {
    const [n] = buildOrgTree([ag("a", undefined, "  Platform ")]);
    expect(n!.team).toBe("Platform");
    expect(buildOrgTree([ag("b", undefined, { x: 1 })])[0]!.team).toBeUndefined();
  });
});

describe("org chart page", () => {
  it("shows You, the agents with role, team and an HR tag, and opens the DM on click", () => {
    const onOpen = vi.fn();
    render(<OrgChart agents={[ag("hr", undefined, undefined, { role: "hr" }), ag("dev", "hr", "Web")]} onOpen={onOpen} />);
    expect(screen.getByTestId("org-you")).toHaveTextContent("You2 agents");
    const nodes = screen.getAllByTestId("org-node");
    expect(nodes.map((n) => n.dataset.id)).toEqual(["hr", "dev"]);
    expect(within(nodes[0]!).getByTestId("org-tag")).toHaveTextContent("HR");
    expect(nodes[1]).toHaveTextContent("dev role · team Web");
    expect(within(nodes[1]!).queryByTestId("org-tag")).toBeNull();
    fireEvent.click(nodes[1]!);
    expect(onOpen).toHaveBeenCalledWith("dm-dev");
  });
  it("says so when there are no agents", () => {
    render(<OrgChart agents={[]} onOpen={() => undefined} />);
    expect(screen.getByTestId("org-sub")).toHaveTextContent("No agents yet.");
    expect(screen.queryAllByTestId("org-node")).toHaveLength(0);
  });
  it("renders names as text, never as markup", () => {
    const { container } = render(<OrgChart agents={[ag("x", undefined, "<img src=x onerror=alert(1)>", { name: "<b>bold</b>" })]} onOpen={() => undefined} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b b")).toBeNull();
    expect(screen.getByTestId("org-node")).toHaveTextContent("<b>bold</b>");
  });
});

describe("org route", () => {
  it("parses and formats /org", () => {
    expect(parseLocation("/org")).toEqual({ kind: "org" });
    expect(parseLocation("/org/")).toEqual({ kind: "org" });
    expect(formatLocation({ kind: "org" })).toBe("/org");
  });
});
