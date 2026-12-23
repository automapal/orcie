// D125 on the page (Author: automapal-frontend-dev): a person as an agent's manager. The org chart offers approved members in
// "Reports to", asks the owner to confirm what the person gains (409 manager_confirm), resends with confirmAgents, and draws the
// person over the agents they manage; People says what each person manages.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, managerConfirmOf, normalizeOrg } from "../../src/api";
import { OrgChart, personManageable, type OrgChartAgent } from "../../src/OrgChart";
import { managesLine } from "../../src/PeoplePage";

const ag = (id: string, org: Record<string, string> = {}, over: Partial<OrgChartAgent> = {}): OrgChartAgent =>
  ({ id, name: id.toUpperCase(), status: "idle", dmId: `dm-${id}`, role: "worker", org: { manager: "", team: "", ...org }, ...over });
const PEOPLE = [{ id: "p_pat", name: "Pat" }, { id: "p_sam", name: "Sam" }];
const confirmErr = (body: Record<string, unknown>) => new ApiError(409, "manager_confirm", undefined, undefined, undefined, { confirm: managerConfirmOf(body) });

describe("D125 api", () => {
  it("keeps org.managerPerson, checks the confirm list and the room refusal's names", async () => {
    expect(normalizeOrg({ manager: "", managerPerson: "p_pat" }).managerPerson).toBe("p_pat");
    expect(normalizeOrg({ managerPerson: "../x" }).managerPerson).toBeUndefined();
    const c = managerConfirmOf({ agents: [{ id: "a", name: "A".repeat(200) }, { id: "../bad", name: "x" }], gains: [{ personId: "p_pat", agents: ["a", "../no"] }], moves: [{ id: "a", from: "p_sam" }] });
    expect(c.agents).toEqual([{ id: "a", name: "A".repeat(80) }]);
    expect(c.gains).toEqual([{ personId: "p_pat", agents: ["a"] }]);
    expect(c.moves).toEqual([{ id: "a", from: "p_sam" }]);
    const bodies = [{ status: 200, body: { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" } }, { status: 409, body: { code: "manager_confirm", agents: [{ id: "a", name: "A" }] } }, { status: 200, body: { id: "a", name: "A", status: "idle", org: { managerPerson: "p_pat" } } }];
    const calls: RequestInit[] = [];
    const f = vi.fn(async (_u: unknown, init?: RequestInit) => { calls.push(init ?? {}); const r = bodies.shift()!; return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } }); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    const err = await api.updateAgent("a", { org: { managerPerson: "p_pat" } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).extra?.confirm?.agents).toEqual([{ id: "a", name: "A" }]);
    await api.updateAgent("a", { org: { managerPerson: "p_pat" }, confirmAgents: ["a"] });
    expect(JSON.parse(String(calls[2]!.body))).toEqual({ org: { managerPerson: "p_pat" }, confirmAgents: ["a"] });
  });
});

describe("D125 org chart", () => {
  const open = (agents: OrgChartAgent[], onSave: (id: string, org: object, confirm?: readonly string[]) => Promise<void> = vi.fn(async () => undefined), id = "dev") => {
    render(<OrgChart agents={agents} people={PEOPLE} onOpen={() => undefined} onSave={onSave} />);
    fireEvent.click(within(screen.getAllByTestId("org-node").find((n) => n.getAttribute("data-id") === id)!.closest("li")!).getAllByTestId("org-edit")[0]!);
    return onSave;
  };
  it("offers people for a worker, never for HR, an external, a host or a kept-out agent", () => {
    open([ag("dev"), ag("hr", {}, { role: "hr" })]);
    const labels = [...(screen.getByTestId("org-manager") as HTMLSelectElement).querySelectorAll("optgroup")].map((g) => g.label);
    expect(labels).toEqual(["People", "Agents"]);
    for (const a of [ag("h", {}, { role: "hr" }), ag("x", {}, { kind: "external" }), ag("m", {}, { host: {} }), ag("n", {}, { kind: "host" }), ag("k", {}, { sharedRooms: false })]) expect(personManageable(a)).toBe(false);
    expect(personManageable(ag("c", {}, { kind: "container" }))).toBe(true);
    expect(personManageable(ag("w"))).toBe(true);
  });
  it("saves a person as managerPerson, shows what they gain, and resends with the confirmed ids", async () => {
    const onSave = vi.fn<(id: string, org: object, confirm?: readonly string[]) => Promise<void>>()
      .mockRejectedValueOnce(confirmErr({ agents: [{ id: "dev", name: "DEV" }, { id: "qa", name: "QA" }], gains: [{ personId: "p_pat", agents: ["dev", "qa"] }], moves: [{ id: "qa", from: "p_sam" }] }))
      .mockResolvedValueOnce(undefined);
    open([ag("dev"), ag("qa", { manager: "dev" })], onSave);
    fireEvent.change(screen.getByTestId("org-manager"), { target: { value: "person:p_pat" } });
    fireEvent.click(screen.getByTestId("org-save"));
    const card = await screen.findByTestId("org-confirm");
    expect(card).toHaveTextContent("Pat will manage these 2 agents");
    expect(within(card).getByTestId("org-confirm-agents")).toHaveTextContent("DEVQA");
    expect(screen.getByTestId("org-confirm-moves")).toHaveTextContent("QA stops being managed by Sam");
    expect(screen.queryByTestId("org-save")).toBeNull(); // one choice at a time: confirm or cancel
    expect(onSave).toHaveBeenNthCalledWith(1, "dev", { managerPerson: "p_pat" });
    fireEvent.click(screen.getByTestId("org-confirm-yes"));
    await waitFor(() => expect(onSave).toHaveBeenNthCalledWith(2, "dev", { managerPerson: "p_pat" }, ["dev", "qa"]));
    await waitFor(() => expect(screen.queryByTestId("org-form")).toBeNull());
  });
  it("Cancel on the confirm keeps the form open and saves nothing more", async () => {
    const onSave = vi.fn(async () => { throw confirmErr({ agents: [{ id: "dev", name: "DEV" }] }); });
    open([ag("dev")], onSave);
    fireEvent.change(screen.getByTestId("org-manager"), { target: { value: "person:p_pat" } });
    fireEvent.click(screen.getByTestId("org-save"));
    fireEvent.click(await screen.findByTestId("org-confirm-no"));
    expect(screen.getByTestId("org-save")).toBeTruthy();
    expect(onSave).toHaveBeenCalledTimes(1);
  });
  it("moving an agent to an agent sends manager, and a 409 for that move asks too", async () => {
    const onSave = vi.fn<(id: string, org: object, confirm?: readonly string[]) => Promise<void>>().mockRejectedValueOnce(confirmErr({ agents: [{ id: "qa", name: "QA" }], gains: [{ personId: "p_pat", agents: ["qa"] }] })).mockResolvedValueOnce(undefined);
    open([ag("dev", { managerPerson: "p_pat" }), ag("qa")], onSave, "qa");
    fireEvent.change(screen.getByTestId("org-manager"), { target: { value: "dev" } });
    fireEvent.click(screen.getByTestId("org-save"));
    expect(await screen.findByTestId("org-confirm")).toHaveTextContent("Pat will manage this agent");
    fireEvent.click(screen.getByTestId("org-confirm-yes"));
    await waitFor(() => expect(onSave).toHaveBeenNthCalledWith(2, "qa", { manager: "dev" }, ["qa"]));
  });
  it("draws a person over the agents that report to them; their form starts on that person", () => {
    render(<OrgChart agents={[ag("dev", { managerPerson: "p_pat" }), ag("qa", { manager: "dev" }), ag("solo")]} people={PEOPLE} onOpen={() => undefined} onSave={vi.fn()} />);
    const person = screen.getByTestId("org-person");
    expect(person).toHaveTextContent("Pat");
    expect(person).toHaveTextContent("person · manages 2 agents"); // Dev and the QA under it
    expect(person).toHaveAttribute("data-id", "p_pat");
    const under = within(person.closest("li")!).getAllByTestId("org-node").map((n) => n.getAttribute("data-id"));
    expect(under).toEqual(["dev", "qa"]);
    expect(screen.getAllByTestId("org-person")).toHaveLength(1); // Sam manages nobody: not drawn
    fireEvent.click(within(screen.getAllByTestId("org-node")[0]!.closest(".onode-card")!).getByTestId("org-edit"));
    expect((screen.getByTestId("org-manager") as HTMLSelectElement).value).toBe("person:p_pat");
  });
});

describe("D125 People", () => {
  it("says what a person manages, by name, at most five", () => {
    const agents = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, name: id.toUpperCase() }));
    expect(managesLine(["a"], agents)).toBe("Manages 1 agent: A. They can message it. Change it with Reports to on the Org chart.");
    // An agent it can't name is counted, never shown by its id (QA).
    expect(managesLine(["a", "a_secret_id"], agents)).toBe("Manages 2 agents: A and 1 more. They can message them. Change it with Reports to on the Org chart.");
    expect(managesLine(["a_secret_id"], agents)).toBe("Manages 1 agent. They can message it. Change it with Reports to on the Org chart.");
    expect(managesLine(["a", "b", "c", "d", "e", "f", "zz"], agents)).toBe("Manages 7 agents: A, B, C, D, E and 2 more. They can message them. Change it with Reports to on the Org chart.");
  });
});
