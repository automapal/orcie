import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { buildOrgTree, type OrgAgent } from "../../src/orgTree";
import { ApiError, normalizeOrg } from "../../src/api";
import { OrgChart, orgErrorText, type OrgChartAgent } from "../../src/OrgChart";
import { formatLocation, parseLocation } from "../../src/routes";

const ag = (id: string, manager?: unknown, team?: unknown, over: Partial<OrgChartAgent> = {}): OrgChartAgent => ({
  id, name: id.toUpperCase(), status: "idle", dmId: `dm-${id}`, role: "worker",
  profile: { role: `${id} role` }, org: { manager, team }, ...over,
});
const shape = (agents: readonly OrgAgent[]) => {
  const walk = (n: ReturnType<typeof buildOrgTree>[number]): unknown => (n.children.length ? { [n.agent.id]: n.children.map(walk) } : n.agent.id);
  return buildOrgTree(agents).map(walk);
};

describe("org tree", () => {
  it("puts everyone under You when no manager is set (today's contract)", () => {
    expect(shape([ag("a"), ag("b"), ag("c")])).toEqual(["a", "b", "c"]);
  });
  it("puts each agent under its manager, by id only", () => {
    expect(shape([ag("lead"), ag("dev", "lead"), ag("qa", "LEAD"), ag("intern", "dev")])).toEqual([{ lead: [{ dev: ["intern"] }] }, "qa"]);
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
    render(<OrgChart agents={[ag("hr", undefined, undefined, { role: "hr", name: "Hiring" }) /* #480 [automapal-orcie-fe-2]: a name that is not the tag word */, ag("dev", "hr", "Web")]} onOpen={onOpen} />);
    expect(screen.getByTestId("org-you")).toHaveTextContent("You2 agents");
    const nodes = screen.getAllByTestId("org-node");
    expect(nodes.map((n) => n.dataset.id)).toEqual(["hr", "dev"]);
    expect(within(nodes[0]!).getByTestId("org-tag")).toHaveTextContent("HR");
    expect(nodes[1]).toHaveTextContent("dev role · team Web");
    expect(within(nodes[1]!).queryByTestId("org-tag")).toBeNull();
    fireEvent.click(nodes[1]!);
    expect(onOpen).toHaveBeenCalledWith("dm-dev");
  });
  it("names a team once: a report in its manager's team doesn't repeat it, one in another team does (owner #498)", () => {
    render(<OrgChart agents={[ag("mgr", undefined, "Sales"), ag("rep", "mgr", "Sales"), ag("ops", "mgr", "Ops")]} onOpen={() => undefined} />);
    const [mgr, rep, ops] = screen.getAllByTestId("org-node");
    expect(mgr).toHaveTextContent("mgr role · team Sales");
    expect(rep).toHaveTextContent("rep role");
    expect(rep).not.toHaveTextContent("team Sales");
    expect(ops).toHaveTextContent("ops role · team Ops");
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

describe("editing team and manager", () => {
  it("sends only what changed, and never offers the agent itself or anyone under it as manager", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<OrgChart agents={[ag("lead"), ag("dev", "lead"), ag("intern", "dev"), ag("qa")]} onOpen={() => undefined} onSave={onSave} />);
    fireEvent.click(screen.getAllByTestId("org-edit")[0]!); // lead
    const options = [...(screen.getByTestId("org-manager") as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(["", "qa"]);
    fireEvent.change(screen.getByTestId("org-team"), { target: { value: "Core" } });
    fireEvent.click(screen.getByTestId("org-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("lead", { team: "Core" }));
    await waitFor(() => expect(screen.queryByTestId("org-form")).toBeNull());
  });
  it("blocks Save over the limit and shows its own text for a refused manager", async () => {
    const onSave = vi.fn(async () => { throw new ApiError(400, "bad_manager"); });
    render(<OrgChart agents={[ag("a"), ag("b")]} onOpen={() => undefined} onSave={onSave} />);
    fireEvent.click(screen.getAllByTestId("org-edit")[0]!);
    fireEvent.change(screen.getByTestId("org-team"), { target: { value: "x".repeat(61) } });
    expect(screen.getByTestId("org-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("org-team"), { target: { value: "" } });
    fireEvent.change(screen.getByTestId("org-manager"), { target: { value: "b" } });
    fireEvent.click(screen.getByTestId("org-save"));
    expect(await screen.findByTestId("org-error")).toHaveTextContent(orgErrorText(new ApiError(400, "bad_manager")));
  });
  it("opens as a dialog: focus in it, Save off until something changes, no counters on short text, Escape and the backdrop close it", () => {
    render(<OrgChart agents={[ag("a", undefined, "Core"), ag("b")]} onOpen={() => undefined} onSave={vi.fn(async () => undefined)} />);
    fireEvent.click(screen.getAllByTestId("org-edit")[1]!);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName("B");
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByTestId("org-save")).toBeDisabled();
    expect(dialog.querySelector(".count")).toBeNull();
    expect([...dialog.querySelectorAll("datalist option")].map((o) => (o as HTMLOptionElement).value)).toEqual(["Core"]);
    fireEvent.change(screen.getByTestId("org-team"), { target: { value: "Core" } });
    expect(screen.getByTestId("org-save")).toBeEnabled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getAllByTestId("org-edit")[0]!);
    fireEvent.mouseDown(screen.getByTestId("org-dialog"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("is read-only without onSave", () => {
    render(<OrgChart agents={[ag("a")]} onOpen={() => undefined} />);
    expect(screen.queryByTestId("org-edit")).toBeNull();
  });
  it("normalizes org from the server: three strings, and a manager that isn't an id is dropped", () => {
    expect(normalizeOrg(undefined)).toEqual({ team: "", manager: "", responsibilities: "" });
    expect(normalizeOrg({ team: 3, manager: "../x", responsibilities: "r" })).toEqual({ team: "", manager: "", responsibilities: "r" });
  });
});
